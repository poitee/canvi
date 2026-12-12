package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// A snapshot is data supplied by the owner. No URL fetches, commands,
// scheduled jobs, formulas, file writes or new objects.
type observation struct {
	Path   string                     `json:"path"`
	Values map[string]json.RawMessage `json:"values"`
}

type snapshot struct {
	Source   string        `json:"source"`
	Observed time.Time     `json:"observedAt"`
	Items    []observation `json:"items"`
}

type refreshState struct {
	Source   string    `json:"source"`
	Observed time.Time `json:"observedAt"`
	Target   docStamp  `json:"target"`
	Kept     string    `json:"kept,omitempty"`
}

type refreshPreview struct {
	Path     string          `json:"path"`
	Previous *refreshState   `json:"previous,omitempty"`
	Expected docStamp        `json:"expected"`
	Before   json.RawMessage `json:"before"`
	After    json.RawMessage `json:"after"`
	State    string          `json:"state"`
	Digest   string          `json:"digest,omitempty"`
}

func (s *Store) refreshPath(id, path string) string {
	return filepath.Join(s.adir(id), "observations", s.mac("observed/v1:"+path)+".json")
}

func (s *Store) previewObservation(m *Meta, snap snapshot, item observation) (refreshPreview, error) {
	var row refreshPreview
	path, valid := safePath(item.Path)
	note := boardShape(m, path)
	sheet := m.Type == "sheet" && strings.HasPrefix(path, "rows/") && strings.Count(path, "/") == 1
	if !valid || path != item.Path || !note && !sheet || len(item.Values) == 0 {
		return row, fmt.Errorf("%w: select a whiteboard note or a sheet row", errInvalid)
	}
	d, err := s.GetDoc(m.ID, path)
	if err != nil {
		return row, err
	}
	var fields map[string]json.RawMessage
	if len(d.Data) > reviewLimit || json.Unmarshal(d.Data, &fields) != nil || fields == nil || note && !isNote(d.Data) {
		return row, fmt.Errorf("%w: expected a current note or row up to 64 KiB", errInvalid)
	}
	changed := false
	for key, v := range item.Values {
		var text string
		if note && key != "text" || sheet && (len(key) != 1 || key[0] < 'a' || key[0] > 'z') {
			return row, fmt.Errorf("%w: choose text on a note or a column a to z", errInvalid)
		}
		if len(v) > 8192 || len(v) == 0 || v[0] != '"' || json.Unmarshal(v, &text) != nil || credential.MatchString(text) ||
			sheet && strings.HasPrefix(strings.TrimSpace(text), "=") {
			return row, fmt.Errorf("%w: use plain strings under 8 KiB without credentials or formulas", errInvalid)
		}
		if !sameJSON(fields[key], v) {
			changed = true
		}
		fields[key] = v
	}
	next, _ := json.Marshal(fields)
	if len(next) > reviewLimit {
		return row, fmt.Errorf("%w: refreshed item exceeds 64 KiB", errInvalid)
	}
	row = refreshPreview{Path: path, Expected: stamp(path, d.V, d.Time, d.Data), Before: d.Data, After: next, State: "update"}
	var last refreshState
	if err := readJSON(s.refreshPath(m.ID, path), &last); err == nil {
		row.Previous = &last
		switch {
		case last.Source != snap.Source:
			row.State = "different source"
		case snap.Observed.Before(last.Observed):
			row.State = "older observation"
		case row.Expected != last.Target:
			row.State = "manual edit"
		case snap.Observed.Equal(last.Observed) && last.Kept != "":
			row.State = "inconsistent observation"
			if last.Kept == s.mac("kept/v1:"+string(next)) {
				row.State = "kept current"
			}
		case snap.Observed.Equal(last.Observed) && changed:
			row.State = "inconsistent observation"
		case snap.Observed.Equal(last.Observed):
			row.State = "current"
		}
	} else if err != errNotFound {
		return row, err
	}
	if row.State == "update" && !changed {
		row.State = "confirm current"
	}
	if row.State == "update" || row.State == "confirm current" || row.State == "manual edit" || row.State == "different source" {
		data, _ := json.Marshal([]any{"refresh/v1", m.ID, m.GrantVersion, snap.Source, snap.Observed, row})
		row.Digest = s.mac(string(data))
	}
	return row, nil
}

