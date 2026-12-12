package main

import (
	"encoding/json"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func TestExpiredReview(t *testing.T) {
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer s.log.Close()
	m := &Meta{Owner: "owner", Grants: map[string]string{"writer": "writer", "reader": "reviewer"}}
	if err := s.Create(m); err != nil {
		t.Fatal(err)
	}
	if _, err := s.PutDoc(m.ID, "notes/a", json.RawMessage(`{"text":"draft"}`), 0, false, m.Owner, nil); err != nil {
		t.Fatal(err)
	}
	owner := &ctx{login: m.Owner, m: m}
	r := reviewRecord{ID: newID(), Writer: "writer", Reviewer: "reader", Kind: "doc", Path: "notes/a"}
	if err := s.review(owner, &r, "open", 0, nil, ""); err != nil {
		t.Fatal(err)
	}
	if err := s.review(&ctx{login: r.Writer, m: m}, &r, "propose", 1, json.RawMessage(`{"text":"replacement"}`), ""); err != nil {
		t.Fatal(err)
	}
	r.Expires = time.Now().Add(-time.Second)
	if err := writeJSON(filepath.Join(s.adir(m.ID), "reviews", r.ID+".json"), r); err != nil {
		t.Fatal(err)
	}
	for _, actor := range []string{r.Writer, r.Reviewer, m.Owner} {
		op := map[string]string{"writer": "propose", "owner": "apply"}[actor]
		if err := s.review(&ctx{login: actor, m: m}, &reviewRecord{ID: r.ID}, op, 1, r.After, r.Digest); err != errReviewGone {
			t.Fatalf("%s after expiry: %v", actor, err)
		}
	}
	if d, err := s.GetDoc(m.ID, r.Path); err != nil || d.V != 1 {
		t.Fatal("expired review changed the original")
	}
}

func TestChatDeliveryClaim(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	m := &Meta{Owner: "owner"}
	if err := s.Create(m); err != nil {
		t.Fatal(err)
	}
	p := "_chats/chat"
	d, err := s.PutDoc(m.ID, p, json.RawMessage(`{"owner":"owner","host":"local","agent":"requested"}`), 0, false, m.Owner, nil)
	if err != nil {
		t.Fatal(err)
	}
	c := &ctx{login: m.Owner, m: m, actor: map[string]string{"host": "local"}}
	var wg sync.WaitGroup
	won := make(chan deliveryClaim, 8)
	for range cap(won) {
		wg.Go(func() {
			claim := deliveryClaim{ID: newID(), Revision: d.V, Time: d.Time, Attempt: 1}
			if err := s.claim(c, p, claim); err == nil {
				won <- claim
			} else if err != errConflict {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if len(won) != 1 {
		t.Fatalf("got %d winning deliveries", len(won))
	}
	if err := s.log.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer s.log.Close()
	claim := <-won
	if err := s.claim(c, p, claim); err != errConflict {
		t.Fatal("claim replayed after restart")
	}
	for i := 2; i <= 3; i++ {
		claim.Attempt = i
		if err := s.claim(c, p, claim); err != nil {
			t.Fatal(err)
		}
	}
	claim.Attempt = 4
	if err := s.claim(c, p, claim); err != errConflict {
		t.Fatal("retry cap not enforced")
	}
}
