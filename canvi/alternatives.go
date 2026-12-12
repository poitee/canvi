package main

import (
	"bytes"
	"fmt"
	"net/http"
	"path/filepath"
)

// Only the owner may join two independent conversations. An invitation
// shares the base and constraints, never the other writer's draft.
func sameReviewBase(a, b *reviewRecord) bool {
	if a.ID == b.ID || a.Writer == b.Writer || a.Path != b.Path || a.Kind != b.Kind ||
		a.Base != b.Base || !a.DocTime.Equal(b.DocTime) || !bytes.Equal(a.Before, b.Before) {
		return false
	}
	ea, eb := a.Evidence, b.Evidence
	if ea == nil || eb == nil {
		return ea == eb
	}
	return ea.Path == eb.Path && ea.Base == eb.Base && ea.Time.Equal(eb.Time) && bytes.Equal(ea.Before, eb.Before)
}

func (s *Store) alternativeLocked(c *ctx, m *Meta, rec *reviewRecord, other string) (*reviewRecord, error) {
	if m.Owner != c.login || !nameRe.MatchString(other) {
		return nil, errNotFound
	}
	var alt reviewRecord
	p := filepath.Join(s.adir(m.ID), "reviews", other+".json")
	if err := readJSON(p, &alt); err != nil {
		return nil, err
	}
	if err := s.reviewLocked(c, m, &alt, p, "", reviewInput{}); err != nil {
		return nil, err
	}
	if alt.Applied != 0 || alt.Rejected || alt.Conflict || !sameReviewBase(rec, &alt) {
		return nil, fmt.Errorf("%w: choose another writer with the same current target and evidence", errInvalid)
	}
	return &alt, nil
}

func (sv *Server) compareReviews(w http.ResponseWriter, r *http.Request, c *ctx) {
	id := r.PathValue("rid")
	if !nameRe.MatchString(id) || r.Header.Get("X-Canvi-Review-Broker") != "" {
		fail(w, 404, "not found")
		return
	}
	s := sv.st
	s.mu.RLock()
	m, err := s.Meta(c.m.ID)
	var a, b *reviewRecord
	if err == nil && m.Owner == c.login {
		p := filepath.Join(s.adir(m.ID), "reviews", id+".json")
		a = &reviewRecord{}
		if err = readJSON(p, a); err == nil {
			err = s.reviewLocked(c, m, a, p, "", reviewInput{})
		}
		if err == nil {
			b, err = s.alternativeLocked(c, m, a, r.PathValue("other"))
		}
		if err == nil && (a.Applied != 0 || a.Rejected || a.Conflict || a.Changes || b.Changes || a.Digest == "" || b.Digest == "") {
			err = errConflict
		}
	} else {
		err = errNotFound
	}
	s.mu.RUnlock()
	if err == errReviewGone {
		fail(w, 410, err.Error())
		return
	}
	if err != nil {
		failErr(w, err)
		return
	}
	ok(w, []*reviewRecord{a, b})
}
