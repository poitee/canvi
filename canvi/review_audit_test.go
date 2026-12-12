package main

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLiveServerRefusesRehearsal(t *testing.T) {
	for _, method := range []string{"GET", "POST"} {
		req := httptest.NewRequest(method, "/", nil)
		req.Header.Set("X-Canvi-Dev-Only", "1")
		w := httptest.NewRecorder()
		(&Server{}).review(w, req, &ctx{login: "writer"})
		if w.Code != 403 || w.Header().Get("X-Canvi-Dev-Only") != "" {
			t.Fatalf("live service allowed rehearsal via %s", method)
		}
	}
}

func TestReviewAuditUnavailable(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer s.log.Close()
	m := &Meta{Owner: "owner", Grants: map[string]string{"writer": "writer", "reader": "reviewer"}}
	if err := s.Create(m); err != nil {
		t.Fatal(err)
	}
	if _, err := s.PutDoc(m.ID, "notes/a", json.RawMessage("1"), 0, false, m.Owner, nil); err != nil {
		t.Fatal(err)
	}
	owner := &ctx{login: m.Owner, m: m}
	writer := &ctx{login: "writer", m: m}
	r := reviewRecord{ID: newID(), Writer: writer.login, Reviewer: "reader", Kind: "doc", Path: "notes/a"}
	if err := s.review(owner, &r, "open", 0, nil, ""); err != nil {
		t.Fatal(err)
	}
	audit := filepath.Join(dir, "review-audit.jsonl")
	permissions := func(mode os.FileMode) {
		t.Helper()
		if err := os.Chmod(audit, mode); err != nil {
			t.Fatal(err)
		}
	}
	permissions(0644)
	if err := s.review(writer, &r, "propose", 1, json.RawMessage("2"), ""); err == nil {
		t.Fatal("proposal accepted without private audit")
	}
	read := reviewRecord{ID: r.ID}
	if err := s.review(owner, &read, "", 0, nil, ""); err != nil || read.Digest != "" {
		t.Fatal("expected readable unchanged review")
	}
	permissions(0600)
	if err := s.review(writer, &r, "propose", 1, json.RawMessage("2"), ""); err != nil {
		t.Fatal(err)
	}
	f, err := os.OpenFile(audit, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.WriteString("{"); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	if err := s.review(owner, &r, "apply", 0, nil, r.Digest); err == nil {
		t.Fatal("approval accepted with a truncated audit")
	}
	if d, err := s.GetDoc(m.ID, r.Path); err != nil || d.V != 1 {
		t.Fatal("failed approval changed target")
	}
	if err := s.review(owner, &r, "revoke", 0, nil, ""); err == nil || !strings.Contains(err.Error(), "revoked but audit incomplete") {
		t.Fatalf("expected explicit audit warning for emergency revoke, got %v", err)
	}
	if err := s.review(writer, &read, "", 0, nil, ""); err != errNotFound {
		t.Fatalf("emergency revoke failed: %v", err)
	}
}
