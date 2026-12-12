package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
)

// A decision is a deliberate, owner-only snapshot. It survives expiration
// of the collaboration, and contains no prompts, private messages or grants.
type decisionText struct {
	Choice       string `json:"choice"`
	Why          string `json:"why"`
	Alternative  string `json:"alternative"`
	Revisit      string `json:"revisit"`
	Claim        string `json:"claim"`
	Opinion      string `json:"opinion,omitempty"`
	ExtraMinutes *int   `json:"extraMinutes,omitempty"`
}

type docStamp struct {
	Path     string    `json:"path"`
	Revision int       `json:"revision"`
	Time     time.Time `json:"time"`
	Hash     string    `json:"hash"`
}

func stamp(path string, v int, t time.Time, data json.RawMessage) docStamp {
	raw, _ := json.Marshal(data)
	return docStamp{path, v, t, fmt.Sprintf("%x", sha256.Sum256(raw))}
}

func (s *Store) stampState(id string, ref docStamp) string {
	d, err := s.GetDoc(id, ref.Path)
	if err != nil {
		return "unavailable"
	}
	if ref != stamp(ref.Path, d.V, d.Time, d.Data) {
		return "changed"
	}
	return "unchanged"
}

type decision struct {
	decisionText
	Review   string    `json:"review"`
	Version  int       `json:"version"`
	Accepted time.Time `json:"accepted"`
	Updated  time.Time `json:"updated"`
	Target   docStamp  `json:"target"`
	Source   *docStamp `json:"source,omitempty"`
	Original string    `json:"original"`
	Drafts   []string  `json:"drafts"`
	Fact     string    `json:"fact,omitempty"`
}

func noteExcerpt(data json.RawMessage) string {
	var value struct{ Text string }
	json.Unmarshal(data, &value)
	return excerpt(value.Text)
}

func (s *Store) decisionState(id string, d decision) string {
	if d.Source != nil {
		if status := s.stampState(id, *d.Source); status != "unchanged" {
			return "Evidence " + status
		}
	}
	if status := s.stampState(id, d.Target); status != "unchanged" {
		return "Choice " + status
	}
	return ""
}

func (sv *Server) decision(w http.ResponseWriter, r *http.Request, c *ctx) {
	rid := r.PathValue("rid")
	if !nameRe.MatchString(rid) {
		fail(w, 404, "not found")
		return
	}
	var in struct {
		decisionText
		Digest  string
		Version int
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&in) != nil {
		fail(w, 400, "expected decision and version")
		return
	}
	s := sv.st
	s.mu.Lock()
	defer s.mu.Unlock()
	m, err := s.Meta(c.m.ID)
	if err != nil || m.Owner != c.login || m.Archived && r.Method != "DELETE" {
		fail(w, 404, "not found")
		return
	}
	p := filepath.Join(s.adir(m.ID), "decisions", rid+".json")
	var d decision
	err = readJSON(p, &d)
	if err != nil && err != errNotFound {
		failErr(w, err)
		return
	}
	if d.Version != in.Version {
		fail(w, 409, "this decision changed, refresh before editing")
		return
	}
	if r.Method == "DELETE" {
		if d.Version != 0 {
			if err = os.Remove(p); err != nil {
				failErr(w, err)
				return
			}
		}
		ok(w, struct{}{})
		return
	}
	if strings.TrimSpace(in.Choice) == "" || strings.TrimSpace(in.Why) == "" ||
		!slices.Contains([]string{"supported", "opinion", "unverified"}, in.Claim) ||
		len(in.Choice)+len(in.Why)+len(in.Alternative)+len(in.Revisit) > 6000 {
		fail(w, 400, "enter a choice, reason and claim type within 6000 bytes")
		return
	}
	if !slices.Contains([]string{"", "changed", "confirmed", "unsure"}, in.Opinion) ||
		in.ExtraMinutes != nil && (in.Opinion == "" || *in.ExtraMinutes < 0 || *in.ExtraMinutes > 1440) {
		fail(w, 400, "select a second opinion outcome and optionally enter 0–1440 extra minutes")
		return
	}
	if d.Version == 0 {
		var rec reviewRecord
		path := filepath.Join(s.adir(m.ID), "reviews", rid+".json")
		if readJSON(path, &rec) != nil || rec.Applied == 0 || rec.Undone != 0 || rec.Digest != in.Digest ||
			!boardShape(m, rec.Path) || !isNote(rec.After) || s.reviewLocked(c, m, &rec, path, "", reviewInput{}) != nil {
			fail(w, 409, "an accessible applied note review is required")
			return
		}
		d.Review, d.Accepted, d.Original = rid, rec.Updated, noteExcerpt(rec.Before)
		d.Target = stamp(rec.Path, rec.Applied, rec.AppliedTime, rec.After)
		for _, draft := range rec.History {
			d.Drafts = append(d.Drafts, noteExcerpt(draft.After))
		}
		d.Drafts = append(d.Drafts, noteExcerpt(rec.After))
		if e := rec.Evidence; e != nil {
			fact := stamp(e.Path, e.Base, e.Time, e.Before)
			d.Source, d.Fact = &fact, noteExcerpt(e.Before)
		}
	}
	if in.Claim == "supported" && d.Source == nil {
		fail(w, 400, "a supported claim needs a named source")
		return
	}
	d.decisionText = in.decisionText
	d.Version++
	d.Updated = time.Now().UTC()
	if err := writeJSON(p, d); err != nil {
		failErr(w, err)
		return
	}
	ok(w, d)
}

