package main

import (
	"encoding/json"
	"fmt"
	"math"
	"strings"
)

// Strokes are single shape documents. Bound their cost for every writer,
// including the CLI, partial updates and accepted proposals.
func checkStroke(data json.RawMessage) error {
	var fields map[string]json.RawMessage
	var kind string
	if json.Unmarshal(data, &fields) != nil || json.Unmarshal(fields["kind"], &kind) != nil || kind != "stroke" {
		return nil
	}
	bad := fmt.Errorf("%w: a stroke needs 1–256 finite coordinate pairs and at most 12 KiB", errInvalid)
	if len(data) > 12<<10 {
		return bad
	}
	var points []any
	if json.Unmarshal(fields["points"], &points) != nil || len(points) < 1 || len(points) > 256 {
		return bad
	}
	for _, p := range points {
		pair, ok := p.([]any)
		if !ok || len(pair) != 2 {
			return bad
		}
		for _, coord := range pair {
			if n, ok := coord.(float64); !ok || math.Abs(n) > 1e6 {
				return bad
			}
		}
	}
	return nil
}

// A compact outline for readers that don't need every vertex. An omitted
// height is sized to the text by the editor.
func (o *summaryObject) describeShape(data json.RawMessage) {
	var s struct {
		Kind, Text, From, To string
		X, Y, W, H           float64
		Points               json.RawMessage
	}
	if json.Unmarshal(data, &s) != nil {
		return
	}
	switch s.Kind {
	case "arrow":
		// Endpoint IDs can contain repeated spaces and exceed the text limit.
		if segRe.MatchString(s.From) {
			o.From = s.From
		}
		if segRe.MatchString(s.To) {
			o.To = s.To
		}
	case "stroke", "frame", "note", "box", "text":
		o.Bounds = []float64{s.X, s.Y, s.W, s.H}
		if s.Kind == "stroke" && len(s.Points) <= 12<<10 {
			var points []json.RawMessage
			if json.Unmarshal(s.Points, &points) == nil {
				o.PointCount = len(points)
			}
		}
	default:
		return
	}
	o.Shape, o.Excerpt = s.Kind, excerpt(s.Text)
}

func boardShape(m *Meta, path string) bool {
	return m.Type == "whiteboard" && strings.HasPrefix(path, "shapes/") && strings.Count(path, "/") == 1
}
