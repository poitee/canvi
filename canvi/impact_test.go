package main

import (
	"encoding/json"
	"net/http/httptest"
	"path/filepath"
	"testing"
)

// Benchmark one projected sheet edit across a populated folder. No live
// process or real personal data. Include access checks and JSON encoding.
func BenchmarkImpact(b *testing.B) {
	s, err := Open(b.TempDir())
	if err != nil {
		b.Fatal(err)
	}
	defer s.log.Close()
	sv := Server{st: s}
	c := &ctx{login: "owner"}
	create := func(kind string) *Meta {
		m := &Meta{Owner: c.login, Type: kind, Title: "Rollout", Folder: "Launch"}
		if err := s.Create(m); err != nil {
			b.Fatal(err)
		}
		return m
	}
	input := create("sheet")
	source, err := s.PutDoc(input.ID, "rows/time", json.RawMessage(`{"a":8}`), 0, false, c.login, nil)
	if err != nil {
		b.Fatal(err)
	}
	for i := range 500 {
		m := create("whiteboard")
		if i%50 != 0 {
			continue
		}
		if _, err := s.PutDoc(m.ID, "shapes/a", json.RawMessage(`{"kind":"note","text":"8 minutes"}`), 0, false, c.login, nil); err != nil {
			b.Fatal(err)
		}
		link := inputLink{ID: newID(), Sheet: input.ID, Row: stamp("rows/time", 1, source.Time, source.Data), Cell: "a", Value: json.RawMessage("8"), Target: "shapes/a"}
		if err := writeJSON(filepath.Join(s.adir(m.ID), "inputs", link.ID+".json"), link); err != nil {
			b.Fatal(err)
		}
	}
	req := httptest.NewRequest("GET", "/api/me/impact?folder=Launch&sheet="+input.ID+"&path=rows/time&cell=a", nil)
	var w *httptest.ResponseRecorder
	for b.Loop() {
		w = httptest.NewRecorder()
		sv.impact(w, req, c)
	}
	var result struct{ Items []impactItem }
	if json.Unmarshal(w.Body.Bytes(), &result) != nil || len(result.Items) != 10 {
		b.Fatal("expected ten affected notes")
	}
	b.ReportMetric(float64(w.Body.Len()), "bytes/response")
}
