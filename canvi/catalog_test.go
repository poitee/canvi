package main

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// Use the real metadata files and permission filter, then check the visible
// result outside the measurement. The browser path is in test/navigation.mjs.
func BenchmarkGalleryList(b *testing.B) {
	s, err := Open(b.TempDir())
	if err != nil {
		b.Fatal(err)
	}
	defer s.log.Close()
	for i := range 1000 {
		if err := s.Create(&Meta{Owner: "member", Title: fmt.Sprintf("Plan %04d", i), Type: "doc", Folder: "Project"}); err != nil {
			b.Fatal(err)
		}
	}
	if err := s.Create(&Meta{Owner: "outsider", Title: "Private", Type: "doc"}); err != nil {
		b.Fatal(err)
	}
	sv, c := &Server{st: s}, &ctx{login: "member"}
	req := httptest.NewRequest("GET", "/api/a?gallery=1&limit=50", nil)
	var w *httptest.ResponseRecorder
	for b.Loop() {
		w = httptest.NewRecorder()
		sv.list(w, req, c)
		if w.Code != 200 {
			b.Fatal(w.Code)
		}
	}
	var result struct {
		Total int
		Items []galleryCard
	}
	if json.Unmarshal(w.Body.Bytes(), &result) != nil || result.Total != 1000 || len(result.Items) != 50 {
		b.Fatal("wrong gallery size")
	}
	for i, item := range result.Items {
		if item.Title != fmt.Sprintf("Plan %04d", 999-i) || item.Folder != "Project" || item.Owner != "member" {
			b.Fatalf("bad result at %d", i)
		}
	}
	b.ReportMetric(float64(w.Body.Len()), "bytes/response")
}

func TestCatalogLifecycle(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if s.log != nil {
			s.log.Close()
		}
	})
	list := func(st *Store, login string) []galleryCard {
		t.Helper()
		w := httptest.NewRecorder()
		sv := Server{st: st}
		sv.list(w, httptest.NewRequest("GET", "/api/a?gallery=1&limit=50", nil), &ctx{login: login})
		var result struct{ Items []galleryCard }
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil {
			t.Fatal("gallery list failed")
		}
		return result.Items
	}
	if len(list(s, "member")) != 0 {
		t.Fatal("initial store not empty")
	}
	m := &Meta{Owner: "member", Access: "private", Title: "Draft", Folder: "A", Grants: map[string]string{"visitor": "view"}, Subs: []Sub{{Host: "work"}}}
	if err := s.Create(m); err != nil {
		t.Fatal(err)
	}
	m.Title, m.Grants["visitor"], m.Subs[0].Host = "Not saved", "edit", "Not saved"
	if got := list(s, "visitor"); len(got) != 1 || got[0].Title != "Draft" || got[0].Shared {
		t.Fatal("unsaved data or owner state leaked")
	}
	before := s.List()[0]
	if before.Grants["visitor"] != "view" || before.Subs[0].Host != "work" {
		t.Fatal("catalog shares mutable creation inputs")
	}
	updated, err := s.Update(m.ID, "member", func(live *Meta) {
		live.Title, live.Folder = "Private", "B"
		delete(live.Grants, "visitor")
	})
	if err != nil {
		t.Fatal(err)
	}
	updated.Grants["visitor"] = "edit"
	updated.Title = "Not saved"
	if got := list(s, "visitor"); len(got) != 0 {
		t.Fatal("withdrawn grant survived")
	}
	if before.Title != "Draft" || before.Grants["visitor"] != "view" {
		t.Fatal("an active reader's data was mutated")
	}
	if got := list(s, "member"); len(got) != 1 || got[0].Title != "Private" || got[0].Folder != "B" || got[0].Shared {
		t.Fatal("wrong title, folder or access")
	}
	if _, err = s.Update(m.ID, "member", func(live *Meta) { live.Access = "tailnet"; live.Archived = true }); err != nil {
		t.Fatal(err)
	}
	if len(list(s, "visitor")) != 0 {
		t.Fatal("archive survived filtering")
	}
	if _, err = s.Update(m.ID, "member", func(live *Meta) { live.Archived = false }); err != nil {
		t.Fatal(err)
	}
	title := "Published"
	if _, err = s.Commit(m.ID, Commit{Title: &title, By: "member", Base: 0}); err != nil {
		t.Fatal(err)
	}
	title = "Wrong"
	if _, err = s.Commit(m.ID, Commit{Title: &title, By: "member", Base: 0}); err != errConflict {
		t.Fatalf("expected conflict, got %v", err)
	}
	if got := list(s, "visitor"); len(got) != 1 || got[0].Title != "Published" {
		t.Fatal("failed publish visible")
	}
	live, err := s.Meta(m.ID)
	if err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	fork, err := s.forkLocked(live, "Private copy")
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	if len(list(s, "visitor")) != 1 || len(list(s, "member")) != 2 {
		t.Fatal("incorrect experiment visibility")
	}
	if err = s.Delete(m.ID, "member"); err != nil {
		t.Fatal(err)
	}
	if got := list(s, "member"); len(got) != 1 || got[0].ID != fork.ID || len(list(s, "visitor")) != 0 {
		t.Fatal("deleted item survived")
	}
	if err = s.log.Close(); err != nil {
		t.Fatal(err)
	}
	s.log = nil
	reopened, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.log.Close()
	if got := list(reopened, "member"); len(got) != 1 || got[0].ID != fork.ID || len(list(reopened, "visitor")) != 0 {
		t.Fatal("restart mismatch")
	}
}

