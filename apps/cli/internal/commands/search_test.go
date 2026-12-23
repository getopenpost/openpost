package commands

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSearchPrintsTheWordsAroundEachMatch(t *testing.T) {
	var asked string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/api/v1/workspaces" {
			_, _ = w.Write([]byte(`[{"id":"w","name":"Production"}]`))
			return
		}
		asked = r.URL.Path + "?" + r.URL.Query().Encode()
		_, _ = w.Write([]byte(`{"close":false,"groups":[{"kind":"post","total":1,"more":false,"results":[{"id":"p-1","title":"Launch","excerpt":[{"text":"The\nblue ","match":false},{"text":"café","match":true}]}]},{"kind":"media","total":1,"more":false,"results":[{"id":"m-1","title":"cafe.png","excerpt":[]}]}]}`))
	}))
	defer server.Close()

	out, err := executeRootCaptureStdout(t, "--instance", server.URL, "--workspace", "Production", "--token", "op_cli_test", "search", "blue", "café", "--kind", "post,media", "--sort", "newest", "--limit", "5")
	if err != nil {
		t.Fatal(err)
	}
	if want := "/api/v1/search?kind=post%2Cmedia&limit=5&q=blue+caf%C3%A9&sort=newest&workspace_id=w"; asked != want {
		t.Fatalf("asked %s, want %s", asked, want)
	}
	for _, line := range []string{"post   p-1  The blue café", "media  m-1  cafe.png"} {
		if !strings.Contains(out, line) {
			t.Fatalf("missing %q in:\n%s", line, out)
		}
	}
}
