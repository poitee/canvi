package main

import (
	"net/http/httptest"
	"strings"
	"testing"
)

func TestPreviewAccess(t *testing.T) {
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer s.log.Close()
	m := &Meta{Title: "Field notes", Owner: "author", Grants: map[string]string{"reader": "view"}}
	if err := s.Create(m); err != nil {
		t.Fatal(err)
	}
	put := func(body string) File {
		f, err := s.PutBlob(strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		return f
	}
	if _, err := s.Commit(m.ID, Commit{Base: -1, By: "author", Put: map[string]File{"index.html": put("<h1>First</h1>")}}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Commit(m.ID, Commit{Base: 1, By: "author", Put: map[string]File{"index.html": put("<h1>Second</h1>")}}); err != nil {
		t.Fatal(err)
	}
	sv := &Server{url: "http://canvi.test", st: s}
	h := sv.Handler()
	get := func(path, login string, status int) string {
		t.Helper()
		r := httptest.NewRequest("GET", sv.url+path, nil)
		r.Header.Set("Tailscale-User-Login", login)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s as %q: got HTTP %d, expected %d", path, login, w.Code, status)
		}
		return w.Body.String()
	}
	url := "/p/" + m.ID
	get(url, "", 404)
	panel := get(url+"?v=1", "reader", 200)
	if !strings.Contains(panel, "Field notes") || !strings.Contains(panel, `sandbox="allow-scripts allow-forms"`) {
		t.Fatal("missing preview title or sandbox")
	}
	get(url+"?v=%zz", "reader", 400)
	get(url+"?v=0", "reader", 400)
	get(url+"?v=3", "reader", 404)
	_, after, found := strings.Cut(panel, "/c/")
	token, _, end := strings.Cut(after, "/index.html")
	if !found || !end || token == "" {
		t.Fatal("missing signed frame")
	}
	frame := "/c/" + token + "/index.html"
	if got := get(frame, "reader", 200); got != "<h1>First</h1>" {
		t.Fatalf("late publish changed pinned frame: %q", got)
	}
	if _, err := s.Update(m.ID, "author", func(m *Meta) { m.Grants = nil }); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{url, url + "?v=1", frame} {
		for _, who := range []string{"reader", ""} {
			body := get(path, who, 404)
			if strings.Contains(body, "Field notes") || strings.Contains(body, "First") {
				t.Fatal("revoked response exposed private content")
			}
		}
	}
}