func TestCatalogConcurrentReaders(t *testing.T) {
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer s.log.Close()
	m := &Meta{Owner: "owner", Title: "Private"}
	if err = s.Create(m); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for range 5 {
		wg.Go(func() {
			for range 128 {
				list := s.List()
				if len(list) != 1 || (role(list[0], "guest") > 0) != (list[0].Title == "Shared") {
					t.Error("mixed revisions in list")
					return
				}
			}
		})
	}
	for i := range 64 {
		_, err = s.Update(m.ID, m.Owner, func(live *Meta) {
			if i%2 == 0 {
				live.Title = "Shared"
				live.Grants = map[string]string{"guest": "view"}
			} else {
				live.Title = "Private"
				live.Grants = nil
			}
		})
		if err != nil {
			t.Fatal(err)
		}
		if (role(s.List()[0], "guest") > 0) != (i%2 == 0) {
			t.Fatal("stale permission after write")
		}
	}
	wg.Wait()
}

func TestCatalogOversize(t *testing.T) {
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer s.log.Close()
	m := &Meta{Owner: "owner", Title: "Short"}
	if err := s.Create(m); err != nil {
		t.Fatal(err)
	}
	if len(s.List()) != 1 {
		t.Fatal("missing short entry")
	}
	// Simulate growth just beyond the budget without writing a large event.
	s.mu.Lock()
	m.Title = strings.Repeat("x", catalogBudget)
	err = writeJSON(filepath.Join(s.adir(m.ID), "meta.json"), m)
	s.catalog.saved(m)
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		got := s.List()
		if len(got) != 1 || len(got[0].Title) != catalogBudget || !s.catalog.oversize || s.catalog.byID != nil || s.catalog.sorted != nil {
			t.Fatal("oversize scan dropped data or retained a snapshot")
		}
	}
	if _, err = s.Update(m.ID, m.Owner, func(live *Meta) { live.Title = "Small again" }); err != nil {
		t.Fatal(err)
	}
	if got := s.List(); len(got) != 1 || got[0].Title != "Small again" || s.catalog.oversize || s.catalog.byID == nil {
		t.Fatal("index did not recover after shrinking")
	}
}

func TestCatalogPartialRead(t *testing.T) {
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer s.log.Close()
	for _, id := range []string{"one", "two"} {
		if err := s.Create(&Meta{ID: id, Owner: "owner", Title: id}); err != nil {
			t.Fatal(err)
		}
	}
	path := filepath.Join(s.adir("two"), "meta.json")
	for _, invalid := range []any{42, Meta{ID: "one", Owner: "other"}} {
		if err := writeJSON(path, invalid); err != nil {
			t.Fatal(err)
		}
		if got := s.List(); len(got) != 1 || got[0].ID != "one" || got[0].Owner != "owner" || s.catalog.byID != nil {
			t.Fatal("invalid record was returned or a partial index was cached")
		}
	}
	if err := writeJSON(path, &Meta{ID: "two", Owner: "owner"}); err != nil {
		t.Fatal(err)
	}
	if got := s.List(); len(got) != 2 || s.catalog.byID == nil {
		t.Fatal("repaired record missed after partial scan")
	}
}
