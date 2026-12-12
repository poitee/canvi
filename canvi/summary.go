package main

import (
	"crypto/hmac"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
)

// A summary describes the artifact's own files and readable documents. The
// inherited editor and private machine conversations are separate surfaces.
type summaryObject struct {
	Shape      string    `json:"shape,omitempty"`
	Bounds     []float64 `json:"bounds,omitempty"`
	From       string    `json:"from,omitempty"`
	To         string    `json:"to,omitempty"`
	PointCount int       `json:"pointCount,omitempty"`
	Kind       string    `json:"kind"`
	ID         string    `json:"id"`
	Revision   int       `json:"revision"`
	Action     string    `json:"action"`
	Excerpt    string    `json:"excerpt,omitempty"`
}

type artifactSummary struct {
	ID       string          `json:"id"`
	Title    string          `json:"title"`
	Type     string          `json:"type,omitempty"`
	Revision int             `json:"revision"`
	Actions  []string        `json:"actions"`
	Objects  []summaryObject `json:"objects"`
	More     bool            `json:"more"`
	Cursor   string          `json:"cursor"`
}

// A page continues a fixed interval. Advance the checkpoint only after its
// last page, so writes behind the pagination key surface on the next poll.
type checkpoint struct {
	Seq  int `json:"s"`
	Head int `json:"v"`
}

type summaryCursor struct {
	From    checkpoint `json:"f"`
	To      checkpoint `json:"t"`
	After   string     `json:"a,omitempty"`
	Expires int64      `json:"e"`
}

func (s *Store) cursorMAC(c *ctx, payload string) string {
	scope := strconv.Itoa(c.role)
	if c.role == rank["view"] && reviewRole(c.m.Grants[c.login]) {
		scope = c.m.Grants[c.login]
	}
	return s.mac(fmt.Sprintf("summary/v1\x00%s\x00%s\x00%d\x00%s\x00%s", c.login, c.m.ID, c.m.Created.UnixNano(), scope, payload))
}

func (s *Store) signCursor(c *ctx, cur summaryCursor) string {
	b, _ := json.Marshal(cur)
	payload := base64.RawURLEncoding.EncodeToString(b)
	return payload + "." + s.cursorMAC(c, payload)
}

func (s *Store) readCursor(c *ctx, token string) (summaryCursor, bool) {
	var cur summaryCursor
	payload, mac, ok := strings.Cut(token, ".")
	if !ok || len(token) > 2048 || !hmac.Equal([]byte(mac), []byte(s.cursorMAC(c, payload))) {
		return cur, false
	}
	b, err := base64.RawURLEncoding.DecodeString(payload)
	if err != nil || json.Unmarshal(b, &cur) != nil {
		return cur, false
	}
	return cur, time.Now().Unix() < cur.Expires &&
		cur.From.Seq <= cur.To.Seq && cur.To.Seq <= len(s.evs) && cur.To.Head <= c.m.Head
}

func (sv *Server) summary(w http.ResponseWriter, r *http.Request, c *ctx) {
	q, limit := r.URL.Query(), 50
	if q.Has("limit") {
		limit, _ = strconv.Atoi(q.Get("limit"))
		if limit < 1 || limit > 100 {
			fail(w, 400, "limit must be between 1 and 100")
			return
		}
	}
	out, err := sv.st.summarize(c, q["since"], limit)
	if errors.Is(err, errCursor) {
		fail(w, 410, errCursor.Error())
	} else if err != nil {
		failErr(w, err)
	} else {
		ok(w, out)
	}
}

var errCursor = errors.New("invalid or expired cursor, run canvi summary again")

