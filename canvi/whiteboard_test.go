package main

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func TestStrokeLimits(t *testing.T) {
	stroke := func(points string) json.RawMessage {
		return json.RawMessage(`{"kind":"stroke","points":[` + points + `]}`)
	}
	for _, bad := range []string{"", "[1]", "[1,2,3]", "[null,0]", "[1e7,0]", "[0,1e500]", strings.Repeat("[0,0],", 256) + "[0,0]"} {
		if err := checkStroke(stroke(bad)); !errors.Is(err, errInvalid) {
			t.Errorf("accepted invalid points %q", bad)
		}
	}
	full := stroke(strings.Repeat("[0,0],", 255) + "[-1000000,1000000]")
	if err := checkStroke(full); err != nil {
		t.Fatal(err)
	}
	big := json.RawMessage(`{"kind":"stroke","points":[[0,0]],"text":"` + strings.Repeat("x", 12<<10) + `"}`)
	if err := checkStroke(big); !errors.Is(err, errInvalid) {
		t.Fatal("accepted oversized stroke")
	}
	if err := checkStroke(json.RawMessage(`{"kind":"note","points":[]}`)); err != nil {
		t.Fatal(err)
	}
}

func TestConnectorOutline(t *testing.T) {
	from := "a  b" + strings.Repeat("x", 196)
	data, _ := json.Marshal(map[string]string{"kind": "arrow", "from": from, "to": "b", "text": "  reads  "})
	var o summaryObject
	o.describeShape(data)
	if o.From != from || o.To != "b" || o.Excerpt != "reads" || o.Shape != "arrow" {
		t.Fatalf("lost connector identity: %+v", o)
	}
}
