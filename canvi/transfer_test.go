package main

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"
)

func checkPacked(t *testing.T, w *httptest.ResponseRecorder, original []byte) {
	t.Helper()
	if w.Code != 200 || w.Header().Get("Content-Encoding") != "gzip" || w.Header().Get("Vary") != "Accept-Encoding" ||
		w.Body.Len() >= len(original) || w.Header().Get("Content-Length") != strconv.Itoa(w.Body.Len()) {
		t.Fatalf("unexpected representation: %d, %d bytes, %v", w.Code, w.Body.Len(), w.Header())
	}
	z, err := gzip.NewReader(w.Body)
	if err != nil {
		t.Fatal(err)
	}
	defer z.Close()
	if decoded, err := io.ReadAll(z); err != nil || !bytes.Equal(decoded, original) {
		t.Fatal("decoded bytes changed", err)
	}
}

func TestTransferShell(t *testing.T) {
	h := (&Server{url: "http://canvi.test"}).Handler()
	request := func(method, path, encoding, match, span string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "http://canvi.test/_/"+path, nil)
		r.Header.Set("Accept-Encoding", encoding)
		if match != "" {
			r.Header.Set("If-None-Match", match)
		}
		if span != "" {
			r.Header.Set("Range", span)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	for _, name := range []string{"shell.js", "bridge.js", "preview.js", "rt.js", "kit.css", "style.css"} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			src, err := assets.ReadFile("web/" + name)
			if err != nil {
				t.Fatal(err)
			}
			plain := request("GET", name, "identity", "", "")
			packed := request("GET", name, "br, GZip; q=0.8", "", "")
			checkPacked(t, packed, src)
			for _, key := range []string{"Content-Type", "X-Canvi-Build", "Cache-Control", "Cross-Origin-Resource-Policy", "Access-Control-Allow-Origin", "Vary"} {
				if packed.Header().Get(key) != plain.Header().Get(key) {
					t.Fatalf("lost %s", key)
				}
			}
			tag := packed.Header().Get("ETag")
			if tag == "" || tag == plain.Header().Get("ETag") {
				t.Fatal("representations share a strong validator")
			}
			for _, coding := range []string{"", "identity", "xgzip", "br, gzip;q=0, *;q=1", "gzip;q=0.000", "gzip;q=bad", "gzip;q=0.5, identity;q=1"} {
				w := request("GET", name, coding, tag, "")
				if w.Code != 200 || w.Header().Get("Content-Encoding") != "" || !bytes.Equal(w.Body.Bytes(), src) {
					t.Fatalf("expected original bytes for %q", coding)
				}
			}
			head := request("HEAD", name, "gzip", "", "")
			if head.Code != 200 || head.Body.Len() != 0 || head.Header().Get("Content-Length") != packed.Header().Get("Content-Length") {
				t.Fatal("HEAD differs from GET")
			}
			if w := request("GET", name, "gzip", tag, ""); w.Code != 304 || w.Body.Len() != 0 || w.Header().Get("Vary") != "Accept-Encoding" {
				t.Fatal("failed revalidation")
			}
			if w := request("GET", name, "gzip", "", "bytes=2-9"); w.Code != 206 || w.Header().Get("Content-Encoding") != "" || !bytes.Equal(w.Body.Bytes(), src[2:10]) {
				t.Fatal("expected original range")
			}
		})
	}
	for _, name := range []string{"missing.js", "hanken.woff2", "clouds.webp", "index.html", ""} {
		w := request("GET", name, "gzip", "", "")
		if w.Header().Get("Content-Encoding") != "" || name == "missing.js" && w.Code != 404 || name == "" && w.Code != 404 {
			t.Fatal("unexpected compression or status for", name)
		}
	}
}