func (s *Store) refreshLocked(c *ctx, snap snapshot, approve, action string) ([]refreshPreview, error) {
	m, err := s.Meta(c.m.ID)
	if err != nil || m.Owner != c.login || m.Archived {
		return nil, errNotFound
	}
	if strings.TrimSpace(snap.Source) == "" || len(snap.Source) > 160 || credential.MatchString(snap.Source) ||
		snap.Observed.IsZero() || snap.Observed.After(time.Now().Add(5*time.Minute)) || len(snap.Items) < 1 || len(snap.Items) > 24 {
		return nil, fmt.Errorf("%w: provide a source name, observation time and 1–24 items", errInvalid)
	}
	seen := map[string]bool{}
	var rows []refreshPreview
	for _, item := range snap.Items {
		if seen[item.Path] {
			return nil, fmt.Errorf("%w: include a target only once", errInvalid)
		}
		seen[item.Path] = true
		row, err := s.previewObservation(m, snap, item)
		if err != nil {
			return nil, err
		}
		rows = append(rows, row)
	}
	if approve == "" && action == "" {
		return rows, nil
	}
	for _, row := range rows {
		if row.Digest == "" || approve != row.Digest {
			continue
		}
		state := refreshState{Source: snap.Source, Observed: snap.Observed, Target: row.Expected}
		switch {
		case action == "keep" && (row.State == "manual edit" || row.State == "different source"):
			// Keep the human edit. Only a newer observation may update it.
			state.Kept = s.mac("kept/v1:" + string(row.After))
		case action == "apply" && row.State == "confirm current":
		case action == "apply" && row.State == "update":
			d, err := s.putDocLocked(m.ID, row.Path, row.After, row.Expected.Revision, false, c.login, nil)
			if err != nil {
				return nil, err
			}
			state.Target = stamp(row.Path, d.V, d.Time, d.Data)
		default:
			return nil, errConflict
		}
		if err := writeJSON(s.refreshPath(m.ID, row.Path), state); err != nil {
			return nil, fmt.Errorf("check the target before retrying, observation marker failed")
		}
		// Never reuse digests from a stale view.
		return s.refreshLocked(c, snap, "", "")
	}
	return nil, errConflict
}

func (sv *Server) refresh(w http.ResponseWriter, r *http.Request, c *ctx) {
	if r.Method == "GET" {
		root := filepath.Join(sv.st.adir(c.m.ID), "observations")
		files, _ := os.ReadDir(root)
		latest := []refreshState{}
		for _, f := range files {
			var state refreshState
			if strings.HasSuffix(f.Name(), ".json") && readJSON(filepath.Join(root, f.Name()), &state) == nil {
				latest = append(latest, state)
				if len(latest) == 100 {
					break
				}
			}
		}
		ok(w, latest)
		return
	}
	var in struct {
		Snapshot        snapshot
		Approve, Action string
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10))
	dec.DisallowUnknownFields()
	if dec.Decode(&in) != nil || dec.Decode(new(any)) != io.EOF {
		fail(w, 400, "expected a snapshot up to 256 KiB")
		return
	}
	sv.st.mu.Lock()
	rows, err := sv.st.refreshLocked(c, in.Snapshot, in.Approve, in.Action)
	sv.st.mu.Unlock()
	if err != nil {
		failErr(w, err)
		return
	}
	ok(w, rows)
}

func (c *client) refresh(id, file string, fl map[string][]string) {
	if !nameRe.MatchString(id) {
		die("invalid artifact ID")
	}
	f := must(os.Open(file))
	defer f.Close()
	raw := must(io.ReadAll(io.LimitReader(f, 256<<10)))
	if len(raw) >= 256<<10 || !json.Valid(raw) {
		die("expected JSON under 256 KiB")
	}
	payload := map[string]any{"snapshot": json.RawMessage(raw)}
	if value := first(fl, "approve"); value != "" {
		payload["approve"], payload["action"] = value, "apply"
		if len(fl["keep"]) > 0 {
			payload["action"] = "keep"
		}
	}
	var out []byte
	must(0, c.do("POST", "/api/a/"+id+"/refresh", bytes.NewReader(must(json.Marshal(payload))), &out))
	os.Stdout.Write(out)
}
