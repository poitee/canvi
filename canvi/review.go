package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// A review is a short-lived permission to propose one replacement, never
// permission to publish. Its record lives outside the document API and feed.
const reviewLimit = 64 << 10

type reviewRecord struct {
	Origin       *reviewOrigin   `json:"origin,omitempty"`
	Undone       int             `json:"undone,omitempty"`
	UndoBlocked  bool            `json:"undoBlocked,omitempty"`
	AppliedTime  time.Time       `json:"appliedTime"`
	Messages     []reviewMessage `json:"messages,omitempty"`
	History      []reviewDraft   `json:"history,omitempty"`
	Changes      bool            `json:"changes,omitempty"`
	Rejected     bool            `json:"rejected,omitempty"`
	Updated      time.Time       `json:"updated"`
	Proposed     time.Time       `json:"proposed"`
	Rationale    string          `json:"rationale,omitempty"`
	Objective    string          `json:"objective,omitempty"`
	Evidence     *reviewEvidence `json:"evidence,omitempty"`
	ID           string          `json:"id"`
	Kind         string          `json:"kind"`
	Path         string          `json:"path"`
	Writer       string          `json:"writer"`
	Reviewer     string          `json:"reviewer"`
	Expires      time.Time       `json:"expires"`
	GrantVersion int             `json:"grantVersion"`
	Base         int             `json:"base"`
	DocTime      time.Time       `json:"docTime"`
	Before       json.RawMessage `json:"before"`
	After        json.RawMessage `json:"after,omitempty"`
	Digest       string          `json:"digest,omitempty"`
	Applied      int             `json:"applied,omitempty"`
	Current      json.RawMessage `json:"current,omitempty"`
	Revision     int             `json:"revision,omitempty"`
	Conflict     bool            `json:"conflict,omitempty"`
}

var errReviewDenied = errors.New("review permission denied")
var errReviewGone = errors.New("review expired or access changed")

func (sv *Server) review(w http.ResponseWriter, r *http.Request, c *ctx) {
	// Explicit opt-in on both sides prevents a rehearsal against a live
	// service. This header grants no rights and never supplies the actor.
	if r.Header.Get("X-Canvi-Dev-Only") == "1" {
		if sv.dev == "" {
			fail(w, 403, "development server required")
			return
		}
		w.Header().Set("X-Canvi-Dev-Only", "1")
	}
	var in reviewInput
	rid, op := r.PathValue("rid"), r.PathValue("op")
	if rid != "" && !nameRe.MatchString(rid) {
		fail(w, 404, "not found")
		return
	}
	if r.Method == "POST" {
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, reviewLimit*4))
		dec.DisallowUnknownFields()
		if dec.Decode(&in) != nil || dec.Decode(new(any)) != io.EOF {
			fail(w, 400, "invalid review request")
			return
		}
		if rid == "" {
			rid, op = newID(), "open"
		} else if !slices.Contains([]string{"propose", "apply", "undo", "revoke", "ask", "changes", "reply", "reject", "revise"}, op) {
			fail(w, 404, "not found")
			return
		}
	}
	if in.NoteText != nil && (len(in.After) > 0 || op != "propose" && op != "revise") {
		fail(w, 400, "provide either note text or a complete proposal")
		return
	}
	rec := reviewRecord{ID: rid, Kind: in.Kind, Path: in.Path, Writer: in.Writer, Reviewer: in.Reviewer}
	if op == "open" && in.Evidence != "" {
		rec.Evidence = &reviewEvidence{Path: in.Evidence}
	}
	err := sv.st.doReview(c, &rec, op, in)
	switch err {
	case nil:
		ok(w, rec)
	case errReviewDenied:
		fail(w, 403, err.Error())
	case errReviewGone:
		fail(w, 410, err.Error())
	case errConflict:
		fail(w, 409, "conflict: review the current value and open a fresh proposal", "review", rec)
	default:
		failErr(w, err)
	}
}

// Check roles, compare the live target and apply under the same lock as
// ordinary writes. Neither actor headers nor knowledge of an ID confer access.
func (s *Store) review(c *ctx, rec *reviewRecord, op string, base int, after json.RawMessage, approve string) error {
	return s.doReview(c, rec, op, reviewInput{Base: base, After: after, Approve: approve})
}

