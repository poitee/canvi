package main

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

// This reference belongs to a private review. The public comment never
// carries the review ID or a copy of the private discussion.
type reviewOrigin struct {
	ID       string    `json:"id"`
	Revision int       `json:"revision"`
	Time     time.Time `json:"time"`
	Created  time.Time `json:"created"`
}

// Older threads have only their most recent write time. Preserve that
// value on their next reply so a delete and recreate breaks the link.
func (d *Doc) threadStart() time.Time {
	if d.ThreadStart != nil {
		return *d.ThreadStart
	}
	return d.Time
}

func (s *Store) captureOrigin(m *Meta, rec *reviewRecord, in reviewInput) error {
	origin := in.Origin
	invalid := fmt.Errorf("%w: this comment or its anchor changed, reopen it and preview again", errInvalid)
	if !nameRe.MatchString(origin.ID) || in.Expected == nil || rec.Kind != "doc" ||
		!boardShape(m, rec.Path) || !isNote(rec.Before) {
		return invalid
	}
	d, err := s.GetDoc(m.ID, "_comments/"+origin.ID)
	var comment struct {
		Anchor   commentAnchor
		Resolved bool
	}
	if err != nil || d.V != origin.Revision || !d.Time.Equal(origin.Time) ||
		json.Unmarshal(d.Data, &comment) != nil || comment.Resolved || !comment.Anchor.valid() ||
		comment.Anchor.Revision != m.Head || comment.Anchor.Object != "@"+strings.TrimPrefix(rec.Path, "shapes/") {
		return invalid
	}
	rec.Origin = &reviewOrigin{ID: d.ID, Revision: d.V, Time: d.Time, Created: d.threadStart()}
	return nil
}

func (s *Store) linkedThread(id string, origin *reviewOrigin) bool {
	if !nameRe.MatchString(origin.ID) {
		return false
	}
	d, err := s.GetDoc(id, "_comments/"+origin.ID)
	return err == nil && d.V >= origin.Revision && d.threadStart().Equal(origin.Created)
}
