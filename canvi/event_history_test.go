package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func historyFixture(t *testing.T, dir string) (*Store, *Meta) {
	t.Helper()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	m := &Meta{ID: "test", Owner: "owner", Grants: map[string]string{"visitor": "view"}}
	if err := s.Create(m); err != nil {
		t.Fatal(err)
	}
	return s, m
}

func historyDoc(t *testing.T, s *Store, path, body string) {
	t.Helper()
	var data json.RawMessage
	if body != "" {
		data = json.RawMessage(body)
	}
	if _, err := s.PutDoc("test", path, data, -1, false, "owner", nil); err != nil {
		t.Fatal(err)
	}
}

func historyStream(s *Store, user string) string {
	req := httptest.NewRequest("GET", "/api/events?since=0&a=test", nil)
	ctxDone, cancel := context.WithCancel(req.Context())
	cancel() // read just the backlog, not the continuing stream
	w := httptest.NewRecorder()
	(&Server{st: s}).events(w, req.WithContext(ctxDone), &ctx{login: user})
	return w.Body.String()
}

func TestEventLargeRevisionRestart(t *testing.T) {
	dir := t.TempDir()
	s, m := historyFixture(t, dir)
	// Under the request limit, over 4 MiB when escaped in the JSONL record.
	historyDoc(t, s, "notes/large", `{"value":"`+strings.Repeat("<", 720000)+`"}`)
	historyDoc(t, s, "notes/large", `{"value":"second"}`)
	c := &ctx{login: "owner", m: m}
	before, err := s.summarize(c, nil, 50)
	if err != nil {
		t.Fatal(err)
	}
	historyDoc(t, s, "notes/tail", `{"value":"visible"}`)
	if err = s.log.Close(); err != nil {
		t.Fatal(err)
	}
	next, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer next.log.Close()
	delta, err := next.summarize(c, []string{before.Cursor}, 50)
	if err != nil || len(delta.Objects) != 1 || delta.Objects[0].ID != "notes/tail" {
		t.Fatalf("lost change after large input, delta=%v, err=%v", delta, err)
	}
	historyDoc(t, next, "notes/tail", `{"value":"later"}`)
	if len(next.evs) != 5 || next.evs[4].Seq != 5 {
		t.Fatal("event sequence rewound after restart")
	}
}

func TestEventReplayCurrentOnly(t *testing.T) {
	dir := t.TempDir()
	s, _ := historyFixture(t, dir)
	historyDoc(t, s, "notes/count", `{"v":9007199254740992}`)
	historyDoc(t, s, "notes/count", "")
	historyDoc(t, s, "notes/count", `{"v":9007199254740993}`)
	historyDoc(t, s, "notes/nested", `{ "obj": [ 1, 2 ], "name": "<&>" }`)
	historyDoc(t, s, "notes/deleted", `{"value":"deleted content"}`)
	historyDoc(t, s, "notes/deleted", "")
	historyDoc(t, s, "users/owner/secret", `{"value":"private"}`)
	historyDoc(t, s, "_chats/secret", `{"owner":"owner","value":"chat only"}`)
	check := func(s *Store) {
		t.Helper()
		for _, e := range s.evs {
			if e.Type == "doc" {
				if data := e.Data.(docEvent).Data; data != nil {
					t.Error("event history retains an old document body")
					break
				}
			}
		}
		stream := historyStream(s, "visitor")
		for _, text := range []string{"private", "chat only", "9007199254740992", "deleted content"} {
			if strings.Contains(stream, text) {
				t.Errorf("private or outdated data in replay: %q", text)
			}
		}
		for _, text := range []string{"9007199254740993", `"obj":[1,2]`, `"deleted":true`} {
			if strings.Count(stream, text) != 1 {
				t.Errorf("current change not replayed exactly once: %q", text)
			}
		}
		owner := historyStream(s, "owner")
		if !strings.Contains(owner, "chat only") || !strings.Contains(owner, "private") {
			t.Error("owner lost private updates")
		}
	}
	check(s)
	if err := s.log.Close(); err != nil {
		t.Fatal(err)
	}
	next, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer next.log.Close()
	check(next)
	if _, err = next.Update("test", "owner", func(m *Meta) { m.Grants = nil }); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(historyStream(next, "visitor"), "data:") {
		t.Fatal("revoked reader received content")
	}
}

func TestEventCorruptHistory(t *testing.T) {
	for _, tail := range []string{"broken\n", `{"seq":2`, `{"seq":4,"type":"meta","a":"test"}` + "\n"} {
		dir := t.TempDir()
		s, _ := historyFixture(t, dir)
		if _, err := s.log.WriteString(tail); err != nil {
			t.Fatal(err)
		}
		s.log.Close()
		path := filepath.Join(dir, "events.jsonl")
		before, _ := os.ReadFile(path)
		if reopened, err := Open(dir); err == nil {
			reopened.log.Close()
			t.Error("silently accepted an unreadable or out-of-order log")
		}
		after, _ := os.ReadFile(path)
		if string(before) != string(after) {
			t.Fatal("opening the store rewrote history")
		}
	}
}

func TestEventLiveAndCLI(t *testing.T) {
	s, _ := historyFixture(t, t.TempDir())
	defer s.log.Close()
	backlog, live := s.Subscribe(0, "")
	defer s.Unsubscribe(live)
	historyDoc(t, s, "notes/a", `{"value":1e400}`)
	e := <-live
	if len(backlog) != 1 || e.Seq != 2 || string(e.Data.(docEvent).Data) != `{"value":1e400}` {
		t.Fatal("live notification was modified")
	}
	historyDoc(t, s, "notes/b", `{"text":"`+strings.Repeat("<", 750000)+`"}`)
	historyDoc(t, s, "notes/c", `{"value":"last"}`)
	stream := historyStream(s, "owner")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, stream) }))
	defer server.Close()
	var seen []int
	err := (&client{url: server.URL}).stream("/api/events", func(raw []byte, e Event) { seen = append(seen, e.Seq) })
	if err != nil || !slices.Equal(seen, []int{1, 2, 3, 4}) {
		t.Fatalf("CLI skipped events, got %v, err %v", seen, err)
	}
}

func TestReviewNumericIdentity(t *testing.T) {
	a, b := json.RawMessage(`{"n":9007199254740992}`), json.RawMessage(`{"n":9007199254740993}`)
	if sameJSON(a, b) {
		t.Fatal("different exact values considered the same proposal")
	}
	if !sameJSON(b, json.RawMessage(`{ "n":9007199254740993 }`)) {
		t.Fatal("formatting changed comparison")
	}
}
