package main

// Static-site export. Plain pages export byte for byte; documents and sheets
// become read-only sites with their current content, without exposing the
// Canvi API or requiring a server when opened from another host.

import (
	"archive/zip"
	"encoding/json"
	"fmt"
	"html"
	"net/http"
	"os"
	"sort"
	"strings"
	"time"
)

func (sv *Server) siteZip(w http.ResponseWriter, r *http.Request, c *ctx) {
	n, valid := sv.pick(w, c, r)
	if !valid {
		return
	}
	files, _, err := sv.st.Files(c.m.ID, n)
	if err != nil {
		failErr(w, err)
		return
	}
	if c.m.Type != "" && c.m.Type != "page" && c.m.Type != "doc" && c.m.Type != "sheet" {
		fail(w, 400, "static export supports pages, documents and sheets; save this kind as PNG or PDF")
		return
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="canvi-%s-v%d.zip"`, c.m.ID, n))
	z := zip.NewWriter(w)
	defer z.Close()
	z.SetComment(fmt.Sprintf("%s version %d, exported from %s/a/%s", c.m.Title, n, sv.url, c.m.ID))
	addBytes := func(name string, data []byte) error {
		if _, ok := safePath(name); !ok {
			return fmt.Errorf("unsafe export path %s", name)
		}
		f, err := z.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Deflate, Modified: time.Now().UTC()})
		if err == nil {
			_, err = f.Write(data)
		}
		return err
	}
	addFile := func(name string, f File) error {
		b, err := os.ReadFile(sv.st.BlobPath(f.Hash))
		if err != nil {
			return err
		}
		return addBytes(name, b)
	}
	if c.m.Type == "" || c.m.Type == "page" {
		for name, f := range files {
			if err := addFile(name, f); err != nil {
				failErr(w, err)
				return
			}
		}
		return
	}
	// Static assets shared by the typed exports.
	kit, _ := assets.ReadFile("web/kit.css")
	font, _ := assets.ReadFile("web/hanken.woff2")
	kit = []byte(strings.ReplaceAll(string(kit), "/_/hanken.woff2", "hanken.woff2"))
	for name, data := range map[string][]byte{"site.css": kit, "hanken.woff2": font} {
		if err := addBytes(name, data); err != nil {
			failErr(w, err)
			return
		}
	}
	for name, f := range files {
		if strings.HasPrefix(name, "project/") && name != "project/doc.html" {
			if err := addFile(name, f); err != nil {
				failErr(w, err)
				return
			}
		}
	}
	switch c.m.Type {
	case "doc":
		fragment := ""
		if f, ok := files["project/doc.html"]; ok {
			b, _ := os.ReadFile(sv.st.BlobPath(f.Hash))
			fragment = string(b)
		}
		page := strings.NewReplacer("{{TITLE}}", html.EscapeString(c.m.Title), "{{BODY}}", fragment, "{{SOURCE}}", html.EscapeString(sv.url+"/a/"+c.m.ID)).Replace(docStatic)
		_ = addBytes("index.html", []byte(page))
		_ = addBytes("embed.js", []byte(embedStatic))
	case "sheet":
		type Row struct {
			ID   string          `json:"id"`
			Data json.RawMessage `json:"data"`
		}
		state := map[string]any{"title": c.m.Title, "source": sv.url + "/a/" + c.m.ID}
		if meta, err := sv.st.GetDoc(c.m.ID, "meta/sheet"); err == nil {
			state["meta"] = meta.Data
		}
		rows := []Row{}
		for _, d := range sv.st.ListDocs(c.m.ID, "rows") {
			rows = append(rows, Row{d.ID, d.Data})
		}
		position := func(row Row) float64 {
			var v struct {
				Pos float64 `json:"pos"`
			}
			_ = json.Unmarshal(row.Data, &v)
			return v.Pos
		}
		sort.Slice(rows, func(i, j int) bool {
			pi, pj := position(rows[i]), position(rows[j])
			if pi == pj {
				return rows[i].ID < rows[j].ID
			}
			return pi < pj
		})
		state["rows"] = rows
		data, _ := json.Marshal(state)
		_ = addBytes("data.js", append([]byte("window.CANVI_STATIC="), append(data, '\n')...))
		app, _ := assets.ReadFile("types/sheet/app.js")
		_ = addBytes("app.js", app)
		_ = addBytes("index.html", []byte(strings.NewReplacer("{{TITLE}}", html.EscapeString(c.m.Title), "{{SOURCE}}", html.EscapeString(sv.url+"/a/"+c.m.ID)).Replace(sheetStatic)))
	}
}

const docStatic = `<!doctype html><html lang="en" class="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{{TITLE}}</title><base href="project/"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self' data:; media-src 'self' data:; frame-src https://www.youtube-nocookie.com https://player.vimeo.com; font-src 'self'; connect-src 'none'; form-action 'none'; base-uri 'self'"><link rel="stylesheet" href="../site.css"><style>body{background:var(--ground)}.doc{max-width:760px;min-height:80vh;margin:24px auto;padding:56px 64px;background:var(--bg);border:1px solid var(--line);border-radius:4px;overflow-wrap:anywhere;font-size:16px;line-height:1.65}.doc h1{font-size:2em;line-height:1.15;margin:.2em 0 .5em}.doc h2{font-size:1.4em}.doc p{margin:0 0 .9em}.doc img,.doc video{display:block;max-width:100%;height:auto}.doc figure{margin:1.5em 0}.doc figcaption{margin-top:.5em;color:var(--muted);font-size:13px}.doc ul,.doc ol{padding-left:26px}.doc table{border-collapse:collapse}.doc td,.doc th{border:1px solid var(--line);padding:6px 10px;text-align:left}.doc blockquote{padding-left:16px;border-left:3px solid var(--line);color:var(--muted)}.doc pre{padding:12px;overflow:auto;background:var(--surface)}.embed-button{position:relative;display:grid;place-items:center;width:100%;aspect-ratio:16/9;border:1px solid var(--line);border-radius:6px;background:var(--surface);color:var(--text);cursor:pointer}.embed-button span{display:block;font-size:12px;color:var(--muted);margin-top:6px}.source{max-width:760px;margin:24px auto;font-size:12px;color:var(--muted)}.source a{color:inherit}@media(max-width:720px){.doc{margin:0;padding:24px 18px;border:0}}</style></head><body><article class="doc" id="doc">{{BODY}}</article><p class="source">Read-only export · <a href="{{SOURCE}}">Open the live document in Canvi</a></p><script src="../embed.js"></script></body></html>`

const embedStatic = `document.querySelectorAll('[data-embed]').forEach(el=>{const button=el.querySelector('.embed-button');if(!button)return;button.addEventListener('click',()=>{const id=el.dataset.id||'';if(!/^[A-Za-z0-9_-]{6,20}$|^[0-9]{6,12}$/.test(id))return;const frame=document.createElement('iframe');frame.src=el.dataset.embed==='vimeo'?'https://player.vimeo.com/video/'+id:'https://www.youtube-nocookie.com/embed/'+id+'?autoplay=1';frame.allow='accelerometer; autoplay; encrypted-media; picture-in-picture';frame.allowFullscreen=true;frame.title=el.dataset.embed==='vimeo'?'Vimeo video':'YouTube video';frame.style.cssText='width:100%;aspect-ratio:16/9;border:0';el.replaceChildren(frame);},{once:true})})`

const sheetStatic = `<!doctype html><html lang="en" class="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{{TITLE}}</title><link rel="stylesheet" href="site.css"><style>#note{display:flex;gap:12px;align-items:center;padding:10px 14px;border-bottom:1px solid var(--line);color:var(--muted);font-size:12px}#note a{color:var(--text)}#bar{display:none}th,td{border:1px solid var(--line);padding:5px 9px;min-width:110px;height:30px;text-align:left;white-space:pre}th{background:var(--surface);font-weight:600}td.num{text-align:right;font-variant-numeric:tabular-nums}td.err{color:var(--red)}</style></head><body><div id="note"><b>{{TITLE}}</b><span>Read-only export</span><a href="{{SOURCE}}">Open the live sheet in Canvi</a><button id="csv">Download CSV</button></div><table id="sheet"></table><div hidden><span id="hint"></span><button id="row"></button></div><script src="data.js"></script><script src="app.js"></script></body></html>`
