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
)

const maxContext = 64 << 10

// Preferences belong to a login and a folder, never to an artifact's
// collaborators. Folder names are labels, not filesystem paths or grants.
func (s *Store) personalPath(kind, login, folder string) string {
	key, _ := json.Marshal([2]string{login, folder})
	return filepath.Join(s.dir, kind, fmt.Sprintf("%x.json", sha256.Sum256(key)))
}

type contextFields struct {
	Goals       string   `json:"goals,omitempty"`
	Constraints string   `json:"constraints,omitempty"`
	Preferences string   `json:"preferences,omitempty"`
	Decisions   string   `json:"decisions,omitempty"`
	Rejected    string   `json:"rejected,omitempty"`
	Questions   string   `json:"questions,omitempty"`
	Sources     []string `json:"sources,omitempty"`
}

type projectContext struct {
	contextFields
	Version string `json:"version"`
	// An unconfigured delivery policy leaves existing node behavior alone.
	Budget int      `json:"budget"`
	Hosts  []string `json:"hosts,omitempty"`
	Paused bool     `json:"paused"`
}

func (s *Store) context(login, folder string) (projectContext, error) {
	var profile projectContext
	err := readJSON(s.personalPath("context", login, folder), &profile)
	if err == errNotFound {
		err = nil
	}
	return profile, err
}

func (s *Store) sourceVisible(login, folder, id string) bool {
	m, err := s.Meta(id)
	return err == nil && !m.Archived && m.Folder == folder && m.Type != "type" && role(m, login) > 0
}

func (sv *Server) context(w http.ResponseWriter, r *http.Request, c *ctx) {
	folder, valid := folderName(r.URL.Query().Get("folder"))
	if !valid || folder == "" {
		fail(w, 400, "choose a named folder")
		return
	}
	var next projectContext
	if r.Method != "GET" && json.NewDecoder(http.MaxBytesReader(w, r.Body, maxContext)).Decode(&next) != nil {
		fail(w, 400, "invalid project context")
		return
	}
	s := sv.st
	s.mu.Lock()
	defer s.mu.Unlock()
	current, err := s.context(c.login, folder)
	if err != nil {
		fail(w, 500, "context unavailable")
		return
	}
	if r.Method == "GET" {
		current.Sources = slices.DeleteFunc(current.Sources, func(id string) bool { return !s.sourceVisible(c.login, folder, id) })
		ok(w, current)
		return
	}
	if next.Version != current.Version {
		fail(w, 409, "settings changed, refresh before editing")
		return
	}
	path := s.personalPath("context", c.login, folder)
	if r.Method == "DELETE" {
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			fail(w, 500, "could not forget context")
			return
		}
		ok(w, projectContext{})
		return
	}
	if next.Budget < 0 || next.Budget > maxDoc || len(next.Hosts) > 20 || len(next.Sources) > 30 {
		fail(w, 400, "use 0–1048576 bytes, up to 20 machines and up to 30 sources")
		return
	}
	for _, host := range next.Hosts {
		if !nameRe.MatchString(host) {
			fail(w, 400, "use plain machine names")
			return
		}
	}
	for _, id := range next.Sources {
		if !s.sourceVisible(c.login, folder, id) {
			fail(w, 400, "select available source IDs in this folder")
			return
		}
	}
	next.Version = newID()
	if err := writeJSON(path, next); err != nil {
		fail(w, 500, "could not save project context")
		return
	}
	ok(w, next)
}

// Context budgets measure input bytes, not tokens or the agent's output.
// Check the sending person's settings both at request and at each claim.
func (s *Store) allowDelivery(m *Meta, login, host string, data json.RawMessage) error {
	if m.Folder == "" {
		return nil
	}
	profile, err := s.context(login, m.Folder)
	if err != nil {
		return fmt.Errorf("%w: delivery settings unavailable", errInvalid)
	}
	if profile.Paused || len(profile.Hosts) > 0 && !slices.Contains(profile.Hosts, host) {
		return fmt.Errorf("%w: delivery blocked by project machine settings", errInvalid)
	}
	raw, err := json.Marshal(data)
	if err != nil || profile.Budget > 0 && len(raw) > profile.Budget {
		return fmt.Errorf("%w: conversation exceeds project byte budget", errInvalid)
	}
	return nil
}

func (s *Store) checkRequest(m *Meta, login, path string, next json.RawMessage) error {
	if !strings.HasPrefix(path, "_comments/") && !strings.HasPrefix(path, "_chats/") {
		return nil
	}
	var request struct{ Agent, Host string }
	if json.Unmarshal(next, &request) != nil || request.Agent != "requested" {
		return nil
	}
	if strings.HasPrefix(path, "_comments/") {
		request.Host = ""
		if n := len(m.Subs); n > 0 {
			request.Host = m.Subs[n-1].Host
		}
	}
	return s.allowDelivery(m, login, request.Host, next)
}

func (p projectContext) limit() int {
	if p.Budget == 0 {
		return maxContext
	}
	return min(p.Budget, maxContext)
}

func (sv *Server) handoff(w http.ResponseWriter, r *http.Request, c *ctx) {
	q := r.URL.Query()
	folder, valid := folderName(q.Get("folder"))
	if !valid || folder == "" {
		fail(w, 400, "choose a named folder")
		return
	}
	s := sv.st
	s.mu.RLock()
	defer s.mu.RUnlock()
	profile, err := s.context(c.login, folder)
	if err != nil {
		fail(w, 500, "context unavailable")
		return
	}
	// Explicit inclusion only. Default packets never carry personal memory.
	b, _ := json.Marshal(profile.contextFields)
	var fields map[string]json.RawMessage
	json.Unmarshal(b, &fields)
	selected := map[string]any{}
	skipped := 0
	for _, field := range q["include"] {
		if field == "sources" {
			var refs []map[string]string
			for _, id := range profile.Sources {
				if !s.sourceVisible(c.login, folder, id) {
					skipped++
					continue
				}
				m, err := s.Meta(id)
				if err != nil {
					skipped++
					continue
				}
				refs = append(refs, map[string]string{"id": id, "title": excerpt(m.Title)})
			}
			selected[field] = refs
		} else if value, ok := fields[field]; ok {
			selected[field] = value
		} else {
			skipped++
		}
	}
	raw, _ := json.Marshal(map[string]any{"folder": folder, "selected": selected, "omitted": skipped})
	if len(raw) > profile.limit() {
		fail(w, 400, "handoff exceeds byte budget, choose fewer fields")
		return
	}
	ok(w, json.RawMessage(raw))
}
