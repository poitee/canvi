package main

import (
	"encoding/json"
	"html/template"
	"net/http"
	"net/url"
	"strconv"
	"time"
)

var previewPage = template.Must(template.ParseFS(assets, "templates/preview.html"))

// Preview links carry no authority. Each request resolves the visitor's access
// and pins the frame's files and capabilities to one revision.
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
	q, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		http.Error(w, "Choose a single positive version.", http.StatusBadRequest)
		return
	}
	n := m.Head
	if q.Has("v") {
		raw := q.Get("v")
		n, err = strconv.Atoi(raw)
		if err != nil || n < 1 || len(q["v"]) != 1 || strconv.Itoa(n) != raw {
			http.Error(w, "Choose a single positive version.", http.StatusBadRequest)
			return
		}
		if n > m.Head {
			http.Error(w, "No page at this version.", http.StatusNotFound)
			return
		}
	}
	files, caps, err := sv.st.Files(m.ID, n)
	if _, ok := files["index.html"]; err != nil || !ok {
		http.Error(w, "No page at this version.", http.StatusNotFound)
		return
	}
	h.Set("Content-Type", "text/html; charset=utf-8")
	if r.Method == http.MethodHead {
		return
	}
	if caps == nil {
		caps = []string{}
	}
	data, _ := json.Marshal(map[string]any{
		"id": m.ID, "login": login, "src": "/c/" + sv.st.Sign(m.ID, n, 24*time.Hour) + "/index.html", "v": n, "caps": caps, "files": files,
	})
	if err := previewPage.Execute(w, struct {
		Title, ID, Data string
		Version         int
	}{m.Title, m.ID, string(data), n}); err != nil {
		panic(http.ErrAbortHandler)
	}
}
