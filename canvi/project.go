package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// A folder overview is derived from the same visible, active items as the
// gallery, before paging. Pinning an ID never grants access or moves a file.
type projectOverview struct {
	Brief    *projectBrief    `json:"brief,omitempty"`
	Comments []projectComment `json:"comments"`
	Open     int              `json:"open"`
	Offset   int              `json:"offset"`
}

type projectBrief struct {
	ID      string `json:"id"`
	Title   string `json:"title"`
	Type    string `json:"type"`
	Excerpt string `json:"excerpt,omitempty"`
}

type projectComment struct {
	Artifact string    `json:"artifact"`
	Title    string    `json:"title"`
	Thread   string    `json:"thread"`
	Time     time.Time `json:"time"`
	Author   string    `json:"author"`
	Excerpt  string    `json:"excerpt"`
}

// Only read the brief's own prose, never an inherited editor or private documents.
func (s *Store) brief(m *Meta) *projectBrief {
	b := &projectBrief{ID: m.ID, Title: m.Title, Type: m.Type}
	var path string
	switch m.Type {
	case "doc":
		path = "project/doc.html"
	case "":
		path = "index.html"
	default:
		return b
	}
	if v, err := s.Version(m.ID, m.Head); err == nil {
		if f, ok := v.Files[path]; ok {
			text, _ := s.fileExcerpt(path, f)
			// A document often begins with its own title as a heading.
			title := excerpt(m.Title)
			if text != title {
				b.Excerpt = strings.TrimPrefix(text, title+" ")
			}
		}
	}
	return b
}

func (s *Store) projectOverview(items []*Meta, login, pin string, offset int) projectOverview {
	const pageSize = 4
	out := projectOverview{Comments: []projectComment{}}
	read, _ := docRule("_comments", login)
	for _, m := range items {
		if m.ID == pin {
			out.Brief = s.brief(m)
		}
		if role(m, login) < read {
			continue
		}
		for d, err := range s.docs(m.ID, "_comments") {
			var t struct {
				Resolved bool
				Msgs     []struct{ By, Text string }
			}
			if err != nil || json.Unmarshal(d.Data, &t) != nil || t.Resolved || len(t.Msgs) == 0 {
				continue
			}
			last := t.Msgs[len(t.Msgs)-1]
			author, _, _ := strings.Cut(last.By, "@")
			out.Comments = append(out.Comments, projectComment{
				Artifact: m.ID, Title: excerpt(m.Title), Thread: d.ID, Time: d.Time,
				Author: excerpt(author), Excerpt: excerpt(last.Text),
			})
		}
	}
	slices.SortStableFunc(out.Comments, func(a, b projectComment) int { return b.Time.Compare(a.Time) })
	out.Open = len(out.Comments)
	out.Offset = min(max(0, offset), max(0, out.Open-1)) / pageSize * pageSize
	out.Comments = out.Comments[out.Offset:min(out.Offset+pageSize, out.Open)]
	return out
}

// Pins belong to the signed-in person, never to the artifact or its owner.
// The folder and login are opaque values, not filesystem path components.
type pinChange struct {
	Folder   string `json:"folder"`
	ID       string `json:"id"`
	Previous string `json:"previous"`
}

func (sv *Server) pin(w http.ResponseWriter, r *http.Request, c *ctx) {
	var in pinChange
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&in) != nil || in.Folder == "" {
		fail(w, 400, "expected a folder and brief")
		return
	}
	id, err := sv.st.personalPin(c.login, in.Folder, &in)
	if err != nil {
		failErr(w, err)
		return
	}
	ok(w, map[string]string{"id": id})
}

// Compare the pin the browser saw with the current choice under the same
// lock as moves and grants. No pin changes go into the shared activity feed.
func (s *Store) personalPin(login, folder string, change *pinChange) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	key, _ := json.Marshal([2]string{login, folder})
	path := filepath.Join(s.dir, "pins", fmt.Sprintf("%x.json", sha256.Sum256(key)))
	eligible := func(id string) error {
		m, err := s.Meta(id)
		if err != nil {
			return err
		}
		if m.Folder != folder || m.Archived || m.Type == "type" || role(m, login) == 0 {
			return errNotFound
		}
		return nil
	}
	var id string
	if err := readJSON(path, &id); err != nil && err != errNotFound {
		return "", err
	}
	if id != "" {
		if err := eligible(id); err == errNotFound {
			if err := os.Remove(path); err != nil {
				return "", err
			}
			id = ""
		} else if err != nil {
			return "", err
		}
	}
	if change == nil || change.ID == id {
		return id, nil
	}
	if change.Previous != id {
		return "", errConflict
	}
	if change.ID == "" {
		return "", os.Remove(path)
	}
	if err := eligible(change.ID); err != nil {
		return "", err
	}
	return change.ID, writeJSON(path, change.ID)
}