func TestTransferPreview(t *testing.T) {
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer s.log.Close()
	sv := &Server{st: s, url: "http://canvi.test", dev: "reader"}
	if err = sv.seedTypes(); err != nil {
		t.Fatal(err)
	}
	m := &Meta{Owner: "owner", Title: "Document", Type: "doc", Grants: map[string]string{"reader": "view"}}
	if err = s.Create(m); err != nil {
		t.Fatal(err)
	}
	extra := "const x = 'only in the project'"
	f, err := s.PutBlob(strings.NewReader(extra))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.Commit(m.ID, Commit{By: "owner", Layer: "doc@0", Put: map[string]File{"project/app.js": f}}); err != nil {
		t.Fatal(err)
	}
	h := sv.Handler()
	base := "/c/" + s.Sign(m.ID, 0, time.Hour) + "/"
	request := func(path string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", sv.url+path, nil)
		r.Header.Set("Accept-Encoding", "gzip")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	src, err := assets.ReadFile("types/doc/app.js")
	if err != nil {
		t.Fatal(err)
	}
	w := request(base + "app.js")
	checkPacked(t, w, src)
	if w.Header().Get("Cache-Control") != "no-store" || !strings.HasPrefix(w.Header().Get("Content-Security-Policy"), "sandbox ") || w.Header().Get("ETag") != "" {
		t.Fatal("changed sandbox or storage policy")
	}
	for _, path := range []string{"/api/me", base + "project/app.js", base + "index.html"} {
		w := request(path)
		if w.Code != 200 || w.Header().Get("Content-Encoding") != "" || path == base+"project/app.js" && w.Body.String() != extra {
			t.Fatal("unexpected private response", path == "/api/me", w.Code)
		}
	}
	if _, err = s.Commit(m.ID, Commit{By: "owner", Base: 1, Keep: true, Put: map[string]File{"app.js": f}}); err != nil {
		t.Fatal(err)
	}
	if w := request(base + "app.js"); w.Body.String() != extra || w.Header().Get("Content-Encoding") != "" {
		t.Fatal("same path with different content")
	}
	if _, err = s.Commit(m.ID, Commit{By: "owner", Base: 2, Keep: true, Rm: []string{"app.js"}}); err != nil {
		t.Fatal(err)
	}
	checkPacked(t, request(base+"app.js"), src)
	if _, err = s.Update(m.ID, "owner", func(m *Meta) { m.Grants = nil }); err != nil {
		t.Fatal(err)
	}
	if w := request(base + "app.js"); w.Code != 404 || w.Header().Get("Content-Encoding") != "" {
		t.Fatal("revocation ignored")
	}
}

// Measure the one-time work for the assets of an empty gallery separately
// from the cost of a preview requesting the same code again.
func BenchmarkShellEncoding(b *testing.B) {
	names := []string{"/_/kit.css", "/_/style.css", "/_/shell.js"}
	for _, mode := range []string{"first", "repeat"} {
		b.Run(mode, func(b *testing.B) {
			table := newPackedAssets()
			for _, name := range names {
				if len(table.web[name].bytes()) == 0 {
					b.Fatal("missing encoding", name)
				}
			}
			b.ReportAllocs()
			var size int
			for b.Loop() {
				if mode == "first" {
					table = newPackedAssets()
				}
				size = 0
				for _, name := range names {
					size += len(table.web[name].bytes())
				}
			}
			b.ReportMetric(float64(size), "compressed-bytes/op")
		})
	}
}

func TestPageTransfer(t *testing.T) {
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer s.log.Close()
	const origin = "http://canvi.test"
	m := &Meta{Title: "Field notes", Owner: "author", Grants: map[string]string{"reader": "view"}}
	if err := s.Create(m); err != nil {
		t.Fatal(err)
	}
	body := strings.Repeat("<article>Report entry</article>\n", 2400)
	text, err := s.PutBlob(strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Commit(m.ID, Commit{By: "author", Put: map[string]File{
		"index.html": text, "report.js": text, "report.css": text, "report.png": text,
	}}); err != nil {
		t.Fatal(err)
	}
	h := (&Server{url: origin, st: s}).Handler()
	request := func(path, who, encoding, dest, span string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", origin+path, nil)
		r.Header.Set("Tailscale-User-Login", who)
		r.Header.Set("Accept-Encoding", encoding)
		r.Header.Set("Sec-Fetch-Dest", dest)
		r.Header.Set("Range", span)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	base := "/c/" + s.Sign(m.ID, 1, time.Hour) + "/"
	for _, name := range []string{"index.html", "report.js", "report.css"} {
		for _, dest := range []string{"empty", "iframe"} {
			w := request(base+name, "reader", "gzip", dest, "")
			raw := request(base+name, "reader", "identity", dest, "")
			if name == "index.html" && dest == "iframe" {
				if raw.Body.String() != `<!doctype html><script src="`+origin+`/_/rt.js"></script>`+body {
					t.Fatal("runtime missing or body changed")
				}
			} else if raw.Body.String() != body {
				t.Fatal("unexpected runtime or different file bytes")
			}
			checkPacked(t, w, raw.Body.Bytes())
			if w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("ETag") != "" ||
				raw.Header().Get("Vary") != "Accept-Encoding" || !strings.HasPrefix(w.Header().Get("Content-Security-Policy"), "sandbox ") {
				t.Fatal("incorrect content policy", w.Header())
			}
		}
	}
	for _, path := range []string{base + "report.png", "/api/a/" + m.ID + "/f/index.html"} {
		if w := request(path, "reader", "gzip", "empty", ""); w.Code != 200 || w.Body.String() != body || w.Header().Get("Content-Encoding") != "" {
			t.Fatal("unchanged binary asset or API download expected")
		}
	}
	partial := request(base+"report.png", "reader", "gzip", "image", "bytes=101-170")
	if partial.Code != 206 || partial.Body.String() != body[101:171] || partial.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("failed to stream a range of signed media")
	}
	for _, span := range []string{"", "bytes=0-99"} {
		encoding := "gzip;q=0"
		if span != "" {
			encoding = "gzip"
		}
		w := request(base+"index.html", "reader", encoding, "empty", span)
		if w.Header().Get("Content-Encoding") != "" || w.Body.String() != body {
			t.Fatal("unexpected encoding")
		}
	}
	preview := "/p/" + m.ID
	if w := request(preview, "reader", "", "document", ""); w.Code != 200 || !strings.Contains(w.Body.String(), "Field notes") {
		t.Fatalf("no preview for a reader: %d", w.Code)
	}
	if _, err := s.Update(m.ID, "author", func(m *Meta) { m.Grants = nil }); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{base + "index.html", base + "report.png", preview} {
		for _, who := range []string{"reader", ""} {
			w := request(path, who, "gzip", "document", "")
			if w.Code != 404 || w.Header().Get("Content-Encoding") != "" || strings.Contains(w.Body.String(), "Field notes") {
				t.Fatal("expected anonymous or revoked request to be denied", w.Code)
			}
		}
	}
}
