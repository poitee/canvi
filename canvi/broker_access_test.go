package main

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestBrokerScopeAndCheck(t *testing.T) {
	s, owner, _ := reviewBoard(t)
	r := reviewRecord{ID: newID(), Writer: "one", Reviewer: "reader", Kind: "doc", Path: "shapes/plan"}
	if err := s.review(owner, &r, "open", 0, nil, ""); err != nil {
		t.Fatal(err)
	}
	sv := &Server{st: s, url: "https://canvi.test"}
	api := sv.Handler()
	artifact := "/api/a/" + owner.m.ID
	review := artifact + "/reviews/" + r.ID
	marker := "X-Canvi-Review-Broker"
	call := func(login, method, path, body string, status int) map[string]any {
		t.Helper()
		req := httptest.NewRequest(method, sv.url+path, strings.NewReader(body))
		req.Header.Set("Tailscale-User-Login", login)
		req.Header.Set("X-Canvi", "1")
		req.Header.Set(marker, "1")
		w := httptest.NewRecorder()
		api.ServeHTTP(w, req)
		if w.Code != status {
			t.Errorf("%s %s as %q got %d, want %d", method, path, login, w.Code, status)
			return nil
		}
		var data map[string]any
		if err := json.Unmarshal(w.Body.Bytes(), &data); err != nil {
			t.Fatal(err)
		}
		if status == 200 {
			if w.Header().Get(marker) != "1" || w.Header().Get("Cache-Control") != "no-store" {
				t.Error("missing broker confirmation or private cache policy")
			}
		} else if len(data) != 1 || data["error"] == nil || w.Header().Get(marker) != "" {
			t.Error("denial included review data or success marker")
		}
		return data
	}
	for _, path := range []string{"/api/me/inbox", "/api/a", artifact + "/summary", artifact + "/d/shapes/plan", review + "/wait?seconds=0", "/"} {
		call(r.Writer, "GET", path, "", 403)
	}
	call(owner.login, "POST", review+"/apply", "{}", 403)
	call(r.Writer, "POST", review+"/reply", "{}", 403)
	call(r.Writer, "POST", review+"/propose", `{"base":1,"after":1,"rationale":"outside broker scope"}`, 400)
	audit := func() []byte {
		b, err := os.ReadFile(filepath.Join(s.dir, "review-audit.jsonl"))
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	before := audit()
	for _, path := range []string{"/api/me", review + "/access"} {
		data := call(r.Writer, "GET", path, "", 200)
		if len(data) != 2 || data["login"] != r.Writer || data["url"] != sv.url {
			t.Errorf("expected only writer identity and canonical origin from %s", path)
		}
		call("", "GET", path, "", 401)
	}
	call(owner.login, "GET", review+"/access", "", 403)
	call("reader", "GET", review+"/access", "", 403)
	call("two", "GET", review+"/access", "", 404)
	data := call(r.Writer, "GET", review, "", 200)
	if data["before"] == nil || data["base"] != float64(1) {
		t.Error("missing target or base")
	}
	for k := range data {
		switch k {
		case "id", "writer", "base", "kind", "expires", "before":
		default:
			t.Errorf("unused broker field %s", k)
		}
	}
	if !bytes.Equal(audit(), before) {
		t.Error("access check mutated the review journal")
	}
	result := call(r.Writer, "POST", review+"/propose", `{"base":1,"after":{"kind":"note","text":"new"}}`, 200)
	if result["digest"] == nil || result["before"] != nil || result["after"] != nil || result["path"] != nil {
		t.Error("unexpected proposal acknowledgement")
	}
	call(r.Writer, "GET", review+"/access", "", 409)
	if data := call(r.Writer, "GET", review, "", 200); data["before"] != nil || data["after"] != nil {
		t.Error("spent review released its target")
	}
	if d, err := s.GetDoc(owner.m.ID, r.Path); err != nil || d.V != 1 {
		t.Error("check or proposal changed live content")
	}
	if err := s.review(owner, &r, "revoke", 0, nil, ""); err != nil {
		t.Fatal(err)
	}
	call("one", "GET", review+"/access", "", 404)

	stale := reviewRecord{ID: newID(), Writer: "one", Reviewer: "reader", Kind: "doc", Path: "shapes/plan"}
	if err := s.review(owner, &stale, "open", 0, nil, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := s.PutDoc(owner.m.ID, stale.Path, json.RawMessage(`{"kind":"note","text":"human"}`), 1, false, owner.login, nil); err != nil {
		t.Fatal(err)
	}
	target := artifact + "/reviews/" + stale.ID
	call("one", "GET", target+"/access", "", 409)
	call("one", "GET", target, "", 409)
	call("one", "POST", target+"/propose", `{"base":1,"after":2}`, 409)
	if _, err := s.Update(owner.m.ID, owner.login, func(m *Meta) { m.GrantVersion++ }); err != nil {
		t.Fatal(err)
	}
	call("one", "GET", target+"/access", "", 410)
}

func TestBrokerMarkerFailsClosed(t *testing.T) {
	marker := "X-Canvi-Review-Broker"
	for _, tc := range []struct {
		dev        string
		markers    []string
		additional string
	}{
		{"dev", []string{"1"}, ""}, {"", []string{"1", "1"}, ""}, {"", []string{"0"}, ""},
		{"", []string{"1"}, "X-Dev-User"}, {"", []string{"1"}, "X-Canvi-Dev-Only"},
	} {
		sv := &Server{url: "https://canvi.test", dev: tc.dev}
		req := httptest.NewRequest("GET", sv.url+"/api/me", nil)
		req.Header.Set("Tailscale-User-Login", "one")
		for _, v := range tc.markers {
			req.Header.Add(marker, v)
		}
		if tc.additional != "" {
			req.Header.Set(tc.additional, "1")
		}
		w := httptest.NewRecorder()
		sv.Handler().ServeHTTP(w, req)
		if w.Code != 403 || w.Header().Get(marker) != "" {
			t.Errorf("expected refusal for %#v, got %d", tc, w.Code)
		}
	}
}
