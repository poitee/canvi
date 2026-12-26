package main

import (
	"encoding/json"
	"html/template"
	"net/http"
)

var previewPage = template.Must(template.ParseFS(assets, "templates/preview.html"))

// Both the grid and the standalone tab show one revision with its declared
// capabilities. The file handler still checks access each time it is read.
type previewFrame struct {
	Src  string   `json:"src"`
	V    int      `json:"v"`
	Caps []string `json:"caps"`
}

func (sv *Server) previewFrame(id string, n int) *previewFrame {
	if n == 0 {
		return nil
	}
	files, caps, err := sv.st.Files(id, n)
	if _, ok := files["index.html"]; err != nil || !ok {
		return nil
	}
	return &previewFrame{sv.frameURL(id, n), n, caps}
}

// A preview URL conveys no authority. Resolve it for this visitor on every
// navigation, then keep the frame and its file reads on the same revision.
func (sv *Server) preview(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("Cache-Control", "no-store")
	h.Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data:; frame-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
	login := sv.who(r)
	m, err := sv.st.Meta(r.PathValue("id"))
	if err != nil || login == "" || role(m, login) == 0 {
		http.Error(w, "Nothing here, or it is not shared with you.", http.StatusNotFound)
		return
	}
	n, err := requestedVersion(r, m.Head)
	if err == errInvalid {
		http.Error(w, "Choose a single positive version.", http.StatusBadRequest)
		return
	}
	if err != nil {
		http.Error(w, "No page to preview at this version.", http.StatusNotFound)
		return
	}
	frame := sv.previewFrame(m.ID, n)
	if frame == nil {
		http.Error(w, "No page to preview at this version.", http.StatusNotFound)
		return
	}
	h.Set("Content-Type", "text/html; charset=utf-8")
	if r.Method == http.MethodHead {
		return
	}
	data, _ := json.Marshal(frame)
	if err := previewPage.Execute(w, struct {
		ID, Title, Login, Data string
		Version                int
	}{m.ID, m.Title, login, string(data), n}); err != nil {
		panic(http.ErrAbortHandler)
	}
}
