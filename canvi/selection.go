package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
)

// Selected items are ordinary shared documents only. They are returned as
// data to inspect, never sent as commands. No implicit project context.
type selectedDoc struct {
	docStamp
	Data json.RawMessage `json:"data"`
}

type selection struct {
	Artifact string        `json:"artifact"`
	Head     int           `json:"head"`
	Items    []selectedDoc `json:"items"`
}

func (sv *Server) selection(w http.ResponseWriter, r *http.Request, c *ctx) {
	paths := r.URL.Query()["path"]
	if len(paths) == 0 || len(paths) > 8 {
		fail(w, 400, "choose one to eight shared objects")
		return
	}
	s := sv.st
	s.mu.RLock()
	defer s.mu.RUnlock()
	m, err := s.Meta(c.m.ID)
	if err != nil || role(m, c.login) == 0 || m.Archived {
		fail(w, 404, "not found")
		return
	}
	profile, err := s.context(c.login, m.Folder)
	if err != nil {
		fail(w, 500, "context settings unavailable")
		return
	}
	out := selection{Artifact: m.ID, Head: m.Head}
	seen := map[string]bool{}
	remaining := profile.limit()
	tooBig := func() {
		fail(w, 400, fmt.Sprintf("selection exceeds %d input bytes, select fewer objects", profile.limit()))
	}
	for _, path := range paths {
		p, valid := safePath(path)
		read, write := docRule(p, c.login)
		if !valid || p != path || read != 1 || write != 3 || strings.HasPrefix(p, "_") {
			fail(w, 404, "not found")
			return
		}
		if seen[p] {
			continue
		}
		seen[p] = true
		d, err := s.GetDoc(m.ID, p)
		if err != nil {
			fail(w, 404, "not found")
			return
		}
		remaining -= len(d.Data)
		if remaining < 0 {
			tooBig()
			return
		}
		out.Items = append(out.Items, selectedDoc{stamp(p, d.V, d.Time, d.Data), d.Data})
	}
	data, _ := json.Marshal(out)
	if len(data) > profile.limit() {
		tooBig()
		return
	}
	ok(w, json.RawMessage(data))
}
