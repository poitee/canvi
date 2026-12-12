package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"
)

func reviewBoard(t *testing.T) (*Store, *ctx, func(string) reviewRecord) {
	t.Helper()
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.log.Close() })
	board := &Meta{Owner: "owner", Type: "whiteboard",
		Grants: map[string]string{"one": "writer", "two": "writer", "reader": "reviewer"}}
	if err := s.Create(board); err != nil {
		t.Fatal(err)
	}
	owner := &ctx{login: board.Owner, m: board}
	for _, key := range []string{"shapes/plan", "shapes/time"} {
		if _, err := s.PutDoc(board.ID, key, json.RawMessage(`{"kind":"note","text":"Start"}`), 0, false, board.Owner, nil); err != nil {
			t.Fatal(err)
		}
	}
	return s, owner, func(writer string) reviewRecord {
		t.Helper()
		rec := reviewRecord{ID: newID(), Writer: writer, Reviewer: "reader", Kind: "doc", Path: "shapes/plan", Evidence: &reviewEvidence{Path: "shapes/time"}}
		if err := s.review(owner, &rec, "open", 0, nil, ""); err != nil {
			t.Fatal(err)
		}
		draft, _ := json.Marshal(map[string]string{"kind": "note", "text": writer})
		if err := s.review(&ctx{m: board, login: writer}, &rec, "propose", 1, draft, ""); err != nil {
			t.Fatal(err)
		}
		return rec
	}
}

func TestCompetingReviewApprovals(t *testing.T) {
	s, owner, submit := reviewBoard(t)
	a, b := submit("one"), submit("two")
	type outcome struct {
		record reviewRecord
		err    error
	}
	start := make(chan struct{})
	results := make(chan outcome, 2)
	for _, draft := range []reviewRecord{a, b} {
		go func() {
			<-start
			err := s.review(owner, &draft, "apply", 0, nil, draft.Digest)
			results <- outcome{draft, err}
		}()
	}
	close(start)
	winner, other := <-results, <-results
	if winner.err != nil {
		winner, other = other, winner
	}
	if winner.err != nil || other.err != errConflict || !other.record.Conflict {
		t.Fatalf("expected one approval and one conflict, got %v and %v", winner.err, other.err)
	}
	d, err := s.GetDoc(owner.m.ID, a.Path)
	if err != nil || d.V != 2 || !bytes.Equal(d.Data, winner.record.After) || !bytes.Equal(d.Data, other.record.Current) {
		t.Fatal("the conflict must show the one approved edit")
	}
	if err := s.doReview(owner, &winner.record, "undo", reviewInput{Base: 2, Approve: winner.record.Digest}); err != nil {
		t.Fatal(err)
	}
	// Restoring the original value must not reactivate the losing approval.
	if err := s.review(owner, &other.record, "apply", 0, nil, other.record.Digest); err != errConflict {
		t.Fatalf("stale sibling after undo: %v", err)
	}
}

func TestReviewWaitCleanup(t *testing.T) {
	for _, mode := range []string{"cancel", "role loss", "supporting edit", "grant version"} {
		t.Run(mode, func(t *testing.T) {
			s, owner, submit := reviewBoard(t)
			r := submit("one")
			sv := &Server{st: s, dev: r.Writer, url: "http://canvi.test"}
			path := "/api/a/" + owner.m.ID + "/reviews/" + r.ID + "/wait?seconds=10&since=" + url.QueryEscape(r.Updated.Format(time.RFC3339Nano))
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			req := httptest.NewRequestWithContext(ctx, "GET", sv.url+path, nil)
			w := httptest.NewRecorder()
			done := make(chan struct{})
			go func() { defer close(done); sv.Handler().ServeHTTP(w, req) }()
			count := func() int { s.subMu.Lock(); defer s.subMu.Unlock(); return len(s.waiters) }
			deadline := time.Now().Add(2 * time.Second)
			for count() == 0 && time.Now().Before(deadline) {
				select {
				case <-done:
					t.Fatalf("wait ended unexpectedly with %d", w.Code)
				case <-time.After(time.Millisecond):
				}
			}
			if count() != 1 {
				t.Fatal("subscription not registered")
			}
			switch mode {
			case "cancel":
				cancel()
			case "role loss", "grant version":
				if _, err := s.Update(owner.m.ID, owner.login, func(m *Meta) {
					m.GrantVersion++
					if mode == "role loss" {
						delete(m.Grants, r.Writer)
					}
				}); err != nil {
					t.Fatal(err)
				}
			case "supporting edit":
				if _, err := s.PutDoc(owner.m.ID, r.Evidence.Path, json.RawMessage(`{"kind":"note","text":"Changed"}`), 1, false, owner.login, nil); err != nil {
					t.Fatal(err)
				}
			}
			select {
			case <-done:
			case <-time.After(2 * time.Second):
				t.Fatal("wait did not stop promptly")
			}
			if count() != 0 {
				t.Fatal("subscription survived request")
			}
			if mode == "supporting edit" {
				var reply struct {
					Changed bool
					Review  reviewRecord
				}
				if json.Unmarshal(w.Body.Bytes(), &reply) != nil || !reply.Changed || !reply.Review.Conflict || reply.Review.Evidence == nil || !reply.Review.Evidence.Changed {
					t.Fatal("expected an evidence conflict")
				}
			} else if bytes.Contains(w.Body.Bytes(), []byte(r.Digest)) || mode == "role loss" && w.Code != 404 || mode == "grant version" && w.Code != 410 || mode == "cancel" && w.Body.Len() != 0 {
				t.Fatalf("unexpected response for withdrawn access or cancellation, status %d", w.Code)
			}
		})
	}
}

