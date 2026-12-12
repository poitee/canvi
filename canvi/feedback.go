package main

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

type reviewInput struct {
	NoteText                                                 *string
	Origin                                                   *reviewOrigin
	Expected                                                 *docStamp
	NoteOnly                                                 bool
	Kind, Path, Writer, Reviewer, Approve, Evidence, Against string
	Message, Digest, Objective, Rationale                    string
	Base                                                     int
	After                                                    json.RawMessage
}

// Messages stay with the scoped review. No delivery through the page's
// publisher, the public comment stream, or a client-supplied session name.
type reviewMessage struct {
	Kind    string    `json:"kind"`
	By      string    `json:"by"`
	Text    string    `json:"text"`
	Version int       `json:"version"`
	Time    time.Time `json:"time"`
}

type reviewDraft struct {
	Digest    string          `json:"digest"`
	After     json.RawMessage `json:"after"`
	Rationale string          `json:"rationale,omitempty"`
	Time      time.Time       `json:"time"`
}

func (r *reviewRecord) respond(by, op string, in reviewInput) error {
	// Owners and reviewers can ask questions. Only the assigned writer can
	// answer, and only the owner can reject an entire proposal.
	if (op == "reply") != (by == r.Writer) || op == "reject" && by == r.Reviewer {
		return errReviewDenied
	}
	if r.Digest == "" || in.Digest != r.Digest {
		return errConflict
	}
	message := strings.TrimSpace(in.Message)
	if message == "" || len(message) > 2048 {
		return fmt.Errorf("%w: enter feedback up to 2048 bytes", errInvalid)
	}
	// Retry of the most recent request is harmless, including a rejection.
	if n := len(r.Messages); n > 0 {
		last := r.Messages[n-1]
		if last.By == by && last.Kind == op && last.Text == message && last.Version == len(r.History)+1 {
			return nil
		}
	}
	if r.Rejected || r.Applied != 0 {
		return errConflict
	}
	if len(r.Messages) >= 48 {
		return fmt.Errorf("%w: start a new review after 48 messages", errInvalid)
	}
	r.Messages = append(r.Messages, reviewMessage{op, by, message, len(r.History) + 1, time.Now().UTC()})
	if op == "changes" {
		r.Changes = true
	}
	if op == "reject" {
		r.Rejected = true
	}
	return nil
}

// Fill in just the text on the server. A browser never needs to parse and
// resubmit geometry, IDs or opaque fields, including large JSON numbers.
func (r *reviewRecord) noteReplacement(m *Meta, op string, text string) (json.RawMessage, error) {
	source := r.Before
	if op == "revise" {
		source = r.After
	}
	if r.Kind != "doc" || !boardShape(m, r.Path) || !isNote(r.Before) || !isNote(source) {
		return nil, fmt.Errorf("%w: text-only proposals require an existing whiteboard note", errInvalid)
	}
	if strings.TrimSpace(text) == "" || len(text) > reviewLimit {
		return nil, fmt.Errorf("%w: enter note text up to 64 KiB", errInvalid)
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(source, &fields); err != nil {
		return nil, err
	}
	fields["text"], _ = json.Marshal(text)
	return json.Marshal(fields)
}

func (r *reviewRecord) propose(op string, in reviewInput) error {
	after := in.After
	if len(after) == 0 || len(after) > reviewLimit || r.Kind == "file" && after[0] != '"' || len(in.Rationale) > 2048 {
		return fmt.Errorf("%w: expected a replacement up to 64 KiB and a rationale up to 2048 bytes", errInvalid)
	}
	n := len(r.History)
	if r.Digest != "" && sameJSON(r.After, after) && r.Rationale == in.Rationale {
		if op == "propose" && n == 0 || op == "revise" && n > 0 && r.History[n-1].Digest == in.Digest {
			return nil
		}
	}
	if op == "revise" {
		if !r.Changes || r.Digest == "" || in.Digest != r.Digest {
			return errConflict
		}
		if n >= 7 {
			return fmt.Errorf("%w: start a new review after eight proposals", errInvalid)
		}
		if sameJSON(r.After, after) && r.Rationale == in.Rationale {
			return fmt.Errorf("%w: revise the proposal or its explanation", errInvalid)
		}
		r.History = append(r.History, reviewDraft{r.Digest, r.After, r.Rationale, r.Proposed})
		r.Changes = false
	} else if r.Digest != "" {
		return fmt.Errorf("%w: proposal is immutable until changes are requested", errInvalid)
	}
	r.After, r.Rationale, r.Proposed = after, in.Rationale, time.Now().UTC()
	r.Digest = r.proposalDigest(after, len(r.History)+1)
	return nil
}
