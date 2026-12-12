package main

import (
	"net/http"
	"strconv"
	"time"
)

// One short-lived, private subscription per explicit wait. Wakeups are
// hints only. Every result is reread with the caller's current authority.
type reviewInterest struct {
	board, review, target, evidence string
}

func (s *Store) signalReviews(board, rid string) {
	s.subMu.Lock()
	defer s.subMu.Unlock()
	s.signalReviewsLocked(board, rid)
}

func (s *Store) signalReviewsLocked(board, rid string) {
	for ch, key := range s.waiters {
		if key.board == board && (rid == "" || key.review == rid) {
			select {
			case ch <- struct{}{}:
			default:
			}
		}
	}
}

func (sv *Server) waitReview(w http.ResponseWriter, r *http.Request, c *ctx) {
	q := r.URL.Query()
	rid := r.PathValue("rid")
	wait, err := strconv.Atoi(q.Get("seconds"))
	since, parse := time.Parse(time.RFC3339Nano, q.Get("since"))
	if err != nil || parse != nil || wait < 1 || wait > 60 || !nameRe.MatchString(rid) || r.Header.Get("X-Canvi-Review-Broker") != "" {
		fail(w, 400, "supply an updated time and 1–60 seconds")
		return
	}
	s := sv.st
	initial := reviewRecord{ID: rid}
	if err := s.review(c, &initial, "", 0, nil, ""); err != nil {
		if err == errReviewGone {
			fail(w, 410, err.Error())
		} else {
			failErr(w, err)
		}
		return
	}
	interest := reviewInterest{board: c.m.ID, review: rid, target: initial.Path}
	if initial.Evidence != nil {
		interest.evidence = initial.Evidence.Path
	}
	ch := make(chan struct{}, 1)
	// Register before the authoritative reread so a submission between the read and the wait
	// cannot be lost. Never hold the store lock while a client is waiting.
	s.subMu.Lock()
	if s.waiters == nil {
		s.waiters = make(map[chan struct{}]reviewInterest)
	}
	if len(s.waiters) >= 256 {
		s.subMu.Unlock()
		fail(w, 503, "too many pending waits")
		return
	}
	s.waiters[ch] = interest
	s.subMu.Unlock()
	defer func() { s.subMu.Lock(); delete(s.waiters, ch); s.subMu.Unlock() }()
	deadline := time.Now().Add(time.Duration(wait) * time.Second)
	for {
		rec := reviewRecord{ID: rid}
		err := s.review(c, &rec, "", 0, nil, "")
		if err == errReviewGone {
			fail(w, 410, err.Error())
			return
		}
		if err != nil {
			failErr(w, err)
			return
		}
		if !rec.Updated.Equal(since) || rec.Conflict || rec.Applied != 0 || rec.Rejected {
			if q.Get("signal") == "1" {
				ok(w, map[string]any{"changed": true, "updated": rec.Updated,
					"terminal": rec.Conflict || rec.Applied != 0 || rec.Rejected})
			} else {
				ok(w, map[string]any{"changed": true, "review": rec})
			}
			return
		}
		if !time.Now().Before(deadline) {
			ok(w, map[string]bool{"changed": false})
			return
		}
		select {
		case <-r.Context().Done():
			return
		case <-ch:
		case <-time.After(min(time.Until(rec.Expires), time.Until(deadline))):
		}
	}
}