func (s *Store) doReview(c *ctx, rec *reviewRecord, op string, in reviewInput) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, err := s.Meta(c.m.ID)
	if err != nil || role(m, c.login) == 0 {
		return errNotFound
	}
	owner := m.Owner == c.login
	path := filepath.Join(s.adir(m.ID), "reviews", rec.ID+".json")
	if op != "open" {
		*rec = reviewRecord{}
		if err := readJSON(path, rec); err != nil {
			return err
		}
		if !owner && c.login != rec.Writer && c.login != rec.Reviewer {
			return errNotFound
		}
	}
	if op == "" {
		return s.reviewLocked(c, m, rec, path, op, in)
	}
	// Never block an owner's emergency revoke on the audit device.
	audit := reviewAudit{Action: newID(), Artifact: m.ID, Review: rec.ID, Owner: m.Owner, Actor: c.login, Operation: op}
	start := audit.append(s.dir, rec, "started")
	if start != nil && !(owner && op == "revoke") {
		return errors.New("review audit unavailable, operation refused")
	}
	prior := rec.Updated
	err = s.reviewLocked(c, m, rec, path, op, in)
	if err == nil && (op == "revoke" || !prior.Equal(rec.Updated)) {
		s.signalReviews(m.ID, rec.ID)
	}
	if finish := audit.append(s.dir, rec, reviewOutcome(err)); start != nil || finish != nil {
		if op == "revoke" && err == nil {
			return errors.New("review revoked but audit incomplete")
		}
		return errors.New("review audit incomplete, inspect the review and target before retrying")
	}
	return err
}

func (s *Store) reviewLocked(c *ctx, m *Meta, rec *reviewRecord, path, op string, in reviewInput) error {
	owner := m.Owner == c.login
	var err error
	if op == "open" {
		if m.Archived {
			return errConflict
		}
		if !owner || rec.Writer == "" || rec.Reviewer == "" || rec.Writer == m.Owner || rec.Reviewer == m.Owner ||
			m.Grants[rec.Writer] != "writer" || m.Grants[rec.Reviewer] != "reviewer" {
			return errReviewDenied
		}
		p, valid := safePath(rec.Path)
		read, write := docRule(p, c.login)
		if !valid || p != rec.Path || !((rec.Kind == "doc" && read == 1 && write == 3) ||
			(rec.Kind == "file" && textRe.MatchString(p))) {
			return fmt.Errorf("%w: choose a shared document or an existing text file", errInvalid)
		}
		if len(in.Objective) > 1024 {
			return fmt.Errorf("%w: objective exceeds 1024 bytes", errInvalid)
		}
		rec.Objective = in.Objective
		rec.Expires, rec.GrantVersion = time.Now().UTC().Add(30*time.Minute), m.GrantVersion
	} else {
		if op == "revoke" && owner {
			*rec = reviewRecord{ID: rec.ID}
			return os.Remove(path)
		}
		if rec.GrantVersion != m.GrantVersion || !time.Now().Before(rec.Expires) ||
			m.Grants[rec.Writer] != "writer" || m.Grants[rec.Reviewer] != "reviewer" {
			return errReviewGone
		}
		if op == "revoke" || ((op == "apply" || op == "undo") && !owner) || ((op == "propose" || op == "revise") && c.login != rec.Writer) {
			return errReviewDenied
		}
		if (op == "apply" || op == "undo") && (rec.Digest == "" || rec.Digest != in.Approve) {
			return errReviewDenied
		}
		if rec.Rejected && op != "" && op != "reject" || op == "apply" && rec.Changes {
			return errConflict
		}
		if rec.Origin != nil && !s.linkedThread(m.ID, rec.Origin) {
			rec.Origin = nil
		}
		if rec.Applied > 0 {
			return s.appliedReview(m, rec, path, op, in)
		}
		if m.Archived {
			return errReviewGone
		}
		if op == "undo" {
			return errConflict
		}
	}

	var docTime time.Time
	var current json.RawMessage
	var revision int
	if rec.Kind == "doc" {
		var d *Doc
		d, err = s.GetDoc(m.ID, rec.Path)
		if err == nil {
			revision, docTime, current = d.V, d.Time, d.Data
		}
	} else {
		var v *Version
		v, err = s.Version(m.ID, m.Head)
		if err == nil {
			f, exists := v.Files[rec.Path] // never the inherited editor
			if !exists {
				err = errNotFound
			} else if f.Size > reviewLimit {
				return fmt.Errorf("%w: target exceeds 64 KiB", errInvalid)
			} else {
				var raw []byte
				raw, err = os.ReadFile(s.BlobPath(f.Hash))
				if !utf8.Valid(raw) {
					return fmt.Errorf("%w: target is not UTF-8", errInvalid)
				}
				current, _ = json.Marshal(string(raw))
				revision = m.Head
			}
		}
	}
	if err != nil && (op == "open" || err != errNotFound) {
		return err
	}
	if len(current) > reviewLimit {
		return fmt.Errorf("%w: target exceeds 64 KiB", errInvalid)
	}
	if op == "open" {
		rec.Base, rec.Before, rec.DocTime = revision, current, docTime
		if in.Expected != nil && (rec.Kind != "doc" || *in.Expected != stamp(rec.Path, revision, docTime, current)) {
			return fmt.Errorf("%w: the selected note changed, preview the request again", errInvalid)
		}
		if in.NoteOnly && (rec.Kind != "doc" || !boardShape(m, rec.Path) || !isNote(current)) {
			return fmt.Errorf("%w: choose an existing whiteboard note", errInvalid)
		}
		rec.Updated = time.Now().UTC()
		if rec.Evidence != nil {
			if err := s.captureEvidence(m, rec); err != nil {
				return err
			}
		}
		if in.Origin != nil {
			if err := s.captureOrigin(m, rec, in); err != nil {
				return err
			}
		}
		if in.Against != "" {
			if _, err := s.alternativeLocked(c, m, rec, in.Against); err != nil {
				return err
			}
		}
		return writeJSON(path, rec)
	}

	if rec.Evidence != nil {
		if err := s.checkEvidence(m.ID, rec.Evidence); err != nil {
			return err
		}
	}
	submitting := op == "propose" || op == "revise"
	// A deleted and recreated document may have the same version again.
	// An unrelated file edit can safely be kept in the new manifest.
	docChanged := rec.Kind == "doc" && (revision != rec.Base || !docTime.Equal(rec.DocTime))
	wrongBase := submitting && in.Base != rec.Base
	if !bytes.Equal(current, rec.Before) || docChanged || wrongBase || (rec.Evidence != nil && rec.Evidence.Changed) {
		rec.Conflict, rec.Current, rec.Revision = true, current, revision
		if op == "" {
			return nil
		}
		return errConflict
	}
	if op == "" {
		return nil
	}
	// A retried submission or message must not move the inbox cursor.
	previous, count := rec.Digest, len(rec.Messages)
	if submitting {
		if in.NoteText != nil {
			in.After, err = rec.noteReplacement(m, op, *in.NoteText)
			if err != nil {
				return err
			}
		}
		if err := rec.propose(op, in); err != nil {
			return err
		}
	} else if op != "apply" {
		if err := rec.respond(c.login, op, in); err != nil {
			return err
		}
	}
	if op != "apply" && rec.Digest == previous && len(rec.Messages) == count {
		return nil
	}
	if (submitting || op == "apply") && rec.Kind == "doc" && boardShape(m, rec.Path) {
		if err := checkStroke(rec.After); err != nil {
			return err
		}
	}
	rec.Updated = time.Now().UTC()
	if op == "apply" {
		if rec.Kind == "doc" {
			d, err := s.putDocLocked(m.ID, rec.Path, rec.After, rec.Base, false, c.login, nil)
			if err != nil {
				return err
			}
			rec.Applied, rec.AppliedTime = d.V, d.Time
		} else {
			var text string
			if err := json.Unmarshal(rec.After, &text); err != nil {
				return err
			}
			f, err := s.PutBlob(strings.NewReader(text))
			if err != nil {
				return err
			}
			v, err := s.commitLocked(m.ID, Commit{Base: m.Head, Keep: true, By: c.login, Put: map[string]File{rec.Path: f}, Msg: "Accepted review " + rec.ID})
			if err != nil {
				return err
			}
			rec.Applied = v.N
		}
	}
	return writeJSON(path, rec)
}

