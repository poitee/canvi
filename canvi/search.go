package main

import (
	"crypto/sha256"
	"maps"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"unicode/utf8"
)

// Keep a bounded working set of searchable prose. If the text does not
// fit, remember at most one short result per artifact so paging the same
// query does not immediately rescan the store. Never retain raw queries.
const (
	searchBudget  = 8 << 20
	maxSearchHits = 2048
)

type searchHit struct {
	query   [sha256.Size]byte
	excerpt string
}

// Keep a short window around the most recent match. Store hashes of
// three-byte sequences outside it, including sequences that cross an edge.
// A hash can rule out a term, never confirm one. If uncertain, reread.
const searchWindow = 8 << 10

type outsideWindow struct {
	bits          [256]uint64
	before, after bool
}

type searchText struct {
	text, low string
	outside   *outsideWindow
}

func gram(s string, i int) (byte, uint64) {
	h := (uint32(s[i])*251+uint32(s[i+1]))*251 + uint32(s[i+2])
	return byte(h >> 6), uint64(1) << (h & 63)
}

func (p *outsideWindow) has(s string, i int) bool {
	if len(s) < 3 {
		return true
	}
	slot, bit := gram(s, i)
	return p.bits[slot]&bit != 0
}

func (t searchText) sample(at int) searchText {
	if len(t.low) <= searchWindow {
		return t
	}
	from := min(max(0, at-searchWindow/2), len(t.low)-searchWindow)
	to := from + searchWindow
	p := &outsideWindow{before: from > 0, after: to < len(t.low)}
	for _, part := range [...]string{t.low[:from+2], t.low[to-2:]} {
		for i := 0; i+2 < len(part); i++ {
			slot, bit := gram(part, i)
			p.bits[slot] |= bit
		}
	}
	return searchText{strings.Clone(t.text[from:to]), strings.Clone(t.low[from:to]), p}
}

type searchCache struct {
	text map[string]searchText
	hits map[string]searchHit
	size int
}

func searchWeight(id string, t searchText) int {
	n := 128 + len(id) + len(t.text) + len(t.low)
	if t.outside != nil {
		n += len(t.outside.bits)*8 + 8
	}
	return n
}

// Access to the cache is under subMu. A write already holds the store
// lock, so no reader can put stale data back after an invalidation.
func (c *searchCache) forget(id string) {
	if t, ok := c.text[id]; ok {
		c.size -= searchWeight(id, t)
		delete(c.text, id)
	}
	delete(c.hits, id)
}

func (c *searchCache) remember(id string, t searchText, hit searchHit) {
	c.forget(id)
	weight := searchWeight(id, t)
	if c.size+weight <= searchBudget {
		if c.text == nil {
			c.text = map[string]searchText{}
		}
		c.text[id] = t
		c.size += weight
		if t.outside == nil {
			return
		}
	}
	if len(c.hits) < maxSearchHits {
		if c.hits == nil {
			c.hits = map[string]searchHit{}
		}
		c.hits[id] = hit
	}
}

func (s *Store) search(m *Meta, login, name string, words []string, query [sha256.Size]byte) string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	// The listing may predate a revocation or a rename. Only reuse text
	// while the reader can still see this item under the same name.
	current := s.catalog.byID[m.ID]
	if current == nil {
		var err error
		current, err = s.Meta(m.ID)
		if err != nil {
			return ""
		}
	}
	if current.ID != m.ID || role(current, login) == 0 || current.Title != m.Title || current.Folder != m.Folder || current.Head != m.Head {
		return ""
	}
	s.subMu.Lock()
	t, ok := s.searchCache.text[m.ID]
	hit, cached := s.searchCache.hits[m.ID]
	s.subMu.Unlock()
	if cached && hit.query == query {
		return hit.excerpt
	}
	if ok {
		if excerpt, _, complete := t.match(name, words); complete {
			return excerpt
		}
	}
	full := s.sharedText(current)
	found, at, _ := full.match(name, words)
	if !ok || at >= 0 {
		t = full.sample(at)
	}
	s.subMu.Lock()
	s.searchCache.remember(m.ID, t, searchHit{query, found})
	s.subMu.Unlock()
	return found
}

