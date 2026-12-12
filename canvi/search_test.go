package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

func TestSearchSample(t *testing.T) {
	// A partial index may require the full text, but must never invent or
	// suppress a match. Exercise both edges and repeated occurrences.
	for _, word := range []string{"x", "be", "mango", "東京", "sūna", strings.Repeat("b", 127)} {
		for start := searchWindow - 100; start <= searchWindow+20; start++ {
			raw := "Title " + strings.Repeat("a", start-6) + word + " tailword " + strings.Repeat("c", searchWindow) + word
			full := searchText{raw, strings.ToLower(raw), nil}
			for _, at := range []int{-1, start, len(raw)} {
				sample := full.sample(at)
				for _, q := range [][]string{{word}, {"title", word}, {"book", "tailword", word}, {"unrelated", word}, {"tailword"}, {"title"}} {
					want, _, _ := full.match("book", q)
					if got, _, known := sample.match("book", q); known && got != want {
						t.Fatalf("window %d, cutoff at %d, query %v", at, start, q)
					}
				}
			}
		}
	}
}

func TestSearchRetentionAndInvalidation(t *testing.T) {
	var c searchCache
	long := strings.Repeat("x", maxText)
	sample := searchText{long, long, nil}.sample(0)
	for i := range 5000 {
		id := fmt.Sprint(i)
		c.remember(id, sample, searchHit{excerpt: "found"})
		c.remember(id, sample, searchHit{excerpt: "found again"})
	}
	if c.size > searchBudget || len(c.hits) > maxSearchHits || c.size < searchBudget/2 {
		t.Fatal("cache budget or duplicate accounting")
	}
	for i := range 5000 {
		c.forget(fmt.Sprint(i))
	}
	if c.size != 0 || len(c.hits) != 0 || len(c.text) != 0 {
		t.Fatal("cache retained deleted entries")
	}
}

func TestSearchConcurrentAccess(t *testing.T) {
	s, m := historyFixture(t, t.TempDir())
	defer s.log.Close()
	write := func(w string) { historyDoc(t, s, "notes/long", `{"text":"`+strings.Repeat("x", searchWindow*2)+w+`"}`) }
	write("apricot")
	prior := s.List()[0]
	find := func(term string) string {
		return s.search(prior, "visitor", "", []string{term}, sha256.Sum256([]byte(term)))
	}
	var wg sync.WaitGroup
	for range 5 {
		wg.Go(func() {
			for range 4 {
				if !strings.Contains(find("apricot"), "apricot") || find("peach") != "" {
					t.Error("wrong match on a cold or hot read")
				}
			}
		})
	}
	wg.Wait()
	write("peach")
	if find("apricot") != "" || !strings.Contains(find("peach"), "peach") {
		t.Fatal("stale result after edit")
	}
	if _, err := s.Update(m.ID, "owner", func(cur *Meta) { cur.Grants = nil }); err != nil {
		t.Fatal(err)
	}
	if find("peach") != "" {
		t.Fatal("a stale listing exposed content after revocation")
	}
	if err := s.Delete(m.ID, "owner"); err != nil {
		t.Fatal(err)
	}
	if find("peach") != "" || s.searchCache.size != 0 || len(s.searchCache.hits) != 0 {
		t.Fatal("deletion retained data")
	}
}

func BenchmarkColdSearch(b *testing.B) {
	s, err := Open(b.TempDir())
	if err != nil {
		b.Fatal(err)
	}
	defer s.log.Close()
	text := strings.Repeat("Roadmap work for the release team. ", 3700)
	for i := range 64 {
		m := &Meta{Title: fmt.Sprintf("Plan %d", i), Owner: "member", Type: "doc"}
		if err := s.Create(m); err != nil {
			b.Fatal(err)
		}
		body := json.RawMessage(`{"text":"` + text + ` final marker"}`)
		if _, err = s.PutDoc(m.ID, "notes/item", body, -1, false, "member", nil); err != nil {
			b.Fatal(err)
		}
	}
	sv, c := &Server{st: s}, &ctx{login: "member"}
	req := httptest.NewRequest("GET", "/api/a?gallery=1&q=final+marker&limit=50", nil)
	s.List()
	var response *httptest.ResponseRecorder
	for b.Loop() {
		s.searchCache = searchCache{}
		response = httptest.NewRecorder()
		sv.list(response, req, c)
	}
	var page struct {
		Total int
		Items []galleryCard
	}
	if response.Code != 200 || json.Unmarshal(response.Body.Bytes(), &page) != nil || page.Total != 64 || len(page.Items) != 50 || !strings.Contains(page.Items[0].Found, "final marker") {
		b.Fatal("incorrect search result")
	}
}

func TestSearchWords(t *testing.T) {
	for _, text := range []string{"", "a b", "  a  b\n \t c ", "café\u2003行", "a\x00b", "x\xff y", "\r\n", "abc" + strings.Repeat("界", maxText/3+2), strings.Repeat("x", maxText-1) + "  z"} {
		want := strings.Join(strings.Fields(text), " ")
		want = strings.ToValidUTF8(want[:min(len(want), maxText)], "")
		if got := searchWords(text); got != want {
			t.Fatalf("word extraction changed for %q", text[:min(18, len(text))])
		}
	}
}