// Undo is a new conditional edit, available only to the owner during the
// original review. A recreated note can have the same revision and content.
// The stored write timestamp distinguishes it from the one we applied.
func (s *Store) appliedReview(m *Meta, rec *reviewRecord, path, op string, in reviewInput) error {
	if op == "undo" && in.Base != rec.Applied || op == "apply" && rec.Undone > 0 {
		return errConflict
	}
	if op != "" && op != "apply" && op != "undo" {
		return fmt.Errorf("%w: already applied", errInvalid)
	}
	if rec.Undone > 0 || op == "apply" {
		return nil
	}
	ref := stamp(rec.Path, rec.Applied, rec.AppliedTime, rec.After)
	rec.UndoBlocked = m.Archived || rec.Kind != "doc" || !boardShape(m, rec.Path) ||
		!isNote(rec.Before) || !isNote(rec.After) || s.stampState(m.ID, ref) != "unchanged"
	if op == "" {
		return nil
	}
	if rec.UndoBlocked {
		return errConflict
	}
	d, err := s.putDocLocked(m.ID, rec.Path, rec.Before, rec.Applied, false, m.Owner, nil)
	if err != nil {
		return err
	}
	rec.Undone, rec.Updated = d.V, d.Time
	return writeJSON(path, rec)
}

