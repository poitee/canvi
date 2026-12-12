package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"time"
)

const maxAttempts = 3

var errDeliveryUnknown = errors.New("delivery outcome unknown")

// One durable claim per destination document. Session names are routing
// information. Authority comes from the current login and artifact grants.
type deliveryClaim struct {
	ID       string
	Revision int
	Time     time.Time
	Thread   string
	Attempt  int
}

func (sv *Server) delivery(w http.ResponseWriter, r *http.Request, c *ctx) {
	p, valid := safePath(r.PathValue("path"))
	var claim deliveryClaim
	if !valid || json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048)).Decode(&claim) != nil || !nameRe.MatchString(claim.ID) {
		fail(w, 400, "invalid delivery")
		return
	}
	if err := sv.st.claim(c, p, claim); err != nil {
		failErr(w, err)
		return
	}
	ok(w, map[string]int{"attempt": claim.Attempt})
}

func (s *Store) claim(c *ctx, p string, next deliveryClaim) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, err := s.Meta(c.m.ID)
	if err != nil || role(m, c.login) < rank["edit"] {
		return errNotFound
	}
	d, err := s.GetDoc(m.ID, p)
	if err != nil || role(m, d.By) < rank["edit"] {
		return errNotFound
	}
	host := c.actor["host"]
	switch {
	case strings.HasPrefix(p, "_comments/"):
		var t thread
		if json.Unmarshal(d.Data, &t) != nil || t.Agent != "requested" || t.Resolved || len(m.Subs) == 0 {
			return errConflict
		}
		to := m.Subs[len(m.Subs)-1]
		if to.By != c.login || to.Host != host || to.Thread != next.Thread || !nameRe.MatchString(to.Thread) {
			return errNotFound
		}
	case strings.HasPrefix(p, "_chats/"):
		var t chatSession
		if json.Unmarshal(d.Data, &t) != nil || t.Owner != c.login || t.Host != host || t.Thread != next.Thread || t.Agent != "requested" {
			return errNotFound
		}
	default:
		return errNotFound
	}
	if s.allowDelivery(m, d.By, host, d.Data) != nil || c.login != d.By && s.allowDelivery(m, c.login, host, d.Data) != nil {
		return fmt.Errorf("%w: delivery blocked by project settings", errInvalid)
	}
	if next.Revision != d.V || !next.Time.Equal(d.Time) || next.Attempt < 1 || next.Attempt > maxAttempts {
		return errConflict
	}
	path := filepath.Join(s.adir(m.ID), "delivery", fmt.Sprintf("%x.json", sha256.Sum256([]byte(p))))
	var prev deliveryClaim
	if err := readJSON(path, &prev); err != nil && !errors.Is(err, errNotFound) {
		return err
	}
	if prev.Revision == d.V && prev.Time.Equal(d.Time) {
		if prev.ID != next.ID || prev.Attempt+1 != next.Attempt {
			return errConflict
		}
	} else if next.Attempt != 1 {
		return errConflict
	}
	return writeJSON(path, next)
}

// Only the winning node retries. Each attempt requires fresh authorization.
// A stale or revoked request must never mark a newer prompt as delivered.
func (c *client) deliver(id, path string, doc *Doc, thread string, send func() error) string {
	claim := deliveryClaim{ID: newID(), Revision: doc.V, Time: doc.Time, Thread: thread}
	for i := 0; i < maxAttempts; i++ {
		time.Sleep(time.Duration(i*i) * time.Second)
		claim.Attempt = i + 1
		b, _ := json.Marshal(claim)
		if err := c.do("POST", "/api/a/"+id+"/delivery/"+path, bytes.NewReader(b), nil); err != nil {
			if e, ok := err.(*apiErr); ok && (e.code == 400 || i > 0 && e.code == 404) {
				return "failed"
			}
			return ""
		}
		if err := send(); err == nil {
			return "delivered"
		} else if errors.Is(err, errDeliveryUnknown) {
			// A timeout or a start without a returned ID may already have
			// reached T3. Don't automatically start another conversation.
			break
		}
	}
	return "failed"
}
