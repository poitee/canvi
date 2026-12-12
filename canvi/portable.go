package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strings"
)

const portableLimit = 4 << 20

// A portable copy is an allowlisted projection of the current content. It
// contains no folder, grant, file manifest, history or system collections.
type portableCopy struct {
	Format   string   `json:"format"`
	Content  string   `json:"content"`
	Warnings []string `json:"warnings"`
	Digest   string   `json:"digest,omitempty"`
}

func (p portableCopy) digest(id string) string {
	p.Digest = ""
	b, _ := json.Marshal(p)
	return fmt.Sprintf("%x", sha256.Sum256(append([]byte(id+"\x00"), b...)))
}

// A last check on the actual selected values, before returning any preview.
// Arbitrary prose still needs human review.
var credential = regexp.MustCompile(`(?i)` +
	`-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|\bbearer\s+\S+|` +
	`\b(?:gh[pousr]_|github_pat_|sk-(?:proj-)?|xox[baprs]-|AKIA|ASIA|AIza)[a-z0-9_-]{12,}|` +
	`\beyJ[\w-]+\.eyJ[\w-]+\.[\w-]+|[a-z][a-z0-9+.-]*://[^\s/]+:[^\s/]+@|` +
	`\b(?:[a-z0-9_]*[_-])?(?:passw(?:or)?d|access[_ -]?key|api[_ -]?key|secret|token|private[_ -]?key|authorization|signature|credential|client[_ -]?secret)\\?["']?\s*[:=]\s*\S`)

func (sv *Server) portable(w http.ResponseWriter, r *http.Request, c *ctx) {
	p, err := sv.st.portableCopy(c)
	if err != nil {
		failErr(w, err)
		return
	}
	p.Digest = p.digest(c.m.ID)
	ok(w, p)
}

func (s *Store) portableCopy(c *ctx) (portableCopy, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	var p portableCopy
	m, err := s.Meta(c.m.ID)
	if err != nil || role(m, c.login) == 0 {
		return p, errNotFound
	}
	switch m.Type {
	case "doc":
		p.Format = "md"
		v, err := s.Version(m.ID, m.Head)
		if err != nil {
			return p, err
		}
		f, ok := v.Files["project/doc.html"]
		if !ok {
			return p, fmt.Errorf("%w: document has no saved text", errInvalid)
		}
		if f.Size > portableLimit {
			return p, fmt.Errorf("%w: document exceeds 4 MiB", errInvalid)
		}
		b, err := os.ReadFile(s.BlobPath(f.Hash))
		if err != nil {
			return p, err
		}
		p.Content, err = markdown(b)
		if err != nil {
			return p, err
		}
		p.Warnings = []string{"Rich formatting and tables become text. Link destinations, embeds and attachments are omitted."}
	case "whiteboard", "sheet":
		coll := "shapes"
		if m.Type == "sheet" {
			coll = "rows"
		}
		var docs []*Doc
		size := 0
		for d, err := range s.docs(m.ID, coll) {
			if err != nil {
				return p, fmt.Errorf("%w: unreadable collection, export stopped", errInvalid)
			}
			size += len(d.Data)
			if size > portableLimit || len(docs) >= 10000 {
				return p, fmt.Errorf("%w: collection exceeds 4 MiB or 10,000 objects", errInvalid)
			}
			docs = append(docs, d)
		}
		var value any
		if m.Type == "whiteboard" {
			p.Format = "canvas"
			value, p.Warnings = canvas(docs)
		} else {
			p.Format = "json"
			value, err = s.sheetCopy(m.ID, docs)
			if err != nil {
				return p, err
			}
			p.Warnings = []string{"Only named columns, row IDs and cell values are included. Formulas stay as text. Styles are omitted."}
		}
		b, err := json.MarshalIndent(value, "", "  ")
		if err != nil {
			return p, err
		}
		p.Content = string(b) + "\n"
	default:
		return p, fmt.Errorf("%w: portable copies support documents, sheets and whiteboards", errInvalid)
	}
	if len(p.Content) > portableLimit {
		return p, fmt.Errorf("%w: portable copy exceeds 4 MiB", errInvalid)
	}
	if credential.MatchString(p.Content) {
		return p, fmt.Errorf("%w: possible credential in selected content, export blocked", errInvalid)
	}
	return p, nil
}

