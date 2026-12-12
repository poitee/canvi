package main

import (
	"bytes"
	"encoding/json"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Store clips outside the document tree. Only the anchored text comment
// travels through the event feed, search, and existing agent delivery.
type voiceClip struct {
	MIME    string  `json:"mime"`
	Data    []byte  `json:"data"`
	Seconds float64 `json:"seconds"`
	By      string  `json:"by"`
}

type commentAnchor struct {
	Kind     string      `json:"kind"`
	Object   string      `json:"object"`
	Text     string      `json:"text"`
	Revision int         `json:"revision"`
	Points   [][]float64 `json:"points"`
	Voice    string      `json:"voice"`
}

func (a commentAnchor) valid() bool {
	if a.Kind != "pin" && a.Kind != "highlight" || len(a.Points) < 1 || len(a.Points) > 256 || len(a.Object) > 1024 || len(a.Text) > 480 {
		return false
	}
	for _, point := range a.Points {
		if len(point) != 2 || math.Abs(point[0]) > 10000 || math.Abs(point[1]) > 10000 {
			return false
		}
	}
	return true
}

func (v voiceClip) valid() bool {
	if v.Seconds <= 0 || v.Seconds > 60 || len(v.Data) < 16 || len(v.Data) > 2<<20 {
		return false
	}
	switch v.MIME {
	case "audio/webm":
		return bytes.HasPrefix(v.Data, []byte{0x1a, 0x45, 0xdf, 0xa3})
	case "audio/ogg":
		return bytes.HasPrefix(v.Data, []byte("OggS"))
	case "audio/mp4":
		return string(v.Data[4:8]) == "ftyp"
	}
	return false
}

func (s *Store) voicePath(id, tid string) string {
	return filepath.Join(s.adir(id), "voice", tid+".json")
}

func (sv *Server) attachVoice(w http.ResponseWriter, r *http.Request, c *ctx) {
	var in struct {
		Anchor  commentAnchor
		Clip    voiceClip
		Caption string
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 3<<20)).Decode(&in) != nil ||
		!in.Anchor.valid() || !in.Clip.valid() || len(in.Caption) > 2048 {
		fail(w, 400, "expected an anchor and an audio recording up to 60 seconds and 2 MiB")
		return
	}
	in.Clip.By = c.login
	if strings.TrimSpace(in.Caption) == "" {
		in.Caption = "Voice annotation"
	}
	s := sv.st
	s.mu.Lock()
	defer s.mu.Unlock()
	m, err := s.Meta(c.m.ID)
	if err != nil || role(m, c.login) < rank["comment"] || m.GrantVersion != c.m.GrantVersion {
		fail(w, 404, "not found")
		return
	}
	if m.Head != in.Anchor.Revision {
		fail(w, 409, "place a new pin on the latest version")
		return
	}
	if m.Type == "whiteboard" && strings.HasPrefix(in.Anchor.Object, "@") {
		id := strings.TrimPrefix(in.Anchor.Object, "@")
		if !segRe.MatchString(id) {
			fail(w, 400, "invalid board object")
			return
		}
		if _, err := s.GetDoc(m.ID, "shapes/"+id); err != nil {
			fail(w, 409, "the selected object is no longer available")
			return
		}
	}
	tid := newID()
	in.Anchor.Voice = tid
	data, _ := json.Marshal(map[string]any{"anchor": in.Anchor, "msgs": []message{{By: c.login, Text: in.Caption, Time: time.Now().UTC()}}, "resolved": false})
	path := s.voicePath(m.ID, tid)
	if err := writeJSON(path, in.Clip); err != nil {
		failErr(w, err)
		return
	}
	d, err := s.putDocLocked(m.ID, "_comments/"+tid, data, 0, false, c.login, nil)
	if err != nil {
		os.Remove(path)
		failErr(w, err)
		return
	}
	ok(w, d)
}

func (sv *Server) voice(w http.ResponseWriter, r *http.Request, c *ctx) {
	tid := r.PathValue("tid")
	if !nameRe.MatchString(tid) {
		fail(w, 404, "not found")
		return
	}
	s := sv.st
	s.mu.Lock()
	m, err := s.Meta(c.m.ID)
	var clip voiceClip
	if err == nil && role(m, c.login) > 0 {
		var t thread
		doc, e := s.GetDoc(m.ID, "_comments/"+tid)
		if e != nil || json.Unmarshal(doc.Data, &t) != nil || t.Anchor["voice"] != tid {
			err = errNotFound
		} else {
			path := s.voicePath(m.ID, tid)
			err = readJSON(path, &clip)
			if err == nil && r.Method == "DELETE" {
				if c.login != m.Owner && c.login != clip.By {
					err = errNotFound
				} else {
					err = os.Remove(path)
				}
				clip = voiceClip{}
			}
		}
	} else {
		err = errNotFound
	}
	s.mu.Unlock()
	if err != nil {
		fail(w, 404, "recording unavailable")
		return
	}
	ok(w, clip)
}
