package main

import (
	"encoding/json"
	"fmt"
	"math"
	"strings"
)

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

func boardShape(m *Meta, path string) bool {
	return m.Type == "whiteboard" && strings.HasPrefix(path, "shapes/") && strings.Count(path, "/") == 1
}
