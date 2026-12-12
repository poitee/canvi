package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// Links describe what to inspect. They never write through to a sheet or a
// board. Store the original cell alone, not the rest of a possibly large row.
type inputLink struct {
	ID       string          `json:"id"`
	Sheet    string          `json:"sheet"`
	Row      docStamp        `json:"row"`
	Cell     string          `json:"cell"`
	Value    json.RawMessage `json:"value"`
	Target   string          `json:"target"`
	Snapshot bool            `json:"snapshot"`
}

type impactItem struct {
	inputLink
	SheetTitle string          `json:"sheetTitle"`
	Board      string          `json:"board"`
	Title      string          `json:"title"`
	Current    json.RawMessage `json:"current,omitempty"`
	Changed    bool            `json:"changed,omitempty"`
	Note       string          `json:"note"`
	Decisions  []string        `json:"decisions,omitempty"`
}

func (s *Store) readInput(login string, board *Meta, sheet, path, cell string) (*Meta, *Doc, json.RawMessage, error) {
	p, ok := safePath(path)
	if !ok || p != path || !strings.HasPrefix(p, "rows/") || strings.Count(p, "/") != 1 || len(cell) != 1 || cell[0] < 'a' || cell[0] > 'z' {
		return nil, nil, nil, fmt.Errorf("%w: choose a row and a column a to z", errInvalid)
	}
	m, err := s.Meta(sheet)
	if err != nil || m.Type != "sheet" || m.Archived || role(m, login) == 0 ||
		board == nil || board.Archived || board.Type != "whiteboard" || board.Owner != login || m.Folder != board.Folder {
		return nil, nil, nil, errNotFound
	}
	row, err := s.GetDoc(m.ID, p)
	if err != nil {
		return nil, nil, nil, errNotFound
	}
	var cells map[string]json.RawMessage
	if json.Unmarshal(row.Data, &cells) != nil || len(cells[cell]) > 4096 {
		return nil, nil, nil, errNotFound
	}
	return m, row, cells[cell], nil
}

func (sv *Server) linkInput(w http.ResponseWriter, r *http.Request, c *ctx) {
	var in struct {
		Sheet, Path, Cell, Target, ID string
		Snapshot                      bool
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&in) != nil {
		fail(w, 400, "invalid link")
		return
	}
	s := sv.st
	s.mu.Lock()
	defer s.mu.Unlock()
	m, err := s.Meta(c.m.ID)
	if err != nil || m.Owner != c.login {
		fail(w, 404, "not found")
		return
	}
	root := filepath.Join(s.adir(m.ID), "inputs")
	if r.Method == "DELETE" {
		if !nameRe.MatchString(in.ID) {
			fail(w, 400, "invalid reference")
			return
		}
		if err := os.Remove(filepath.Join(root, in.ID+".json")); err != nil && !os.IsNotExist(err) {
			failErr(w, err)
			return
		}
		ok(w, struct{}{})
		return
	}
	_, row, value, err := s.readInput(c.login, m, in.Sheet, in.Path, in.Cell)
	if err != nil {
		failErr(w, err)
		return
	}
	p, valid := safePath(in.Target)
	if !valid || p != in.Target || !boardShape(m, p) || len(value) == 0 {
		fail(w, 400, "select a populated cell and a target note")
		return
	}
	target, err := s.GetDoc(m.ID, p)
	if err != nil || !isNote(target.Data) {
		fail(w, 404, "not found")
		return
	}
	raw, _ := json.Marshal([]any{"input/v1", m.ID, in.Sheet, in.Path, in.Cell, p, in.Snapshot})
	link := inputLink{ID: "i" + s.mac(string(raw)), Sheet: in.Sheet, Row: stamp(in.Path, row.V, row.Time, row.Data), Cell: in.Cell, Value: value, Target: p, Snapshot: in.Snapshot}
	path := filepath.Join(root, link.ID+".json")
	// A duplicate request must not move the original snapshot.
	var existing inputLink
	if err = readJSON(path, &existing); err == nil {
		ok(w, existing)
		return
	}
	if err != errNotFound {
		failErr(w, err)
		return
	}
	if err = writeJSON(path, link); err != nil {
		failErr(w, err)
		return
	}
	ok(w, link)
}

func (sv *Server) impact(w http.ResponseWriter, r *http.Request, c *ctx) {
	s := sv.st
	q := r.URL.Query()
	offset, _ := strconv.Atoi(q.Get("offset"))
	offset = max(offset, 0)
	items := []impactItem{}
	// Stop at the first authorized item beyond this page. No hidden counts.
	for _, m := range s.List() {
		if r.Context().Err() != nil {
			return
		}
		if m.Owner != c.login || m.Archived || m.Type != "whiteboard" ||
			q.Has("folder") && q.Get("folder") != m.Folder || q.Has("board") && q.Get("board") != m.ID {
			continue
		}
		dir := filepath.Join(s.adir(m.ID), "inputs")
		entries, _ := os.ReadDir(dir)
		if len(entries) == 0 {
			continue
		}
		decisions := s.decisions(m, c.login)
		for _, f := range entries {
			var l inputLink
			if !strings.HasSuffix(f.Name(), ".json") || readJSON(filepath.Join(dir, f.Name()), &l) != nil ||
				q.Has("sheet") && q.Get("sheet") != l.Sheet || q.Has("path") && q.Get("path") != l.Row.Path || q.Has("cell") && q.Get("cell") != l.Cell {
				continue
			}
			sheet, row, cell, err := s.readInput(c.login, m, l.Sheet, l.Row.Path, l.Cell)
			if err != nil {
				continue
			}
			target, err := s.GetDoc(m.ID, l.Target)
			if err != nil || !isNote(target.Data) {
				continue
			}
			if offset > 0 {
				offset--
				continue
			}
			if len(items) == 20 {
				ok(w, map[string]any{"items": items, "more": true})
				return
			}
			item := impactItem{inputLink: l, SheetTitle: excerpt(sheet.Title), Board: m.ID, Title: excerpt(m.Title), Note: noteExcerpt(target.Data)}
			if !l.Snapshot {
				item.Current = cell
				item.Changed = l.Row != stamp(l.Row.Path, row.V, row.Time, row.Data)
				for _, d := range decisions {
					if d.Target.Path == l.Target || d.Source != nil && d.Source.Path == l.Target {
						item.Decisions = append(item.Decisions, d.Review)
					}
				}
			}
			items = append(items, item)
		}
	}
	ok(w, map[string]any{"items": items, "more": false})
}
