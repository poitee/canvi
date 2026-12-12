package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// An experiment owns fresh content and an owner-only baseline. No grants,
// user collections, review permissions, chat, thread routes or history.
type experiment struct {
	Origin string          `json:"origin"`
	Head   int             `json:"head"`
	Docs   map[string]*Doc `json:"docs"`
	// Applied records the precise source revision that may be restored.
	Applied map[string]docStamp `json:"applied"`
}

type changePreview struct {
	Key      string          `json:"key"`
	Base     json.RawMessage `json:"base,omitempty"`
	Proposed json.RawMessage `json:"proposed,omitempty"`
	Current  json.RawMessage `json:"current,omitempty"`
	Blocked  string          `json:"blocked,omitempty"`
	Action   string          `json:"action,omitempty"`
	Digest   string          `json:"digest,omitempty"`
}

type comparison struct {
	Origin  string          `json:"origin"`
	Title   string          `json:"title"`
	Head    int             `json:"head"`
	Changes []changePreview `json:"changes"`
	More    bool            `json:"more"`
}

func (s *Store) experimentDocs(m *Meta) (map[string]*Doc, error) {
	list := map[string]summaryObject{}
	if err := s.summaryDocs(&ctx{m: m, login: m.Owner, role: 5}, summaryCursor{}, list); err != nil {
		return nil, err
	}
	out := map[string]*Doc{}
	total := 0
	for _, item := range list {
		path := item.ID
		rd, wr := docRule(path, m.Owner)
		if rd != 1 || wr != 3 || path == "users" || strings.HasPrefix(path, "_") {
			continue
		}
		d, err := s.GetDoc(m.ID, path)
		if err != nil {
			return nil, err
		}
		total += len(d.Data)
		if total > maxFile || len(out) >= 4000 {
			return nil, fmt.Errorf("%w: experiment exceeds 4000 documents or 16 MiB of live data", errInvalid)
		}
		out[path] = d
	}
	return out, nil
}

