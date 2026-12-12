package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"
)

// Private to the store. Nothing here goes to the artifact feed, exports or
// the worker. In particular, never log request bodies, paths or error strings.
type reviewAudit struct {
	Time      time.Time `json:"time"`
	Action    string    `json:"action"`
	Artifact  string    `json:"artifact"`
	Review    string    `json:"review"`
	Owner     string    `json:"owner"`
	Actor     string    `json:"actor"`
	Operation string    `json:"operation"`
	Outcome   string    `json:"outcome"`
	Base      int       `json:"base,omitempty"`
	Applied   int       `json:"applied,omitempty"`
	Undone    int       `json:"undone,omitempty"`
}

func reviewOutcome(err error) string {
	switch {
	case err == nil:
		return "ok"
	case errors.Is(err, errReviewDenied):
		return "denied"
	case errors.Is(err, errReviewGone):
		return "expired-or-changed"
	case errors.Is(err, errConflict):
		return "conflict"
	case errors.Is(err, errInvalid):
		return "invalid"
	default:
		return "error"
	}
}

// Called under the store lock. Sync the intent before making a change, then
// the outcome before reporting success. An unmatched intent needs inspection.
func (a reviewAudit) append(dir string, rec *reviewRecord, outcome string) error {
	a.Time, a.Outcome = time.Now().UTC(), outcome
	a.Base, a.Applied, a.Undone = rec.Base, rec.Applied, rec.Undone
	path := filepath.Join(dir, "review-audit.jsonl")
	info, err := os.Lstat(path)
	if err == nil {
		if !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 {
			return errors.New("unsafe review audit file")
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer f.Close()
	// A short write (for example, a full disk) must not merge a new entry
	// into a damaged tail. Preserve it for the operator to inspect.
	if info != nil && info.Size() > 0 {
		var last [1]byte
		if _, err := f.ReadAt(last[:], info.Size()-1); err != nil || last[0] != '\n' {
			return errors.New("incomplete review audit entry")
		}
	}
	if err := json.NewEncoder(f).Encode(a); err != nil {
		return err
	}
	if err := f.Sync(); err != nil {
		return err
	}
	if info == nil {
		parent, err := os.Open(dir)
		if err != nil {
			return err
		}
		defer parent.Close()
		return parent.Sync()
	}
	return nil
}
