package main

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

// Use the signed paths exactly as the gallery receives them. A card that
// was visible before an edit keeps its files, but cannot outlive its grant.
func TestGalleryPreviewBatch(t *testing.T) {
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer s.log.Close()
	const origin = "http://canvi.test"
	h := (&Server{st: s, url: origin}).Handler()
	get := func(path string, status int) string {
		r := httptest.NewRequest("GET", origin+path, nil)
		r.Header.Set("Tailscale-User-Login", "guest")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != status || status == 200 && w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("expected %d and private content, got %d and %q", status, w.Code, w.Header().Get("Cache-Control"))
		}
		return w.Body.String()
	}
	publish := func(id string, base int, text string) {
		body, err := s.PutBlob(strings.NewReader(text))
		if err != nil {
			t.Fatal(err)
		}
		_, err = s.Commit(id, Commit{By: "owner", Base: base, Put: map[string]File{"index.html": body}, Caps: []string{"user"}})
		if err != nil {
			t.Fatal(err)
		}
	}
	for _, title := range []string{"one", "two", "three", "four", "five", "hidden"} {
		m := &Meta{Owner: "owner", Title: title, Grants: map[string]string{"guest": "view"}}
		if title == "hidden" {
			m.Grants = nil
		}
		if err := s.Create(m); err != nil {
			t.Fatal(err)
		}
		publish(m.ID, 0, title)
	}
	const list = "/api/a?gallery=1&limit=50"
	if body := get(list, 200); strings.Contains(body, "/c/") || strings.Contains(body, "hidden") {
		t.Fatal("list included a preview or a private page")
	}
	var grid struct{ Items []galleryCard }
	if err := json.Unmarshal([]byte(get(list+"&previews=1", 200)), &grid); err != nil || len(grid.Items) != 5 {
		t.Fatal("wrong grid size", err)
	}
	for i, a := range grid.Items {
		if a.Title == "hidden" || (a.Preview != nil) != (i < 4) {
			t.Fatal("unexpected card or batch size")
		}
		if p := a.Preview; p != nil {
			if p.V != 1 || len(p.Caps) != 1 || p.Caps[0] != "user" || get(p.Src, 200) != a.Title {
				t.Fatal("wrong preview version, capabilities or content")
			}
		}
	}
	a := grid.Items[0]
	publish(a.ID, 1, "new")
	if get(a.Preview.Src, 200) != a.Title {
		t.Fatal("initial frame mixed revisions")
	}
	get("/p/"+a.ID+"?v=%zz", 400)
	if _, err := s.Update(a.ID, "owner", func(m *Meta) { m.Grants = nil }); err != nil {
		t.Fatal(err)
	}
	get(a.Preview.Src, 404)
	get("/p/"+a.ID, 404)
}
