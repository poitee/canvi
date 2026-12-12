package main

import (
	"bytes"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
)

// Walk saved content, never render it. Only link targets and text are
// candidates for references. Attributes never enter a Markdown export.
func walkProse(raw []byte, visit func(tag, text string)) error {
	d := xml.NewDecoder(bytes.NewReader(raw))
	d.Strict, d.AutoClose, d.Entity = false, xml.HTMLAutoClose, xml.HTMLEntity
	for {
		token, err := d.Token()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		switch t := token.(type) {
		case xml.CharData:
			visit("", string(t))
		case xml.StartElement:
			name := strings.ToLower(t.Name.Local)
			skip := name == "script" || name == "style" || name == "template" || name == "iframe" || name == "head"
			var href string
			for _, a := range t.Attr {
				switch strings.ToLower(a.Name.Local) {
				case "hidden":
					skip = true
				case "href":
					href = a.Value
				}
			}
			if skip {
				if err := d.Skip(); err != nil {
					return err
				}
				continue
			}
			visit(name, href)
		case xml.EndElement:
			visit("/"+strings.ToLower(t.Name.Local), "")
		}
	}
}

func markdown(raw []byte) (string, error) {
	var out strings.Builder
	escape := strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", "\\", "\\\\", "[", "\\[", "]", "\\]", "*", "\\*", "`", "\\`")
	err := walkProse(raw, func(tag, text string) {
		switch tag {
		case "":
			out.WriteString(escape.Replace(text))
		case "h1", "h2", "h3", "h4", "h5", "h6":
			out.WriteString("\n" + strings.Repeat("#", int(tag[1]-'0')) + " ")
		case "li":
			out.WriteString("\n- ")
		case "blockquote":
			out.WriteString("\n> ")
		case "p", "div", "br", "tr", "pre", "figcaption", "/ul", "/ol":
			out.WriteByte('\n')
		case "/p", "/h1", "/h2", "/h3", "/h4", "/h5", "/h6", "/blockquote", "/pre":
			out.WriteByte('\n')
		case "/td", "/th":
			out.WriteByte(' ')
		}
	})
	if err != nil {
		return "", fmt.Errorf("%w: cannot safely convert this document", errInvalid)
	}
	result := strings.TrimSpace(out.String())
	if result == "" {
		return "", fmt.Errorf("%w: document has no exportable text", errInvalid)
	}
	return result + "\n", nil
}

type backlink struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

// Backlinks are looked up on demand. Do not reuse search text here: it
// loses href attributes and includes arbitrary application documents.
func (sv *Server) backlinks(w http.ResponseWriter, r *http.Request, c *ctx) {
	offset, _ := strconv.Atoi(r.URL.Query().Get("offset"))
	offset = max(0, offset)
	match := regexp.MustCompile(`(?:^|[[:space:](\[<"'])(?:` + regexp.QuoteMeta(strings.TrimRight(sv.url, "/")) + `)?/a/` + regexp.QuoteMeta(c.m.ID) + `(?:$|[?#[:space:])\]>"']|[.,;:!](?:$|[[:space:]]))`)
	items := []backlink{}
	more, partial := false, false
	for _, m := range sv.st.List() {
		if r.Context().Err() != nil {
			return
		}
		if m.ID == c.m.ID || m.Archived || role(m, c.login) == 0 || m.Type == "type" {
			continue
		}
		found, incomplete := sv.st.references(m, match)
		partial = partial || incomplete
		if !found {
			continue
		}
		// Access or the source version may have changed during a large scan.
		now, err := sv.st.Meta(m.ID)
		if err != nil || role(now, c.login) == 0 || now.Archived || now.Head != m.Head {
			continue
		}
		if offset > 0 {
			offset--
			continue
		}
		if len(items) == 50 {
			more = true
			break
		}
		items = append(items, backlink{m.ID, excerpt(now.Title)})
	}
	target, err := sv.st.Meta(c.m.ID)
	if err != nil || role(target, c.login) == 0 {
		fail(w, 404, "not found")
		return
	}
	ok(w, map[string]any{"items": items, "more": more, "partial": partial})
}

func (s *Store) references(m *Meta, match *regexp.Regexp) (found, partial bool) {
	remaining := portableLimit
	if m.Type == "whiteboard" || m.Type == "sheet" {
		coll := "shapes"
		var cols []string
		if m.Type == "sheet" {
			coll = "rows"
			var err error
			cols, err = s.columns(m.ID)
			if err != nil {
				return false, true
			}
			for _, col := range cols {
				if match.MatchString(col) {
					return true, false
				}
			}
		}
		for d, err := range s.docs(m.ID, coll) {
			if err != nil {
				partial = true
				continue
			}
			remaining -= len(d.Data)
			if remaining < 0 {
				return false, true
			}
			var fields map[string]any
			if json.Unmarshal(d.Data, &fields) != nil {
				partial = true
				continue
			}
			if coll == "shapes" {
				switch fields["kind"] {
				case "text", "note", "box", "frame", "arrow":
					if text, _ := fields["text"].(string); match.MatchString(text) {
						return true, partial
					}
				}
				continue
			}
			for i := range cols {
				if text, _ := fields[string(rune('a'+i))].(string); match.MatchString(text) {
					return true, partial
				}
			}
		}
		return found, partial
	}
	if m.Head == 0 {
		return false, false
	}
	v, err := s.Version(m.ID, m.Head)
	if err != nil {
		return false, true
	}
	for path, f := range v.Files {
		switch m.Type {
		case "":
			if path != "index.html" {
				continue
			}
		case "doc":
			if path != "project/doc.html" {
				continue
			}
		case "design", "slides":
			if !strings.HasPrefix(path, "project/") || !strings.HasSuffix(path, ".html") {
				continue
			}
		default:
			continue
		}
		remaining -= int(f.Size)
		if remaining < 0 {
			partial = true
			continue
		}
		raw, err := os.ReadFile(s.BlobPath(f.Hash))
		if err != nil {
			partial = true
			continue
		}
		err = walkProse(raw, func(tag, text string) {
			if (tag == "" || tag == "a") && match.MatchString(text) {
				found = true
			}
		})
		if err != nil {
			partial = true
		}
		if found {
			break
		}
	}
	return found, partial
}