// JSON Canvas 1.0 renders groups behind text. Edges can only reference
// exported nodes, even when their documents sort before their endpoints.
func canvas(docs []*Doc) (any, []string) {
	type edge struct {
		ID    string `json:"id"`
		From  string `json:"fromNode"`
		To    string `json:"toNode"`
		Label string `json:"label,omitempty"`
	}
	type node map[string]any
	groups, nodes := []node{}, []node{}
	edges := []edge{}
	seen := map[string]bool{}
	colors := map[string]string{"yellow": "#fde68a", "pink": "#fbcfe8", "blue": "#bfdbfe", "green": "#bbf7d0", "gray": "#e7e5e4", "white": "#ffffff"}
	var ink, unknown, broken int
	for _, d := range docs {
		// The editor treats keys as case-sensitive. Avoid decoding unrelated
		// attributes such as TEXT into the visible text field.
		var fields map[string]json.RawMessage
		if json.Unmarshal(d.Data, &fields) != nil {
			unknown++
			continue
		}
		var kind, text, fill, from, to string
		var x, y, width, height float64
		field := func(key string, dest any) bool {
			v, ok := fields[key]
			return !ok || json.Unmarshal(v, dest) == nil
		}
		if !field("kind", &kind) || !field("text", &text) || !field("fill", &fill) ||
			!field("from", &from) || !field("to", &to) || !field("x", &x) || !field("y", &y) ||
			!field("w", &width) || !field("h", &height) {
			unknown++
			continue
		}
		switch kind {
		case "arrow":
			edges = append(edges, edge{d.ID, from, to, text})
			continue
		case "stroke":
			ink++
			continue
		case "box", "note", "text", "frame":
		default:
			unknown++
			continue
		}
		if math.Abs(x) > 1e7 || math.Abs(y) > 1e7 || width > 1e7 || height > 1e7 || width < 0 || height < 0 {
			unknown++
			continue
		}
		w, h := int(math.Round(width)), int(math.Round(height))
		if w == 0 {
			w = 180
		}
		if h == 0 {
			h = 100
		}
		n := node{"id": d.ID, "x": int(math.Round(x)), "y": int(math.Round(y)), "width": w, "height": h}
		seen[d.ID] = true
		if kind == "frame" {
			n["type"], n["label"] = "group", text
			groups = append(groups, n)
		} else {
			n["type"], n["text"] = "text", text
			if color := colors[fill]; color != "" {
				n["color"] = color
			}
			nodes = append(nodes, n)
		}
	}
	edges = slices.DeleteFunc(edges, func(e edge) bool {
		if seen[e.From] && seen[e.To] {
			return false
		}
		broken++
		return true
	})
	warnings := []string{"Boxes, notes and headings become text nodes. Frames become groups. Automatic dimensions are approximate."}
	for _, loss := range []struct {
		count  int
		reason string
	}{{ink, "freehand strokes"}, {unknown, "unknown or invalid shapes"}, {broken, "connectors with missing endpoints"}} {
		if loss.count != 0 {
			warnings = append(warnings, fmt.Sprintf("Omitted %s (%d).", loss.reason, loss.count))
		}
	}
	return map[string]any{"nodes": append(groups, nodes...), "edges": edges}, warnings
}

func (s *Store) columns(id string) ([]string, error) {
	meta, err := s.GetDoc(id, "meta/sheet")
	if err == errNotFound {
		return []string{"A", "B", "C"}, nil
	}
	if err != nil {
		return nil, err
	}
	var spec map[string]json.RawMessage
	var cols []string
	if json.Unmarshal(meta.Data, &spec) != nil || json.Unmarshal(spec["cols"], &cols) != nil || len(cols) == 0 || len(cols) > 26 {
		return nil, fmt.Errorf("%w: invalid sheet columns", errInvalid)
	}
	return cols, nil
}

func (s *Store) sheetCopy(id string, docs []*Doc) (any, error) {
	cols, err := s.columns(id)
	if err != nil {
		return nil, err
	}
	type row struct {
		ID    string `json:"id"`
		Cells []any  `json:"cells"`
		pos   float64
	}
	rows := []row{}
	for _, col := range cols {
		if credential.MatchString(col + "=value") {
			return nil, fmt.Errorf("%w: possible credential column, export blocked", errInvalid)
		}
	}
	for _, d := range docs {
		var fields map[string]any
		if json.Unmarshal(d.Data, &fields) != nil || fields == nil {
			return nil, fmt.Errorf("%w: invalid sheet row", errInvalid)
		}
		pos, _ := fields["pos"].(float64)
		r := row{ID: d.ID, pos: pos, Cells: make([]any, len(cols))}
		for i := range cols {
			v := fields[string(rune('a'+i))]
			switch v.(type) {
			case nil, string, float64, bool:
				r.Cells[i] = v
			default:
				return nil, fmt.Errorf("%w: unsupported nested cell value", errInvalid)
			}
		}
		rows = append(rows, r)
	}
	slices.SortStableFunc(rows, func(a, b row) int {
		if a.pos < b.pos {
			return -1
		}
		if a.pos > b.pos {
			return 1
		}
		return strings.Compare(a.ID, b.ID)
	})
	return map[string]any{"columns": cols, "rows": rows}, nil
}