func (s *Store) decisions(m *Meta, login string) []decision {
	if m.Owner != login || m.Archived {
		return nil
	}
	dir := filepath.Join(s.adir(m.ID), "decisions")
	files, _ := os.ReadDir(dir)
	var out []decision
	for _, file := range files {
		var d decision
		if strings.HasSuffix(file.Name(), ".json") && readJSON(filepath.Join(dir, file.Name()), &d) == nil {
			out = append(out, d)
		}
	}
	return out
}

// Replay shows recorded public document transitions, never historical
// document bodies. Decision excerpts are retained only by explicit choice.
type journalEntry struct {
	Artifact string    `json:"artifact"`
	Title    string    `json:"title"`
	Time     time.Time `json:"time"`
	Decision *decision `json:"decision,omitempty"`
	Status   string    `json:"status,omitempty"`
	Event    string    `json:"event,omitempty"`
	By       string    `json:"by,omitempty"`
}

func (sv *Server) journal(w http.ResponseWriter, r *http.Request, c *ctx) {
	q := r.URL.Query()
	offset, _ := strconv.Atoi(q.Get("offset"))
	s := sv.st
	entries := []journalEntry{}
	owned := map[string]string{}
	// Count only explicit owner reports in the filtered view. Never infer
	// whether another proposal helped from which writer was selected.
	opinions := map[string]int{"changed": 0, "confirmed": 0, "unsure": 0, "minutes": 0, "timed": 0}
	replay := q.Get("replay") == "1"
	for _, m := range s.List() {
		if m.Owner != c.login || m.Archived || m.Type == "type" || q.Has("folder") && m.Folder != q.Get("folder") ||
			q.Has("artifact") && m.ID != q.Get("artifact") {
			continue
		}
		owned[m.ID] = excerpt(m.Title)
		for _, d := range s.decisions(m, c.login) {
			if q.Has("review") && d.Review != q.Get("review") {
				continue
			}
			status := s.decisionState(m.ID, d)
			if q.Has("attention") && status == "" {
				continue
			}
			if d.Opinion != "" {
				opinions[d.Opinion]++
				if d.ExtraMinutes != nil {
					opinions["timed"]++
					opinions["minutes"] += *d.ExtraMinutes
				}
			}
			entries = append(entries, journalEntry{Artifact: m.ID, Title: owned[m.ID], Time: d.Accepted, Decision: &d, Status: status})
		}
	}
	start := max(0, offset)
	if replay {
		s.subMu.Lock()
		events := s.evs
		s.subMu.Unlock()
		// Enough latest events for this page even with no decisions.
		for i, n := len(events)-1, 0; i >= 0 && n <= start+24; i-- {
			e := events[i]
			title, ok := owned[e.A]
			if !ok {
				continue
			}
			entry := journalEntry{Artifact: e.A, Title: title, Time: e.Time, By: e.By}
			switch e.Type {
			case "version":
				entry.Event = fmt.Sprintf("Published version %v", e.Data.(map[string]any)["head"])
			case "doc":
				d := e.Data.(docEvent)
				p := d.Path
				if p == "" || strings.HasPrefix(p, "_") || strings.HasPrefix(p, "users/") {
					continue
				}
				entry.Event = fmt.Sprintf("%s · revision %d", p, d.V)
				if d.Deleted {
					entry.Event = p + " · deleted"
				}
			default:
				continue
			}
			entries = append(entries, entry)
			n++
		}
	}
	slices.SortStableFunc(entries, func(a, b journalEntry) int { return b.Time.Compare(a.Time) })
	start = min(start, len(entries))
	end := min(start+24, len(entries))
	out := map[string]any{"items": entries[start:end], "more": end < len(entries)}
	if opinions["changed"]+opinions["confirmed"]+opinions["unsure"] > 0 {
		out["opinions"] = opinions
	}
	ok(w, out)
}
