package main

import (
	"encoding/json"
	"html"
	"net/http"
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
	if _, err := s.Commit(m.ID, Commit{Base: -1, By: "author", Put: map[string]File{
		"index.html": put("<h1>First</h1>"),
		"v1.txt":     put("one"),
	}}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Commit(m.ID, Commit{Base: 1, By: "author", Put: map[string]File{
		"index.html": put("<h1>Second</h1>"),
		"v2.txt":     put("two"),
	}}); err != nil {
		t.Fatal(err)
	}
	sv := &Server{url: "http://canvi.test", st: s}
	h := sv.Handler()
	req := func(method, path, login string, status int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, sv.url+path, nil)
		r.Header.Set("Tailscale-User-Login", login)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s %s as %q: got HTTP %d, expected %d", method, path, login, w.Code, status)
		}
		return w
	}
	get := func(path, login string, status int) string {
		t.Helper()
		return req("GET", path, login, status).Body.String()
	}
	url := "/p/" + m.ID
	get(url, "", 404)
	req("HEAD", url, "", 404)
	w := req("HEAD", url+"?v=1", "reader", 200)
	if w.Body.Len() != 0 {
		t.Fatalf("HEAD 200 returned body: %q", w.Body.String())
	}
	if w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("ETag") != "" {
		t.Fatalf("unexpected cache headers: Cache-Control=%q ETag=%q", w.Header().Get("Cache-Control"), w.Header().Get("ETag"))
	}
	panel := get(url+"?v=1", "reader", 200)
	if !strings.Contains(panel, "Field notes") || !strings.Contains(panel, `sandbox="allow-scripts allow-forms"`) {
		t.Fatal("missing preview title or sandbox")
	}
	// Verify data-view pins both the signed frame and the file manifest to v1.
	_, afterData, hasData := strings.Cut(panel, `data-view="`)
	rawView, _, endData := strings.Cut(afterData, `"`)
	if !hasData || !endData {
		t.Fatal("missing data-view payload")
	}
	var cfg struct {
		Src   string          `json:"src"`
		V     int             `json:"v"`
		Files map[string]File `json:"files"`
	}
	if err := json.Unmarshal([]byte(html.UnescapeString(rawView)), &cfg); err != nil {
		t.Fatalf("bad data-view JSON: %v", err)
	}
	if cfg.V != 1 || cfg.Files["v1.txt"].Size == 0 || cfg.Files["v2.txt"].Size != 0 {
		t.Fatalf("data-view not pinned to v1: %+v", cfg)
	}
	for _, bad := range []string{"?v=%zz", "?v=0", "?v=-1", "?v=", "?v=+1", "?v=01", "?v=1&v=2"} {
		get(url+bad, "reader", 400)
		req("HEAD", url+bad, "reader", 400)
	}
	get(url+"?v=3", "reader", 404)
	req("HEAD", url+"?v=3", "reader", 404)
	if !strings.HasPrefix(cfg.Src, "/c/") || !strings.HasSuffix(cfg.Src, "/index.html") {
		t.Fatalf("unexpected signed frame src: %q", cfg.Src)
	}
	if got := get(cfg.Src, "reader", 200); got != "<h1>First</h1>" {
		t.Fatalf("late publish changed pinned frame: %q", got)
	}
	// Empty artifact and non-HTML artifact do not advertise preview links or serve /p.
	createReq := httptest.NewRequest(http.MethodPost, sv.url+"/api/a", strings.NewReader(`{"title":"Empty"}`))
	createReq.Header.Set("Tailscale-User-Login", "author")
	createReq.Header.Set("X-Canvi", "1")
	cw := httptest.NewRecorder()
	h.ServeHTTP(cw, createReq)
	if cw.Code != 200 {
		t.Fatalf("POST /api/a: got %d", cw.Code)
	}
	var created struct {
		Artifact view   `json:"artifact"`
		Preview  string `json:"preview"`
	}
	if err := json.Unmarshal(cw.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	if created.Preview != "" {
		t.Fatalf("empty artifact advertised preview: %q", created.Preview)
	}
	get("/p/"+created.Artifact.ID, "author", 404)
	// Revocation blocks /p, pinned ?v=1, HEAD, and the already-minted /c token.
	if _, err := s.Update(m.ID, "author", func(m *Meta) { m.Grants = nil }); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{url, url + "?v=1", cfg.Src} {
		for _, who := range []string{"reader", ""} {
			body := get(path, who, 404)
			if strings.Contains(body, "Field notes") || strings.Contains(body, "First") {
				t.Fatal("revoked response exposed private content")
			}
		}
	}
	req("HEAD", url, "reader", 404)
}