func (c *client) review(op, id, rid string, rest []string, fl map[string][]string) {
	// A misspelled evidence or comparison flag must not open a weaker review.
	options := map[string][]string{
		"open": {"writer", "reviewer", "evidence", "objective", "against"},
		"wait": {"since", "seconds"}, "propose": {"if", "why", "text"}, "revise": {"if", "why", "at", "text"},
		"ask": {"at"}, "changes": {"at"}, "reply": {"at"}, "reject": {"at"},
		"apply": {"approve"}, "undo": {"if", "approve"},
	}
	for flag, values := range fl {
		if !slices.Contains(options[op], flag) || len(values) != 1 || strings.TrimSpace(values[0]) == "" || strings.HasPrefix(values[0], "--") {
			die("invalid, repeated or missing review option --%s", flag)
		}
	}
	if len(rest) != 0 && slices.Contains([]string{"show", "wait", "apply", "revoke", "undo"}, op) {
		die("unexpected review option")
	}
	path, method := "/api/a/"+id+"/reviews", "POST"
	in := map[string]any{}
	if !nameRe.MatchString(id) || !nameRe.MatchString(rid) {
		die("invalid artifact or review ID")
	}
	if op != "open" {
		path += "/" + rid
	}
	switch op {
	case "open":
		if len(rest) != 1 {
			die("review open ID doc|file PATH --writer LOGIN --reviewer LOGIN")
		}
		in = map[string]any{"kind": rid, "path": rest[0], "writer": first(fl, "writer"), "reviewer": first(fl, "reviewer"), "evidence": first(fl, "evidence"), "objective": first(fl, "objective"), "against": first(fl, "against")}
	case "compare":
		if len(rest) != 1 || !nameRe.MatchString(rest[0]) {
			die("review compare ID REVIEW OTHER")
		}
		path += "/compare/" + rest[0]
		method = "GET"
	case "wait":
		seconds := first(fl, "seconds")
		if seconds == "" {
			seconds = "30"
		}
		if first(fl, "since") == "" {
			die("review wait ID REVIEW --since UPDATED [--seconds 30]")
		}
		path += "/wait?" + url.Values{"seconds": {seconds}, "since": fl["since"]}.Encode()
		method = "GET"
	case "show":
		method = "GET"
	case "ask", "changes", "reply", "reject":
		if len(rest) != 1 || first(fl, "at") == "" {
			die("review %s ID REVIEW MESSAGE --at DIGEST", op)
		}
		in["message"], in["digest"] = rest[0], first(fl, "at")
		path += "/" + op
	case "propose", "revise":
		if op == "revise" && first(fl, "at") == "" {
			die("review revise requires --at DIGEST")
		}
		in["digest"], in["rationale"] = first(fl, "at"), first(fl, "why")
		n, err := strconv.Atoi(first(fl, "if"))
		textOnly := fl["text"] != nil
		if err != nil || n < 1 || textOnly && len(rest) != 0 || !textOnly && len(rest) != 1 {
			die("review %s ID REVIEW (SOURCE or --text TEXT) --if N", op)
		}
		in["base"] = n
		if textOnly {
			in["noteText"] = first(fl, "text")
			path += "/" + op
			break
		}
		var rec reviewRecord
		must(0, c.do("GET", path, nil, &rec))
		f := must(os.Open(rest[0]))
		defer f.Close()
		data := must(io.ReadAll(io.LimitReader(f, reviewLimit+1)))
		if len(data) > reviewLimit {
			die("replacement exceeds 64 KiB")
		}
		if !utf8.Valid(data) {
			die("replacement must be UTF-8")
		}
		if rec.Kind == "doc" {
			in["after"] = json.RawMessage(data)
		} else {
			in["after"] = string(data)
		}
		path += "/" + op
	case "apply", "undo", "revoke":
		path += "/" + op
		if op == "undo" {
			n, err := strconv.Atoi(first(fl, "if"))
			if len(rest) != 0 || err != nil || n < 1 || first(fl, "approve") == "" {
				die("review undo ID REVIEW --if APPLIED --approve DIGEST")
			}
			in["base"] = n
		}
		if op != "revoke" {
			in["approve"] = first(fl, "approve")
		}
	default:
		die("review: use open, show, wait, compare, propose, ask, changes, reply, revise, reject, apply, undo or revoke")
	}
	var body io.Reader
	if method == "POST" {
		body = bytes.NewReader(must(json.Marshal(in)))
	}
	var out []byte
	err := c.do(method, path, body, &out)
	if e, ok := err.(*apiErr); ok && e.code == 409 {
		fmt.Fprintln(os.Stderr, string(must(json.MarshalIndent(e.body["review"], "", "  "))))
	}
	must(0, err)
	var pretty bytes.Buffer
	must(0, json.Indent(&pretty, out, "", "  "))
	fmt.Print(pretty.String())
}
