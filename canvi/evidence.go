package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"time"
)

// A supporting fact is one explicitly named, already shared sticky on
// the same board. It never becomes a second write target.
type reviewEvidence struct {
	Path     string          `json:"path"`
	Base     int             `json:"base"`
	Time     time.Time       `json:"time"`
	Before   json.RawMessage `json:"before"`
	Changed  bool            `json:"changed,omitempty"`
	Current  json.RawMessage `json:"current,omitempty"`
	Revision int             `json:"revision,omitempty"`
}

func isNote(data json.RawMessage) bool {
	var fields map[string]json.RawMessage
	var kind string
	return json.Unmarshal(data, &fields) == nil && json.Unmarshal(fields["kind"], &kind) == nil && kind == "note"
}

func (s *Store) captureEvidence(m *Meta, rec *reviewRecord) error {
	e := rec.Evidence
	p, valid := safePath(e.Path)
	if !valid || p != e.Path || p == rec.Path || rec.Kind != "doc" || !boardShape(m, rec.Path) ||
		!isNote(rec.Before) || !boardShape(m, p) {
		return fmt.Errorf("%w: choose another note on this board", errInvalid)
	}
	d, err := s.GetDoc(m.ID, p)
	if err != nil {
		return err
	}
	if !isNote(d.Data) || len(d.Data) > reviewLimit {
		return fmt.Errorf("%w: expected a supporting note up to 64 KiB", errInvalid)
	}
	rec.Evidence = &reviewEvidence{Path: p, Base: d.V, Time: d.Time, Before: d.Data}
	return nil
}

// Version alone cannot distinguish a deleted and recreated document.
func (s *Store) checkEvidence(id string, e *reviewEvidence) error {
	d, err := s.GetDoc(id, e.Path)
	if err == errNotFound {
		e.Changed = true
		return nil
	}
	if err != nil {
		return err
	}
	e.Changed = d.V != e.Base || !d.Time.Equal(e.Time) || !bytes.Equal(d.Data, e.Before)
	if e.Changed {
		e.Revision = d.V
		if len(d.Data) <= reviewLimit {
			e.Current = d.Data
		}
	}
	return nil
}

// Bind the exact request, including the original value and evidence, to
// the approval. Existing stored digests remain valid until their expiry.
func (r *reviewRecord) proposalDigest(after json.RawMessage, version int) string {
	raw, _ := json.Marshal([]any{"canvi-review-v2", r.ID, r.Kind, r.Path, r.Base, r.DocTime, r.Before, r.Evidence, r.Objective, r.Rationale, version, after})
	return fmt.Sprintf("%x", sha256.Sum256(raw))
}