// Stage the complete copy outside the artifact tree. A failed copy never
// exposes a partial board or emits activity for its private contents.
func (s *Store) forkLocked(m *Meta, title string) (*Meta, error) {
	if m.Head == 0 || m.Type == "type" || m.Archived {
		return nil, errNotFound
	}
	docs, err := s.experimentDocs(m)
	if err != nil {
		return nil, err
	}
	v, err := s.Version(m.ID, m.Head)
	if err != nil {
		return nil, err
	}
	stage, err := os.MkdirTemp(s.dir, "fork-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(stage)
	now := time.Now().UTC()
	if strings.TrimSpace(title) == "" {
		title = excerpt(m.Title) + " · Experiment"
	}
	if len(title) > 1024 {
		return nil, fmt.Errorf("%w: shorten the experiment title", errInvalid)
	}
	next := &Meta{ID: newID(), Type: m.Type, Owner: m.Owner, Access: "private", Folder: m.Folder, Title: title, Created: now, Updated: now, Head: 1}
	version := Version{N: 1, Time: now, By: m.Owner, Msg: "Private experiment", Base: v.Base, Caps: v.Caps, Files: v.Files}
	base := experiment{Origin: m.ID, Head: m.Head, Docs: docs, Applied: map[string]docStamp{}}
	for p, v := range map[string]any{"meta.json": next, "v/1.json": version, "experiment.json": base} {
		if err := writeJSON(filepath.Join(stage, p), v); err != nil {
			return nil, err
		}
	}
	for path, d := range docs {
		fresh := Doc{ID: d.ID, Data: d.Data, V: 1, By: m.Owner, Time: now}
		if err := writeJSON(filepath.Join(stage, "d", path+".json"), fresh); err != nil {
			return nil, err
		}
	}
	if err := os.Rename(stage, s.adir(next.ID)); err != nil {
		return nil, err
	}
	s.catalog.saved(next)
	s.emit(Event{A: next.ID, Type: "version", By: m.Owner, Data: map[string]any{"title": title, "head": 1}})
	return next, nil
}

func (s *Store) experimentChange(m, src *Meta, base *experiment, key string, proposed *Doc) (changePreview, error) {
	item := changePreview{Key: key, Action: "apply"}
	path := strings.TrimPrefix(key, "doc/")
	before := base.Docs[path]
	current, err := s.GetDoc(src.ID, path)
	if err != nil && err != errNotFound {
		return item, err
	}
	if before != nil {
		item.Base = before.Data
	}
	item.Current = current.Data
	if proposed != nil {
		item.Proposed = proposed.Data
	}
	actual := stamp(path, current.V, current.Time, current.Data)
	if len(item.Base) > reviewLimit || len(item.Current) > reviewLimit || len(item.Proposed) > reviewLimit {
		return changePreview{Key: key, Blocked: "Too large to review here."}, nil
	}
	if applied, ok := base.Applied[key]; ok {
		item.Action = "restore"
		if applied != actual {
			item.Blocked = "Source changed since acceptance."
		}
	} else if proposed == nil {
		item.Blocked = "Deleted in the experiment. Deletions stay private."
	} else if before == nil && current.V != 0 || before != nil && stamp(path, before.V, before.Time, before.Data) != actual {
		item.Blocked = "The original changed. Start from a fresh copy."
	}
	if item.Blocked == "" {
		data, _ := json.Marshal([]any{"pick/v1", m.ID, src.ID, src.GrantVersion, actual, item, proposed})
		item.Digest = s.mac(string(data))
	}
	return item, nil
}

func (s *Store) fileChange(m, src *Meta, base *experiment, key string, versions [3]*Version) (changePreview, error) {
	p := strings.TrimPrefix(key, "file/")
	read := func(f File) (json.RawMessage, error) {
		if f.Hash == "" {
			return nil, nil
		}
		if f.Size > reviewLimit || !textRe.MatchString(p) {
			return nil, errInvalid
		}
		raw, err := os.ReadFile(s.BlobPath(f.Hash))
		if err != nil {
			return nil, err
		}
		if !utf8.Valid(raw) {
			return nil, errInvalid
		}
		return json.Marshal(string(raw))
	}
	item := changePreview{Key: key, Action: "apply"}
	for i, out := range []*json.RawMessage{&item.Base, &item.Proposed, &item.Current} {
		value, err := read(versions[i].Files[p])
		if err == errInvalid {
			return changePreview{Key: key, Blocked: "Only text files up to 64 KiB can be applied here."}, nil
		}
		if err != nil {
			return item, err
		}
		*out = value
	}
	if applied, ok := base.Applied[key]; ok {
		item.Action = "restore"
		if applied.Hash != versions[2].Files[p].Hash {
			item.Blocked = "Source changed since acceptance."
		}
	} else if item.Proposed == nil || item.Base == nil {
		item.Blocked = "Added or removed files stay private."
	} else if versions[0].Files[p] != versions[2].Files[p] {
		item.Blocked = "This file changed on the original."
	}
	if item.Blocked == "" {
		raw, _ := json.Marshal([]any{"file-pick/v1", m.ID, src.ID, src.GrantVersion, m.Head, src.Head, item})
		item.Digest = s.mac(string(raw))
	}
	return item, nil
}

type experimentRequest struct{ Action, Title, Key, Approve string }

func (s *Store) experimentLocked(c *ctx, in experimentRequest, offset int) (any, error) {
	m, err := s.Meta(c.m.ID)
	if err != nil || m.Archived || m.Owner != c.login {
		return nil, errNotFound
	}
	if in.Action == "create" {
		return s.forkLocked(m, in.Title)
	}
	path := filepath.Join(s.adir(m.ID), "experiment.json")
	var base experiment
	if err := readJSON(path, &base); err != nil {
		return nil, err
	}
	src, err := s.Meta(base.Origin)
	if err != nil || src.Owner != c.login || src.Archived || src.Folder != m.Folder {
		return nil, errNotFound
	}
	docs, err := s.experimentDocs(m)
	if err != nil {
		return nil, err
	}
	var versions [3]*Version
	for i, ref := range []struct {
		id string
		n  int
	}{{src.ID, base.Head}, {m.ID, m.Head}, {src.ID, src.Head}} {
		if versions[i], err = s.Version(ref.id, ref.n); err != nil {
			return nil, err
		}
	}
	changed := map[string]bool{}
	for _, group := range []map[string]*Doc{base.Docs, docs} {
		for p := range group {
			if base.Docs[p] == nil || docs[p] == nil || !bytes.Equal(base.Docs[p].Data, docs[p].Data) {
				changed["doc/"+p] = true
			}
		}
	}
	for _, v := range versions[:2] {
		for p := range v.Files {
			if versions[0].Files[p] != versions[1].Files[p] {
				changed["file/"+p] = true
			}
		}
	}
	for key := range base.Applied {
		changed[key] = true
	}
	out := comparison{Origin: src.ID, Title: src.Title, Head: base.Head, Changes: []changePreview{}}
	for _, key := range slices.Sorted(maps.Keys(changed)) {
		if in.Action != "" && key != in.Key {
			continue
		}
		if offset > 0 {
			offset--
			continue
		}
		if len(out.Changes) == 8 {
			out.More = true
			break
		}
		file := strings.HasPrefix(key, "file/")
		var item changePreview
		if file {
			item, err = s.fileChange(m, src, &base, key, versions)
		} else {
			item, err = s.experimentChange(m, src, &base, key, docs[strings.TrimPrefix(key, "doc/")])
		}
		if err != nil {
			return nil, err
		}
		if in.Action == "" {
			out.Changes = append(out.Changes, item)
			continue
		}
		if item.Blocked != "" || item.Action != in.Action || in.Approve == "" || in.Approve != item.Digest {
			return nil, errConflict
		}
		var applied docStamp
		if file {
			p := strings.TrimPrefix(key, "file/")
			f := versions[1].Files[p]
			if in.Action == "restore" {
				f = versions[0].Files[p]
			}
			v, err := s.commitLocked(src.ID, Commit{Base: src.Head, Keep: true, By: c.login, Put: map[string]File{p: f}, Msg: "Reviewed experiment change"})
			if err != nil {
				return nil, err
			}
			applied = docStamp{Path: p, Revision: v.N, Time: v.Time, Hash: f.Hash}
		} else {
			p := strings.TrimPrefix(key, "doc/")
			replacement := item.Proposed
			if in.Action == "restore" {
				replacement = item.Base
			}
			if boardShape(src, p) && replacement != nil {
				if err := checkStroke(replacement); err != nil {
					return nil, err
				}
			}
			d, err := s.putDocLocked(src.ID, p, replacement, -1, false, c.login, nil)
			if err != nil {
				return nil, err
			}
			applied = stamp(p, d.V, d.Time, d.Data)
		}
		if in.Action == "restore" {
			delete(base.Applied, key)
		} else {
			base.Applied[key] = applied
		}
		if err := writeJSON(path, base); err != nil {
			return nil, errors.New("source updated, inspect the original before retrying")
		}
		return applied, nil
	}
	if in.Action != "" {
		return nil, errConflict
	}
	return out, nil
}

func (sv *Server) experiment(w http.ResponseWriter, r *http.Request, c *ctx) {
	var in experimentRequest
	offset, _ := strconv.Atoi(r.URL.Query().Get("offset"))
	if r.Method == "POST" {
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&in) != nil || !slices.Contains([]string{"create", "apply", "restore"}, in.Action) {
			fail(w, 400, "choose create, apply or restore")
			return
		}
		offset = 0
	}
	sv.st.mu.Lock()
	out, err := sv.st.experimentLocked(c, in, offset)
	sv.st.mu.Unlock()
	if err != nil {
		failErr(w, err)
		return
	}
	ok(w, out)
}