// Return the excerpt, first body match and whether the answer is certain.
// A word extending past the window contains a first or last trigram
// outside it. An earlier occurrence can also change which excerpt to show.
func (t searchText) match(name string, words []string) (string, int, bool) {
	first := -1
	incomplete := false
	p := t.outside
	for _, w := range words {
		if strings.Contains(name, w) {
			continue
		}
		i := strings.Index(t.low, w)
		if i < 0 {
			if p == nil || !p.has(w, 0) && !p.has(w, len(w)-3) {
				return "", -1, true
			}
			incomplete = true
		} else if first < 0 {
			first = i
			if p != nil && (p.before && (i < 60 || p.has(w, 0)) || p.after && i+90 > len(t.text)) {
				incomplete = true
			}
		}
	}
	if incomplete || first < 0 {
		return "", -1, !incomplete
	}
	return "…" + strings.ToValidUTF8(t.text[max(0, first-60):min(len(t.text), first+90)], "") + "…", first, true
}

// Index only prose and documents shared by every viewer. The shared
// index deliberately omits comments even though viewers may read them.
func (s *Store) sharedText(m *Meta) searchText {
	var b strings.Builder
	add := func(raw []byte) {
		if b.Len() > 0 {
			b.WriteByte('\n')
		}
		b.Write(raw)
	}
	if v, err := s.Version(m.ID, m.Head); err == nil {
		for _, p := range slices.Sorted(maps.Keys(v.Files)) {
			if f := v.Files[p]; textRe.MatchString(p) && f.Size <= maxDoc && b.Len() < maxText {
				raw, _ := os.ReadFile(s.BlobPath(f.Hash))
				if strings.Contains(strings.ToLower(path.Ext(p)), "htm") {
					raw = []byte(prose(string(raw)))
				}
				add(raw)
			}
		}
	}
	root := filepath.Join(s.adir(m.ID), "d")
	filepath.WalkDir(root, func(p string, e os.DirEntry, err error) error {
		if b.Len() >= maxText {
			return filepath.SkipAll
		}
		if err != nil || p == root {
			return nil
		}
		rel, err := filepath.Rel(root, p)
		if err != nil {
			return nil
		}
		rel = filepath.ToSlash(rel)
		if e.IsDir() {
			if strings.HasPrefix(rel, "_") || rel == "users" {
				return filepath.SkipDir
			}
			return nil
		}
		doc, ok := strings.CutSuffix(rel, ".json")
		if !ok || !e.Type().IsRegular() || strings.HasPrefix(doc, "_") {
			return nil
		}
		if rd, _ := docRule(doc, ""); rd > rank["view"] {
			return nil
		}
		if cleaned, valid := safePath(doc); !valid || cleaned != doc {
			return nil
		}
		var d Doc
		if readJSON(p, &d) == nil {
			add(d.Data)
		}
		return nil
	})
	said := searchWords(b.String())
	if len(said) <= searchWindow && b.Cap() > len(said)+1024 {
		said = strings.Clone(said)
	}
	low := strings.ToLower(said)
	if len(low) != len(said) {
		said = low
	}
	return searchText{said, low, nil}
}

// Most documents are compact JSON or prose that is already spaced. For
// other input, preserve normal Unicode word boundaries and the byte limit.
func searchWords(input string) string {
	text := strings.TrimSpace(input)
	end := min(len(text), maxText)
	for i := 0; i < end; i++ {
		c := text[i]
		if c >= utf8.RuneSelf || c < ' ' || c == ' ' && i > 0 && text[i-1] == ' ' {
			var normal strings.Builder
			normal.Grow(end)
			for word := range strings.FieldsSeq(text) {
				if normal.Len() > 0 {
					normal.WriteByte(' ')
				}
				normal.WriteString(word[:min(len(word), maxText-normal.Len())])
				if normal.Len() >= maxText {
					break
				}
			}
			s := normal.String()
			if !utf8.ValidString(s) {
				s = strings.ToValidUTF8(s, "")
			}
			return s
		}
	}
	return text[:end]
}
