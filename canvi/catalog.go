package main

import (
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// The store has a single writer process. Keep one read-only snapshot of
// metadata, never a user's filtered results. The disk remains authoritative
// for individual lookups, all writes and the first list after a restart.
// All access to this index is under Store.mu.
type metadataCatalog struct {
	byID     map[string]*Meta
	sorted   []*Meta
	weight   int
	oversize bool
}

// Limit retained data, including allowances for maps, pointers and string
// headers. This is an estimate of index size, not a process memory limit.
// Larger stores use the original file scan with no loss of results.
const catalogBudget = 8 << 20

func catalogWeight(m *Meta) int {
	n := 384 + len(m.ID) + len(m.Owner) + len(m.Access) + len(m.Title) + len(m.Folder) + len(m.Type)
	for login, right := range m.Grants {
		n += 64 + len(login) + len(right)
	}
	for _, sub := range m.Subs {
		n += 64 + len(sub.Host) + len(sub.By) + len(sub.Thread)
	}
	return n
}

// A caller can keep using or modifying the values passed to Create and
// returned by Update. Do not retain any of their mutable storage.
func (c *metadataCatalog) saved(m *Meta) {
	if c.byID == nil {
		c.oversize = false
		return
	}
	if old := c.byID[m.ID]; old != nil {
		c.weight -= catalogWeight(old)
	}
	c.weight += catalogWeight(m)
	if c.weight > catalogBudget {
		*c = metadataCatalog{oversize: true}
		return
	}
	copy := *m
	copy.Grants = maps.Clone(m.Grants)
	copy.Subs = slices.Clone(m.Subs)
	c.byID[m.ID] = &copy
	c.sorted = nil
}

func (c *metadataCatalog) removed(id string) {
	if old := c.byID[id]; old != nil {
		c.weight -= catalogWeight(old)
		delete(c.byID, id)
		c.sorted = nil
	}
	c.oversize = false
}

func orderCatalog(out []*Meta) {
	slices.SortFunc(out, func(a, b *Meta) int {
		if n := b.Updated.Compare(a.Updated); n != 0 {
			return n
		}
		return strings.Compare(a.ID, b.ID)
	})
}

func (s *Store) scanCatalog() ([]*Meta, bool) {
	entries, err := os.ReadDir(filepath.Join(s.dir, "a"))
	complete := err == nil
	out := make([]*Meta, 0, len(entries))
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		m, err := s.Meta(entry.Name())
		if err != nil || m.ID != entry.Name() {
			complete = false
			continue
		}
		out = append(out, m)
	}
	orderCatalog(out)
	return out, complete
}

// List returns an immutable snapshot, newest first. Each caller still
// evaluates role for its own login. Never mutate the slice or its members.
func (s *Store) List() []*Meta {
	s.mu.RLock()
	sorted, large := s.catalog.sorted, s.catalog.oversize
	s.mu.RUnlock()
	if sorted != nil {
		return sorted
	}
	if large {
		out, _ := s.scanCatalog()
		return out
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	c := &s.catalog
	if c.byID == nil {
		out, complete := s.scanCatalog()
		if !complete {
			return out
		}
		size := 0
		for _, m := range out {
			size += catalogWeight(m)
			if size > catalogBudget {
				c.oversize = true
				return out
			}
		}
		c.byID = make(map[string]*Meta, len(out))
		for _, m := range out {
			c.byID[m.ID] = m
		}
		c.sorted, c.weight = out, size
	} else if c.sorted == nil {
		// Readers may still be traversing the prior slice. Sort a new one.
		c.sorted = make([]*Meta, 0, len(c.byID))
		for _, m := range c.byID {
			c.sorted = append(c.sorted, m)
		}
		orderCatalog(c.sorted)
	}
	return c.sorted
}
