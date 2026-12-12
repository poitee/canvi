package main

// The store holds every primitive on disk, as plain files:
//
//	blobs/<sha256>          immutable bytes
//	a/<id>/meta.json        the artifact: title, access, and Head, its one mutable pointer
//	a/<id>/v/<n>.json       immutable version: path -> blob, optional base layer
//	a/<id>/d/<path>.json    versioned JSON documents
//	events.jsonl            append-only log
//
// One process owns the directory; one lock orders all writes.

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"iter"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	maxFile  = 16 << 20 // one file
	maxFiles = 512      // one version
	maxDoc   = 1 << 20
	maxText  = 256 << 10 // what a search reads of one artifact
)

var (
	errNotFound = errors.New("not found")
	errConflict = errors.New("conflict")
	errInvalid  = errors.New("invalid")
	segRe       = regexp.MustCompile(`^[A-Za-z0-9_~:@+-][A-Za-z0-9_.~:@+ -]{0,199}$`)
	nameRe      = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$`) // a host or thread name: never an option, never two words
)

type File struct {
	Hash string `json:"hash"`
	Size int64  `json:"size"`
}

type Version struct {
	N     int               `json:"n"`
	Time  time.Time         `json:"time"`
	By    string            `json:"by"`
	Actor map[string]string `json:"actor,omitempty"`
	Msg   string            `json:"msg,omitempty"`
	Base  string            `json:"base,omitempty"` // "id@n": files missing here resolve there
	Caps  []string          `json:"caps,omitempty"`
	Files map[string]File   `json:"files"`
}

// Sub routes "send to agent" back to the agent session that published. By is
// who published: a machine only delivers to threads its own person named.
type Sub struct {
	Host   string `json:"host"`
	Thread string `json:"thread"`
	By     string `json:"by"`
}

type Meta struct {
	GrantVersion int               `json:"grantVersion,omitempty"`
	ID           string            `json:"id"`
	Title        string            `json:"title"`
	Owner        string            `json:"owner"`
	Access       string            `json:"access"` // "private" or "tailnet"
	Grants       map[string]string `json:"grants,omitempty"`
	Type         string            `json:"type,omitempty"`
	Folder       string            `json:"folder,omitempty"`   // where its owner keeps it; a folder is this name and nothing more
	Archived     bool              `json:"archived,omitempty"` // out of the list, and still found by a search
	Head         int               `json:"head"`
	Subs         []Sub             `json:"subs,omitempty"`
	Created      time.Time         `json:"created"`
	Updated      time.Time         `json:"updated"`
}

type Doc struct {
	ThreadStart *time.Time      `json:"threadStart,omitempty"`
	ID          string          `json:"id"`
	V           int             `json:"v"`
	Data        json.RawMessage `json:"data"`
	By          string          `json:"by"`
	Time        time.Time       `json:"time"`
}

type Event struct {
	Seq  int       `json:"seq"`
	Time time.Time `json:"time"`
	A    string    `json:"a"`
	Type string    `json:"type"` // version, doc, meta, delete
	By   string    `json:"by"`
	Data any       `json:"data,omitempty"`
	Was  *Meta     `json:"was,omitempty"` // on a delete: the artifact as it was, to decide who may hear of it; never sent
}

type Store struct {
	catalog     metadataCatalog
	waiters     map[chan struct{}]reviewInterest
	dir         string
	mu          sync.RWMutex
	key         []byte
	evs         []Event
	log         *os.File
	subs        map[chan Event]string // each reader, and "artifact/login" if it is a person viewing one
	searchCache searchCache
	subMu       sync.Mutex
}

// Opening an existing store must never reset its signing key or event
// cursor. Check both before creating anything inside the data directory.
func Open(dir string) (*Store, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	kp, lp := filepath.Join(dir, "key"), filepath.Join(dir, "events.jsonl")
	key, ke := os.Lstat(kp)
	log, le := os.Lstat(lp)
	fresh := os.IsNotExist(ke) && os.IsNotExist(le)
	if !fresh {
		if ke != nil || !key.Mode().IsRegular() || key.Size() != 32 {
			return nil, errors.New("missing or invalid signing key, check the data directory and restore a verified copy")
		}
		if le != nil || !log.Mode().IsRegular() {
			return nil, errors.New("missing or invalid events.jsonl, check the data directory and restore a verified copy")
		}
	}
	for _, name := range []string{"a", "blobs"} {
		p := filepath.Join(dir, name)
		info, err := os.Lstat(p)
		if fresh && os.IsNotExist(err) {
			continue
		}
		if err != nil || !info.IsDir() {
			return nil, fmt.Errorf("missing or invalid store directory %q", name)
		}
		if fresh || name == "a" && log.Size() == 0 {
			entries, err := os.ReadDir(p)
			if err != nil {
				return nil, err
			}
			if len(entries) > 0 {
				return nil, errors.New("existing data without a complete event log, restore a verified copy")
			}
		}
	}
	s := &Store{dir: dir, subs: map[chan Event]string{}}
	flags := os.O_APPEND | os.O_RDWR
	if fresh {
		for _, name := range []string{"pins", "workflows", "context", "review-audit.jsonl"} {
			if _, err := os.Lstat(filepath.Join(dir, name)); !os.IsNotExist(err) {
				return nil, errors.New("existing workspace without a signing key or event log, restore a verified copy")
			}
		}
		for _, name := range []string{"a", "blobs"} {
			if err := os.MkdirAll(filepath.Join(dir, name), 0700); err != nil {
				return nil, err
			}
		}
		s.key = make([]byte, 32)
		rand.Read(s.key)
		f, err := os.OpenFile(kp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if err != nil {
			return nil, err
		}
		_, err = f.Write(s.key)
		if err == nil {
			err = f.Sync()
		}
		if err = errors.Join(err, f.Close()); err != nil {
			return nil, err
		}
		flags |= os.O_CREATE | os.O_EXCL
	} else {
		var err error
		s.key, err = os.ReadFile(kp)
		if err != nil || len(s.key) != 32 {
			return nil, errors.New("could not read the original signing key")
		}
	}
	var err error
	s.log, err = os.OpenFile(lp, flags, 0600)
	if err != nil {
		return nil, err
	}
	if err = s.readHistory(s.log); err != nil {
		s.log.Close()
		return nil, err
	}
	return s, nil
}

// ---- helpers

func readJSON(p string, v any) error {
	b, err := os.ReadFile(p)
	if errors.Is(err, os.ErrNotExist) {
		return errNotFound
	} else if err != nil {
		return err
	}
	return json.Unmarshal(b, v)
}

func writeJSON(p string, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		return err
	}
	tmp := p + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, p)
}

// safePath accepts a relative, already-clean path whose every segment is a
// plain name. It is the only gate between request input and the filesystem.
func safePath(p string) (string, bool) {
	p = strings.TrimPrefix(p, "./")
	if p == "" || len(p) > 512 || path.Clean(p) != p {
		return "", false
	}
	for _, seg := range strings.Split(p, "/") {
		if !segRe.MatchString(seg) {
			return "", false
		}
	}
	return p, true
}

func newID() string {
	const abc = "abcdefghjkmnpqrstuvwxyz23456789"
	b := make([]byte, 12)
	rand.Read(b)
	for i := range b {
		b[i] = abc[int(b[i])%len(abc)]
	}
	return string(b)
}

func (s *Store) adir(id string) string { return filepath.Join(s.dir, "a", id) }

// ---- blobs

func (s *Store) PutBlob(r io.Reader) (File, error) {
	tmp, err := os.CreateTemp(filepath.Join(s.dir, "blobs"), "tmp-")
	if err != nil {
		return File{}, err
	}
	defer os.Remove(tmp.Name())
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(tmp, h), io.LimitReader(r, maxFile+1))
	tmp.Close()
	if err != nil {
		return File{}, err
	}
	if n > maxFile {
		return File{}, fmt.Errorf("%w: file over %d MB", errInvalid, maxFile>>20)
	}
	f := File{Hash: hex.EncodeToString(h.Sum(nil)), Size: n}
	return f, os.Rename(tmp.Name(), s.BlobPath(f.Hash))
}

func (s *Store) BlobPath(hash string) string { return filepath.Join(s.dir, "blobs", hash) }

// ---- artifacts, versions, refs

func (s *Store) Meta(id string) (*Meta, error) {
	if !segRe.MatchString(id) {
		return nil, errNotFound
	}
	var m Meta
	return &m, readJSON(filepath.Join(s.adir(id), "meta.json"), &m)
}

func (s *Store) Create(m *Meta) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if m.ID == "" {
		m.ID = newID()
	}
	if _, err := s.Meta(m.ID); err == nil {
		return errConflict
	}
	m.Created, m.Updated = time.Now().UTC(), time.Now().UTC()
	return s.saveMeta(m, "meta", m.Owner)
}

func (s *Store) saveMeta(m *Meta, ev, by string) error {
	if err := writeJSON(filepath.Join(s.adir(m.ID), "meta.json"), m); err != nil {
		return err
	}
	s.catalog.saved(m)
	s.emit(Event{A: m.ID, Type: ev, By: by, Data: map[string]any{"head": m.Head, "title": m.Title}})
	return nil
}

// Update changes the mutable fields of an artifact under the lock.
func (s *Store) Update(id, by string, fn func(*Meta)) (*Meta, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, err := s.Meta(id)
	if err != nil {
		return nil, err
	}
	if role(m, by) < rank["edit"] {
		return nil, errNotFound
	}
	fn(m)
	return m, s.saveMeta(m, "meta", by)
}

func (s *Store) Delete(id, by string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, err := s.Meta(id)
	if err != nil {
		return err
	}
	if err := os.RemoveAll(s.adir(id)); err != nil {
		s.catalog = metadataCatalog{} // a partial removal needs a fresh scan
		return err
	}
	s.catalog.removed(id)
	s.emit(Event{A: id, Type: "delete", By: by, Was: m})
	return nil
}

func (s *Store) Version(id string, n int) (*Version, error) {
	var v Version
	return &v, readJSON(filepath.Join(s.adir(id), "v", strconv.Itoa(n)+".json"), &v)
}

// Files returns a version's files with its base layers folded in, own files
// winning, plus the capabilities declared anywhere in the chain.
func (s *Store) Files(id string, n int) (map[string]File, []string, error) {
	return s.files(id, n, 0)
}

func (s *Store) files(id string, n, depth int) (map[string]File, []string, error) {
	v, err := s.Version(id, n)
	if err != nil {
		return nil, nil, err
	}
	out, caps := map[string]File{}, v.Caps
	if bid, bn, ok := splitRef(v.Base); ok && depth < 4 {
		if m, err := s.Meta(bid); err == nil && bn == 0 {
			bn = m.Head // "id@0" follows the base as it moves, as a type's editor should
		}
		base, bcaps, err := s.files(bid, bn, depth+1)
		if err != nil {
			return nil, nil, err
		}
		out, caps = base, append(bcaps, caps...)
	}
	for p, f := range v.Files {
		out[p] = f
	}
	return out, caps, nil
}

func splitRef(ref string) (string, int, bool) {
	id, ns, ok := strings.Cut(ref, "@")
	n, err := strconv.Atoi(ns)
	return id, n, ok && err == nil && segRe.MatchString(id)
}

type Commit struct {
	Title, Folder *string // optional changes published with this version
	Base          int     // the head the writer last saw; -1 skips the check
	Keep          bool
	Put           map[string]File
	Rm            []string
	Layer         string
	Caps          []string
	Msg           string
	By            string
	Actor         map[string]string
}

// Commit writes a new version and moves the head to it, only if the head is
// still where the writer last saw it. On conflict it returns the live head.
func (s *Store) Commit(id string, c Commit) (*Version, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.commitLocked(id, c)
}

func (s *Store) commitLocked(id string, c Commit) (*Version, error) {
	m, err := s.Meta(id)
	if err != nil {
		return nil, err
	}
	if role(m, c.By) < rank["edit"] {
		return nil, errNotFound
	}
	if c.Folder != nil {
		if m.Owner != c.By {
			return nil, errNotFound
		}
		f, valid := folderName(*c.Folder)
		if !valid {
			return nil, fmt.Errorf("%w: a folder is a name of one line, 100 bytes at most", errInvalid)
		}
		m.Folder = f
	}
	if c.Title != nil {
		m.Title = *c.Title
	}
	v := &Version{N: m.Head + 1, Time: time.Now().UTC(), By: c.By, Actor: c.Actor, Msg: c.Msg,
		Base: c.Layer, Caps: c.Caps, Files: map[string]File{}}
	if m.Head > 0 {
		prev, err := s.Version(id, m.Head)
		if err != nil {
			return nil, err
		}
		if c.Base >= 0 && c.Base != m.Head {
			return prev, errConflict
		}
		if c.Keep {
			v.Files = prev.Files
		}
		if v.Base == "" {
			v.Base = prev.Base
		}
		if v.Caps == nil {
			v.Caps = prev.Caps
		}
	}
	for p, f := range c.Put {
		v.Files[p] = f
	}
	for _, p := range c.Rm {
		delete(v.Files, p)
	}
	if len(v.Files) > maxFiles {
		return nil, fmt.Errorf("%w: more than %d files", errInvalid, maxFiles)
	}
	if err := writeJSON(filepath.Join(s.adir(id), "v", strconv.Itoa(v.N)+".json"), v); err != nil {
		return nil, err
	}
	m.Head, m.Updated = v.N, v.Time
	if h, t := c.Actor["host"], c.Actor["thread"]; h != "" && t != "" {
		subs := []Sub{} // the latest publisher goes last: that is who comments are sent to
		for _, x := range m.Subs {
			if x != (Sub{h, t, c.By}) {
				subs = append(subs, x)
			}
		}
		m.Subs = append(subs, Sub{h, t, c.By})
	}
	return v, s.saveMeta(m, "version", c.By)
}

// ---- docs

func (s *Store) docPath(id, p string) string { return filepath.Join(s.adir(id), "d", p+".json") }

func (s *Store) GetDoc(id, p string) (*Doc, error) {
	var d Doc
	return &d, readJSON(s.docPath(id, p), &d)
}

func (s *Store) ListDocs(id, coll string) []*Doc {
	out := []*Doc{}
	for d, err := range s.docs(id, coll) {
		if err == nil {
			out = append(out, d)
		}
	}
	return out
}

// Let bounded readers stop without opening the rest of a collection.
func (s *Store) docs(id, coll string) iter.Seq2[*Doc, error] {
	return func(yield func(*Doc, error) bool) {
		ents, err := os.ReadDir(filepath.Join(s.adir(id), "d", coll))
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			yield(nil, err)
			return
		}
		for _, e := range ents {
			if name, ok := strings.CutSuffix(e.Name(), ".json"); ok && !e.IsDir() {
				if !yield(s.GetDoc(id, coll+"/"+name)) {
					return
				}
			}
		}
	}
}

// PutDoc writes a document. ifv >= 0 must equal the stored version (0 means
// "must not exist"); ifv < 0 writes unconditionally. merge keeps existing
// top-level fields; data == nil deletes. check may veto the change.
func (s *Store) PutDoc(id, p string, data json.RawMessage, ifv int, merge bool, by string,
	check func(old, new json.RawMessage) error) (*Doc, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.putDocLocked(id, p, data, ifv, merge, by, check)
}

func (s *Store) putDocLocked(id, p string, data json.RawMessage, ifv int, merge bool, by string,
	check func(old, new json.RawMessage) error) (*Doc, error) {
	old, err := s.GetDoc(id, p)
	if err != nil && err != errNotFound {
		return nil, err
	}
	if ifv >= 0 && ifv != old.V {
		return old, errConflict
	}
	if data != nil && merge && old.V > 0 {
		a, b := map[string]json.RawMessage{}, map[string]json.RawMessage{}
		if json.Unmarshal(old.Data, &a) != nil || json.Unmarshal(data, &b) != nil {
			return nil, fmt.Errorf("%w: update needs JSON objects", errInvalid)
		}
		for k, v := range b {
			a[k] = v
		}
		data, _ = json.Marshal(a)
	}
	if check != nil {
		if err := check(old.Data, data); err != nil {
			return nil, err
		}
	}
	d := &Doc{ID: path.Base(p), V: old.V + 1, Data: data, By: by, Time: time.Now().UTC()}
	if old.V > 0 && strings.HasPrefix(p, "_comments/") {
		created := old.threadStart()
		d.ThreadStart = &created
	}
	if data == nil {
		if old.V == 0 {
			return nil, errNotFound
		}
		err = os.Remove(s.docPath(id, p))
	} else {
		err = writeJSON(s.docPath(id, p), d)
	}
	if err != nil {
		return nil, err
	}
	s.emit(Event{A: id, Type: "doc", By: by, Data: docEvent{Path: p, V: d.V, Deleted: data == nil, Data: data}})
	return d, err
}

// ---- search

var textRe = regexp.MustCompile(`(?i)\.(html?|md|txt|json|csv)$`)

// prose is an HTML file without its markup: no tags, and no style sheets.
func prose(s string) string {
	var b strings.Builder
	for {
		i := strings.IndexByte(s, '<')
		if i < 0 {
			break
		}
		b.WriteString(s[:i] + " ")
		end := ">"
		if s = s[i:]; len(s) > 6 && strings.EqualFold(s[:6], "<style") {
			end = "</style>"
		}
		j := strings.Index(s, end)
		if j < 0 {
			break
		}
		s = s[j+len(end):]
	}
	return html.UnescapeString(b.String() + s)
}

// ---- events

func (s *Store) emit(e Event) {
	s.subMu.Lock()
	defer s.subMu.Unlock()
	e.Seq, e.Time = len(s.evs)+1, time.Now().UTC()
	history := e
	if d, ok := e.Data.(docEvent); ok {
		d.Data = nil
		history.Data = d
	}
	s.evs = append(s.evs, history)
	s.searchCache.forget(e.A)
	if b, err := json.Marshal(e); err == nil {
		s.log.Write(append(b, '\n'))
	}
	if e.Type == "doc" && len(s.waiters) > 0 {
		data := e.Data.(docEvent)
		for ch, key := range s.waiters {
			if e.A == key.board && (data.Path == key.target || data.Path == key.evidence) {
				select {
				case ch <- struct{}{}:
				default:
				}
			}
		}
	}
	if e.Type == "meta" || e.Type == "delete" || e.Type == "version" {
		s.signalReviewsLocked(e.A, "")
	}
	s.cast(e)
}

func (s *Store) cast(e Event) {
	for ch := range s.subs {
		select {
		case ch <- e:
		default: // a reader this far behind reconnects from its cursor
			delete(s.subs, ch)
			close(ch)
		}
	}
}

// castHere tells an artifact's readers who is viewing it now. Presence is
// never logged: it is a fact about open connections, not about the artifact.
func (s *Store) castHere(here string) {
	id, _, viewing := strings.Cut(here, "/")
	if !viewing {
		return
	}
	who := []string{}
	for _, h := range s.subs {
		if a, login, _ := strings.Cut(h, "/"); a == id && !slices.Contains(who, login) {
			who = append(who, login)
		}
	}
	slices.Sort(who)
	s.cast(Event{A: id, Type: "here", Time: time.Now().UTC(), Data: who})
}

// Subscribe returns the events after seq and a channel of the ones to come.
// here ("artifact/login") marks the reader as a person viewing that artifact.
func (s *Store) Subscribe(seq int, here string) ([]Event, chan Event) {
	s.subMu.Lock()
	defer s.subMu.Unlock()
	ch := make(chan Event, 256)
	s.subs[ch] = here
	if seq < 0 || seq > len(s.evs) {
		seq = len(s.evs)
	}
	s.castHere(here)
	// Entries are immutable. Readers may only traverse their own snapshot.
	return s.evs[seq:len(s.evs):len(s.evs)], ch
}

func (s *Store) Unsubscribe(ch chan Event) {
	s.subMu.Lock()
	defer s.subMu.Unlock()
	here := s.subs[ch]
	delete(s.subs, ch)
	s.castHere(here)
}

// ---- view tokens: an unguessable, expiring name for one version's files

func (s *Store) mac(msg string) string {
	h := hmac.New(sha256.New, s.key)
	h.Write([]byte(msg))
	return base64.RawURLEncoding.EncodeToString(h.Sum(nil)[:16])
}

func (s *Store) Sign(id string, n int, ttl time.Duration) string {
	msg := fmt.Sprintf("%s.%d.%d", id, n, time.Now().Add(ttl).Unix())
	return msg + "." + s.mac(msg)
}

func (s *Store) Verify(tok string) (string, int, bool) {
	i := strings.LastIndex(tok, ".")
	if i < 0 || !hmac.Equal([]byte(s.mac(tok[:i])), []byte(tok[i+1:])) {
		return "", 0, false
	}
	p := strings.Split(tok[:i], ".")
	if len(p) != 3 {
		return "", 0, false
	}
	n, _ := strconv.Atoi(p[1])
	exp, _ := strconv.ParseInt(p[2], 10, 64)
	return p[0], n, time.Now().Unix() < exp
}