func (s *Store) summarize(c *ctx, since []string, limit int) (*artifactSummary, error) {
	// All persistent events, versions and document writes take this lock.
	// Recheck the grant here too, before opening any object.
	s.mu.RLock()
	defer s.mu.RUnlock()
	m, err := s.Meta(c.m.ID)
	if err != nil || role(m, c.login) == 0 {
		return nil, errNotFound
	}
	c.m, c.role = m, role(m, c.login)
	var cur summaryCursor
	if len(since) > 0 {
		var valid bool
		if cur, valid = s.readCursor(c, since[0]); !valid || len(since) != 1 {
			return nil, errCursor
		}
	}
	if cur.After == "" {
		cur.From, cur.To = cur.To, checkpoint{len(s.evs), m.Head}
		cur.Expires = time.Now().Add(24 * time.Hour).Unix()
	}

	out := &artifactSummary{
		ID: m.ID, Title: excerpt(m.Title), Type: m.Type, Revision: cur.To.Head,
		Actions: []string{"read", "comment", "interact", "publish", "share"}[:c.role],
		Objects: []summaryObject{},
	}
	if c.role == 1 && m.Grants[c.login] == "writer" {
		out.Actions = []string{"read", "propose"}
	}
	// Keys include the namespace: a file and a document can have the same path.
	items := map[string]summaryObject{}
	files := map[string]File{}
	if cur.To.Head != cur.From.Head {
		v, err := s.Version(m.ID, cur.To.Head)
		if err != nil {
			return nil, err
		}
		files = v.Files
		var before map[string]File
		if cur.From.Head != 0 {
			prev, err := s.Version(m.ID, cur.From.Head)
			if err != nil {
				return nil, err
			}
			before = prev.Files
		}
		for p, f := range files {
			if f != before[p] {
				items["f/"+p] = summaryObject{Kind: "file", ID: p, Revision: v.N, Action: "upsert"}
			}
		}
		for p := range before {
			if _, ok := files[p]; !ok {
				items["f/"+p] = summaryObject{Kind: "file", ID: p, Revision: v.N, Action: "delete"}
			}
		}
	}
	if err := s.summaryDocs(c, cur, items); err != nil {
		return nil, err
	}
	for _, key := range slices.Sorted(maps.Keys(items)) {
		if key <= cur.After {
			continue
		}
		if len(out.Objects) == limit {
			out.More = true
			break
		}
		obj := items[key]
		if obj.Kind == "doc" {
			// Never replay historical values. A later edit can be seen early
			// and again in the next interval, but cannot be skipped.
			d, err := s.GetDoc(m.ID, obj.ID)
			if err == nil {
				obj.Action, obj.Revision = "upsert", d.V
				if boardShape(m, obj.ID) {
					obj.describeShape(d.Data)
				}
				if obj.Shape == "" {
					obj.Excerpt = docExcerpt(obj.ID, d.Data)
				}
			} else if err != errNotFound {
				return nil, err
			} else if obj.Action != "delete" {
				continue
			}
		} else if obj.Action != "delete" && textRe.MatchString(obj.ID) {
			obj.Excerpt, err = s.fileExcerpt(obj.ID, files[obj.ID])
			if err != nil {
				return nil, err
			}
		}
		out.Objects = append(out.Objects, obj)
		cur.After = key
	}
	if !out.More {
		cur.After = ""
	}
	out.Cursor = s.signCursor(c, cur)
	return out, nil
}

// A baseline lists live paths. Incremental reads coalesce just the paths
// touched in the interval, including tombstones.
func (s *Store) summaryDocs(c *ctx, cur summaryCursor, items map[string]summaryObject) error {
	visible := func(p string) bool {
		rd, _ := docRule(p, c.login)
		return rd <= c.role && p != "_chats" && !strings.HasPrefix(p, "_chats/")
	}
	add := func(p string, deleted bool, v int) {
		if "d/"+p <= cur.After || !visible(p) {
			return
		}
		obj := summaryObject{Kind: "doc", ID: p}
		if deleted {
			obj.Action, obj.Revision = "delete", v
		}
		items["d/"+p] = obj
	}
	if cur.From.Seq > 0 {
		for _, event := range s.evs[cur.From.Seq:cur.To.Seq] {
			if event.A != c.m.ID || event.Type != "doc" {
				continue
			}
			d := event.Data.(docEvent)
			add(d.Path, d.Deleted, d.V)
		}
		return nil
	}
	root := filepath.Join(s.adir(c.m.ID), "d")
	return filepath.WalkDir(root, func(path string, entry os.DirEntry, err error) error {
		if path == root && errors.Is(err, os.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		rel = filepath.ToSlash(rel)
		if entry.IsDir() {
			if rel != "users" && !visible(rel) {
				return filepath.SkipDir
			}
			return nil
		}
		p, ok := strings.CutSuffix(rel, ".json")
		if _, valid := safePath(p); ok && valid {
			add(p, false, 0)
		}
		return nil
	})
}

// Bound the work even for long, whitespace-heavy values.
func excerpt(s string) string {
	var buf [160]rune
	n, space := 0, false
	for _, r := range s {
		if unicode.IsSpace(r) {
			space = n != 0
			continue
		}
		if n == len(buf) || space && n == len(buf)-1 {
			buf[len(buf)-1] = '…'
			return string(buf[:])
		}
		if space {
			buf[n] = ' '
			n++
			space = false
		}
		buf[n] = r
		n++
	}
	return string(buf[:n])
}

func docExcerpt(p string, data json.RawMessage) string {
	if strings.HasPrefix(p, "_comments/") {
		var t struct{ Msgs []struct{ Text string } }
		if json.Unmarshal(data, &t) == nil && len(t.Msgs) != 0 {
			return excerpt(t.Msgs[len(t.Msgs)-1].Text)
		}
		return ""
	}
	var d struct{ Text *string }
	if json.Unmarshal(data, &d) == nil && d.Text != nil {
		return excerpt(*d.Text)
	}
	return excerpt(string(data))
}

func (s *Store) fileExcerpt(p string, f File) (string, error) {
	src, err := os.Open(s.BlobPath(f.Hash))
	if err != nil {
		return "", err
	}
	defer src.Close()
	raw, err := io.ReadAll(io.LimitReader(src, 8192))
	if err != nil {
		return "", err
	}
	text := strings.ToValidUTF8(string(raw), "")
	if strings.HasPrefix(strings.ToLower(filepath.Ext(p)), ".htm") {
		text = prose(text)
	}
	return excerpt(text), nil
}
