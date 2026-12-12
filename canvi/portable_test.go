package main

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestPortableCredentials(t *testing.T) {
	for _, sample := range []string{
		"Bearer example", "token=example", "API_KEY: example", "client-secret = example",
		"password=example", "https://example:example@localhost",
		"-----BEGIN OPENSSH PRIVATE KEY-----", "github_pat_" + strings.Repeat("x", 20),
		`{"secret":"example"}`,
	} {
		quoted, _ := json.Marshal(sample)
		if !credential.MatchString(sample) || !credential.Match(quoted) {
			t.Error("missed a synthetic credential pattern")
		}
	}
	if credential.MatchString("Track API usage. Verify the password reset flow.") {
		t.Error("ordinary prose blocked")
	}
}

func TestPortableDoc(t *testing.T) {
	got, err := markdown([]byte(`<h1>Brief</h1><p>List &amp; review <a href="https://example.test">links</a>.</p><div hidden>not shown</div><style>hidden</style><p>&lt;tag&gt; ![x](remote)</p>`))
	if err != nil || got != "# Brief\n\nList &amp; review links.\n\n&lt;tag&gt; !\\[x\\](remote)\n" {
		t.Fatalf("Markdown conversion: %q %v", got, err)
	}
}

func TestCanvasProjection(t *testing.T) {
	data, warnings := canvas([]*Doc{
		{ID: "a", Data: json.RawMessage(`{"kind":"note","text":"shown","TEXT":"other","private":"hidden"}`)},
		{ID: "b", Data: json.RawMessage(`{"kind":"frame","w":-5}`)},
	})
	result, _ := json.Marshal(data)
	if strings.Contains(string(result), "other") || strings.Contains(string(result), "hidden") || !strings.Contains(string(result), "shown") || !strings.Contains(strings.Join(warnings, " "), "invalid shapes") {
		t.Fatalf("expected a single visible note and a warning, got %s %v", result, warnings)
	}
}
