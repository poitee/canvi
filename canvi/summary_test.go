package main

import (
	"encoding/json"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestSummaryCursor(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { s.log.Close() }()
	m := &Meta{Owner: "test"}
	if err := s.Create(m); err != nil {
		t.Fatal(err)
	}
	c := &ctx{m: m, login: m.Owner, role: rank["owner"]}
	read := func(token string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", "http://localhost/api/a/"+m.ID+"/summary?since="+token, nil)
		w := httptest.NewRecorder()
		(&Server{st: s, addr: "localhost", dev: m.Owner}).Handler().ServeHTTP(w, r)
		return w
	}
	put := func(id string, data json.RawMessage) {
		if _, err := s.PutDoc(m.ID, id, data, -1, false, m.Owner, nil); err != nil {
			t.Fatal(err)
		}
	}
	put("notes/x", json.RawMessage(`{"text":"retired"}`))
	base, err := s.summarize(c, nil, 1)
	if err != nil {
		t.Fatal(err)
	}
	cur, ok := s.readCursor(c, base.Cursor)
	if !ok || cur.To.Seq == 0 {
		t.Fatal("no checkpoint")
	}
	cur.Expires = time.Now().Add(-time.Second).Unix()
	if w := read(s.signCursor(c, cur)); w.Code != 410 || !strings.Contains(w.Body.String(), "run canvi summary again") {
		t.Fatalf("expired cursor: %d %s", w.Code, w.Body)
	}
	put("notes/x", nil)
	put("notes/y", json.RawMessage(`{"text":"new"}`))
	if err := s.log.Close(); err != nil {
		t.Fatal(err)
	}
	next, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	s = next
	w := read(base.Cursor)
	var got artifactSummary
	want := []summaryObject{
		{Kind: "doc", ID: "notes/x", Action: "delete", Revision: 2},
		{Kind: "doc", ID: "notes/y", Action: "upsert", Revision: 1, Excerpt: "new"},
	}
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &got) != nil || !reflect.DeepEqual(got.Objects, want) {
		t.Fatalf("resume after restart: %d %s", w.Code, w.Body)
	}
}

func TestSummaryExcerpt(t *testing.T) {
	prefix := strings.Repeat("é", 159)
	for input, want := range map[string]string{
		"  a\n  b\t":  "a b",
		prefix + " x": prefix + "…",
		prefix + "x ": prefix + "x",
		prefix + "xy": prefix + "…",
	} {
		if got := excerpt(input); got != want {
			t.Errorf("excerpt = %q, want %q", got, want)
		}
	}
}
