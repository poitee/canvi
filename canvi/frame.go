package main

import "time"

func (sv *Server) frameURL(id string, pin int) string {
	return "/c/" + sv.st.Sign(id, pin, 24*time.Hour) + "/index.html"
}

// Each frame pins its files and capabilities to the same revision.
// The file handler still checks access on every read.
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
