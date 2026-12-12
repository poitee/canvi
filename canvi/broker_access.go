package main

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
)

const brokerHeader = "X-Canvi-Review-Broker"

// This marker narrows a request. Authority always comes from the proxy and
// the current grant. Keep future API routes out of the broker by default.
func (sv *Server) brokerRoutes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/me", sv.api(0, sv.brokerIdentity))
	mux.HandleFunc("GET /api/a/{id}/reviews/{rid}/access", sv.api(1, sv.brokerCheck))
	mux.HandleFunc("GET /api/a/{id}/reviews/{rid}", sv.api(1, sv.brokerReview))
	mux.HandleFunc("POST /api/a/{id}/reviews/{rid}/propose", sv.api(1, sv.brokerReview))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) { fail(w, 403, "outside broker scope") })
	return mux
}

func (sv *Server) brokerIdentity(w http.ResponseWriter, _ *http.Request, c *ctx) {
	w.Header().Set(brokerHeader, "1")
	ok(w, map[string]string{"login": c.login, "url": sv.url})
}

func (sv *Server) brokerCheck(w http.ResponseWriter, r *http.Request, c *ctx) {
	rec, ok := sv.writerReview(w, r, c)
	if !ok {
		return
	}
	if rec.Digest != "" || rec.Applied != 0 || rec.Conflict {
		fail(w, 409, "review unavailable")
		return
	}
	sv.brokerIdentity(w, r, c)
}

// A successful read can release only the assigned value. Even on conflict,
// never send another draft, a human edit, private discussion or a file path.
func (sv *Server) brokerReview(w http.ResponseWriter, r *http.Request, c *ctx) {
	rec, ready := sv.writerReview(w, r, c)
	if !ready {
		return
	}
	out := map[string]any{"id": rec.ID, "writer": rec.Writer, "base": rec.Base}
	if r.Method == "POST" {
		out["digest"] = rec.Digest
	} else if rec.Conflict {
		fail(w, 409, "review changed")
		return
	} else if rec.Digest == "" && rec.Applied == 0 {
		out["before"], out["kind"], out["expires"] = rec.Before, rec.Kind, rec.Expires
	}
	w.Header().Set(brokerHeader, "1")
	ok(w, out)
}

func (sv *Server) writerReview(w http.ResponseWriter, r *http.Request, c *ctx) (reviewRecord, bool) {
	rec := reviewRecord{ID: r.PathValue("rid")}
	if !nameRe.MatchString(rec.ID) {
		fail(w, 404, "not found")
		return rec, false
	}
	var in reviewInput
	op := ""
	if r.Method == "POST" {
		var proposal struct {
			Base  int
			After json.RawMessage
		}
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, reviewLimit*4))
		dec.DisallowUnknownFields()
		if dec.Decode(&proposal) != nil || dec.Decode(new(any)) != io.EOF || proposal.Base < 1 || len(proposal.After) == 0 {
			fail(w, 400, "invalid proposal")
			return rec, false
		}
		op, in.Base, in.After = "propose", proposal.Base, proposal.After
	}
	// The same store operation as a human review checks the role, expiry,
	// expected revision and evidence under the write lock.
	err := sv.st.doReview(c, &rec, op, in)
	switch {
	case err == nil && rec.Writer == c.login:
		return rec, true
	case err == nil || errors.Is(err, errReviewDenied):
		fail(w, 403, "assigned writer required")
	case errors.Is(err, errNotFound):
		fail(w, 404, "not found")
	case errors.Is(err, errReviewGone):
		fail(w, 410, "review unavailable")
	case errors.Is(err, errConflict):
		fail(w, 409, "review changed")
	case errors.Is(err, errInvalid):
		fail(w, 400, "invalid proposal")
	default:
		fail(w, 500, "review unavailable")
	}
	return rec, false
}
