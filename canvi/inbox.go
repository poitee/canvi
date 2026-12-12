package main

import (
	"crypto/sha256"
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Keep the index derived. No second copy of a conversation or its grants
// survives a revoke. It is only requested when someone opens the inbox.
type inboxItem struct {
	Role      string    `json:"role,omitempty"`
	Next      string    `json:"next,omitempty"`
	Expires   time.Time `json:"expires,omitzero"`
	Round     int       `json:"round,omitempty"`
	Decision  string    `json:"decision,omitempty"`
	Artifact  string    `json:"artifact"`
	Title     string    `json:"title"`
	Folder    string    `json:"folder,omitempty"`
	Review    string    `json:"review,omitempty"`
	Writer    string    `json:"writer,omitempty"`
	Objective string    `json:"objective,omitempty"`
	Nature    string    `json:"kind"`
	Path      string    `json:"path,omitempty"`
	State     string    `json:"state"`
	Attention bool      `json:"attention"`
	Updated   time.Time `json:"updated"`
}

func (r *reviewRecord) status(login string) (string, bool) {
	writer := login == r.Writer
	switch {
	case r.Undone > 0:
		return "undone", false
	case r.Applied > 0:
		return "applied", false
	case r.Rejected:
		return "rejected", false
	case r.Conflict:
		return "stale", !writer && login != r.Reviewer
	case r.Changes:
		return "changes", writer
	case r.Digest == "":
		return "assigned", writer
	}
	if n := len(r.Messages); n > 0 {
		last := r.Messages[n-1]
		if last.Version == len(r.History)+1 {
			if last.Kind == "ask" {
				return "question", writer
			}
			if last.Kind == "reply" {
				return "answered", !writer
			}
		}
	}
	return "proposed", !writer
}

// Return only a hint about the next step. Every proposal, reply and
// decision still requires a fresh inspection and its normal checks.
func (i *inboxItem) describe(r *reviewRecord, login string) {
	i.Expires = r.Expires
	if r.Digest != "" {
		i.Round = len(r.History) + 1
	}
	switch login {
	case r.Writer:
		i.Role = "writer"
	case r.Reviewer:
		i.Role = "reviewer"
	default:
		i.Role = "owner"
	}
	i.State, i.Attention = r.status(login)
	if !i.Attention {
		return
	}
	switch i.State {
	case "assigned":
		i.Next = "propose"
	case "question":
		i.Next = "reply"
	case "changes":
		i.Next = "revise"
	case "stale":
		i.Next = "restart"
	default:
		if i.Role == "owner" {
			i.Next = "inspect"
		} else {
			i.Next = "feedback"
		}
	}
}

// Bind the current ordering and filters to this participant. There is no
// server-side cursor state. Rebuilding the list rechecks all permissions.
func (s *Store) inboxSnapshot(login string, q url.Values, items []inboxItem) string {
	q.Del("offset")
	q.Del("limit")
	q.Del("snapshot")
	h := sha256.New()
	encoder := json.NewEncoder(h)
	encoder.Encode(login)
	encoder.Encode(q.Encode())
	for i := range items {
		encoder.Encode(&items[i])
	}
	return s.mac("inbox/v1/" + string(h.Sum(nil)))
}

// Only report that shared material changed. Exclude private state, chat,
// historical contents and actor information.
func (s *Store) recentUpdates(since time.Time) map[string]time.Time {
	latest := map[string]time.Time{}
	s.subMu.Lock()
	events := s.evs
	s.subMu.Unlock()
	for i := len(events) - 1; i >= 0; i-- {
		e := events[i]
		if !e.Time.After(since) {
			break
		}
		if _, ok := latest[e.A]; ok {
			continue
		}
		if e.Type == "doc" {
			p := e.Data.(docEvent).Path
			if p == "" || strings.HasPrefix(p, "users/") || strings.HasPrefix(p, "_") && !strings.HasPrefix(p, "_comments/") {
				continue
			}
		} else if e.Type != "version" && e.Type != "meta" {
			continue
		}
		latest[e.A] = e.Time
	}
	return latest
}

func (sv *Server) inbox(w http.ResponseWriter, r *http.Request, c *ctx) {
	q := r.URL.Query()
	for key, values := range q {
		if len(values) != 1 || (key == "reviews" || key == "attention") && !slices.Contains([]string{"", "0", "1"}, values[0]) {
			fail(w, 400, "invalid or repeated inbox filter")
			return
		}
	}
	limit, offset := 24, 0
	var parse error
	if q.Has("limit") {
		limit, parse = strconv.Atoi(q.Get("limit"))
	}
	if parse == nil && q.Has("offset") {
		offset, parse = strconv.Atoi(q.Get("offset"))
	}
	if parse != nil || offset < 0 || limit < 1 || limit > 24 || q.Has("comment") && !q.Has("artifact") {
		fail(w, 400, "choose a limit of 1–24, a nonnegative offset and an artifact for a comment")
		return
	}
	reviewsOnly := q.Get("reviews") == "1" || q.Has("comment")
	attention := q.Get("attention") == "1"
	now := time.Now().UTC()
	since, err := time.Parse(time.RFC3339Nano, q.Get("since"))
	if q.Has("since") && err != nil {
		fail(w, 400, "invalid catch-up time")
		return
	}
	s := sv.st
	items := []inboxItem{}
	var recent map[string]time.Time
	if q.Has("since") && !reviewsOnly && !attention {
		recent = s.recentUpdates(since)
	}
	var artifacts []*Meta
	if q.Has("artifact") {
		if m, err := s.Meta(q.Get("artifact")); err == nil {
			artifacts = append(artifacts, m)
		}
	} else {
		artifacts = s.List()
	}
	for _, m := range artifacts {
		if r.Context().Err() != nil {
			return
		}
		if m.Archived || m.Type == "type" || role(m, c.login) == 0 || q.Has("folder") && m.Folder != q.Get("folder") {
			continue
		}
		item := inboxItem{Artifact: m.ID, Title: excerpt(m.Title), Folder: m.Folder}
		if updated, ok := recent[m.ID]; ok {
			change := item
			change.Nature, change.State, change.Updated = "artifact", "updated", updated
			items = append(items, change)
		}
		var decisions []decision
		if !reviewsOnly {
			decisions = s.decisions(m, c.login)
		}
		for _, d := range decisions {
			if s.decisionState(m.ID, d) != "" {
				revisit := item
				revisit.Nature, revisit.State, revisit.Attention = "decision", "revisit", true
				revisit.Decision, revisit.Updated, revisit.Path = d.Review, d.Updated, d.Target.Path
				items = append(items, revisit)
			}
		}
		if c.login != m.Owner && !reviewRole(m.Grants[c.login]) {
			continue
		}
		entries, _ := os.ReadDir(filepath.Join(s.adir(m.ID), "reviews"))
		for _, entry := range entries {
			id, ok := strings.CutSuffix(entry.Name(), ".json")
			if !ok || !nameRe.MatchString(id) {
				continue
			}
			if info, err := entry.Info(); err != nil || info.ModTime().Before(now.Add(-31*time.Minute)) {
				continue
			}
			rec := reviewRecord{ID: id}
			if s.review(&ctx{login: c.login, m: m}, &rec, "", 0, nil, "") != nil {
				continue
			}
			if q.Has("comment") && (!q.Has("artifact") || rec.Origin == nil || rec.Origin.ID != q.Get("comment")) {
				continue
			}
			entry := item
			entry.Writer, entry.Objective = rec.Writer, excerpt(rec.Objective)
			entry.describe(&rec, c.login)
			if attention && !entry.Attention {
				continue
			}
			entry.Review, entry.Path, entry.Updated, entry.Nature = rec.ID, rec.Path, rec.Updated, rec.Kind
			if entry.Updated.IsZero() {
				entry.Updated = rec.Expires.Add(-30 * time.Minute)
			}
			items = append(items, entry)
		}
	}
	slices.SortStableFunc(items, func(a, b inboxItem) int {
		if a.Attention != b.Attention {
			if a.Attention {
				return -1
			}
			return 1
		}
		return b.Updated.Compare(a.Updated)
	})
	previous, pinned := q.Get("snapshot"), q.Has("snapshot")
	snapshot := s.inboxSnapshot(c.login, q, items)
	if pinned && previous != snapshot {
		fail(w, 409, "inbox changed, refresh from the first page")
		return
	}
	needsMe := 0
	for needsMe < len(items) && items[needsMe].Attention {
		needsMe++
	}
	start := min(offset, len(items))
	end := min(start+limit, len(items))
	ok(w, map[string]any{"items": items[start:end], "more": end < len(items), "offset": start, "asOf": now,
		"snapshot": snapshot, "total": len(items), "needsMe": needsMe})
}