// Check the HTTP envelope too. A worker receiving one object must not
// depend on the broker silently ignoring private fields in a larger reply.
func TestBrokerReviewEnvelope(t *testing.T) {
	s, owner, _ := reviewBoard(t)
	m, err := s.Update(owner.m.ID, owner.login, func(m *Meta) { m.Head = 1 })
	if err != nil {
		t.Fatal(err)
	}
	comment, err := s.PutDoc(m.ID, "_comments/pin", json.RawMessage(`{"anchor":{"kind":"pin","revision":1,"object":"@plan","points":[[0,0]]}}`), 0, false, m.Owner, nil)
	if err != nil {
		t.Fatal(err)
	}
	note, err := s.GetDoc(m.ID, "shapes/plan")
	if err != nil {
		t.Fatal(err)
	}
	expected := stamp("shapes/plan", note.V, note.Time, note.Data)
	r := reviewRecord{ID: newID(), Writer: "one", Reviewer: "reader", Kind: "doc", Path: expected.Path, Evidence: &reviewEvidence{Path: "shapes/time"}}
	in := reviewInput{Objective: "private goal", Expected: &expected, Origin: &reviewOrigin{ID: "pin", Revision: comment.V, Time: comment.Time}}
	if err := s.doReview(owner, &r, "open", in); err != nil {
		t.Fatal(err)
	}
	writer := &ctx{m: m, login: r.Writer}
	if err := s.doReview(writer, &r, "propose", reviewInput{Base: 1, After: json.RawMessage(`{"kind":"note","text":"earlier draft"}`)}); err != nil {
		t.Fatal(err)
	}
	if err := s.doReview(owner, &r, "changes", reviewInput{Digest: r.Digest, Message: "private feedback"}); err != nil {
		t.Fatal(err)
	}
	if err := s.doReview(writer, &r, "revise", reviewInput{Digest: r.Digest, Base: 1, Rationale: "private reason", After: json.RawMessage(`{"kind":"note","text":"revised"}`)}); err != nil {
		t.Fatal(err)
	}
	sv := &Server{st: s, url: "https://canvi.test"}
	path := sv.url + "/api/a/" + m.ID + "/reviews/" + r.ID
	check := func(broker, conflict bool) {
		t.Helper()
		method, endpoint, status := "GET", path, 200
		if conflict {
			method, endpoint, status = "POST", path+"/propose", 409
		}
		req := httptest.NewRequest(method, endpoint, bytes.NewBufferString(`{"base":1,"after":{"kind":"note"}}`))
		req.Header.Set("X-Canvi", "1")
		req.Header.Set("Tailscale-User-Login", r.Writer)
		if broker {
			req.Header.Set("X-Canvi-Review-Broker", "1")
		}
		w := httptest.NewRecorder()
		sv.Handler().ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("unexpected status %d", w.Code)
		}
		for _, field := range []string{"origin", "messages", "evidence", "objective", "rationale", "history"} {
			if bytes.Contains(w.Body.Bytes(), []byte(`"`+field+`":`)) == broker {
				t.Fatalf("unexpected visibility of %s in broker=%t conflict=%t", field, broker, conflict)
			}
		}
	}
	check(false, false)
	check(true, false)
	if _, err := s.PutDoc(m.ID, "shapes/time", json.RawMessage(`{"kind":"note","text":"later evidence"}`), 1, false, m.Owner, nil); err != nil {
		t.Fatal(err)
	}
	check(true, true)
	check(false, true)
}
