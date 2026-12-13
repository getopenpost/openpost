package commands

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestLinkCommandsKeepRetryIdentityAndUntouchedFields(t *testing.T) {
	const svg = `<svg xmlns="http://www.w3.org/2000/svg"/>`
	const link = `{"id":"l1","domain":"go.example.net","slug":"a","destination":"https://example.com/a","short_url":"https://go.example.net/a","title":"Old","campaign":"spring","status":"active","tags":["x"],"revision":4,"clicks":9,"locked":true,"expires_at":"2027-01-01T00:00:00Z"}`
	bodies := map[string]map[string]any{}
	failCreate := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method != http.MethodGet {
			body := map[string]any{}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Errorf("decode: %v", err)
			}
			bodies[r.Method+" "+r.URL.Path] = body
		}
		switch r.Method + " " + r.URL.Path {
		case "GET /api/v1/workspaces":
			_, _ = w.Write([]byte(`[{"id":"w","name":"Production"}]`))
		case "POST /api/v1/workspaces/w/links":
			if failCreate {
				w.WriteHeader(http.StatusBadGateway)
				_, _ = w.Write([]byte(`{"detail":"upstream"}`))
				return
			}
			_, _ = w.Write([]byte(`{"links":[` + link + `]}`))
		case "GET /api/v1/workspaces/w/links/report":
			if got := r.URL.Query().Get("link_id"); got != "l1" {
				t.Errorf("link_id = %q", got)
			}
			_, _ = w.Write([]byte(`{"clicks":9,"partial":false,"breakdowns":[{"dimension":"country","label":"PT","clicks":9}],"placements":[{"shared":true}],"links":[` + link + `]}`))
		case "PATCH /api/v1/workspaces/w/links/l1":
			_, _ = w.Write([]byte(link))
		case "GET /api/v1/workspaces/w/links/l1/qr":
			_, _ = w.Write([]byte(`{"data_url":"data:image/svg+xml;base64,` + base64.StdEncoding.EncodeToString([]byte(svg)) + `"}`))
		case "POST /api/v1/workspaces/w/links/domains":
			_, _ = w.Write([]byte(`{"id":"d","hostname":"go.customer.com","status":"disabled","shared":false}`))
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()
	run := func(args ...string) (string, error) {
		return executeRootCaptureStdout(t, append([]string{"--instance", server.URL, "--token", "op_cli_test", "--workspace", "Production", "--json", "link"}, args...)...)
	}
	must := func(args ...string) string {
		t.Helper()
		output, err := run(args...)
		if err != nil {
			t.Fatal(err)
		}
		return output
	}

	must("create", "https://example.com/a?utm_source=x", "--title", "Launch", "--tag", "x,y", "--target", "70=https://example.com/a?b=c", "--target", "30=https://example.com/b", "--request-id", "launch")
	want := map[string]any{"request_id": "launch", "links": []any{map[string]any{
		"destination": "https://example.com/a?utm_source=x", "title": "Launch", "tags": []any{"x", "y"},
		"targets": []any{map[string]any{"url": "https://example.com/a?b=c", "weight": 70.0}, map[string]any{"url": "https://example.com/b", "weight": 30.0}},
	}}}
	if got := bodies["POST /api/v1/workspaces/w/links"]; !reflect.DeepEqual(got, want) {
		t.Errorf("create body = %#v", got)
	}

	failCreate = true
	_, err := run("create", "https://example.com/a")
	sent, _ := bodies["POST /api/v1/workspaces/w/links"]["request_id"].(string)
	if err == nil || sent == "" || !strings.Contains(err.Error(), "--request-id "+sent) {
		t.Errorf("a failed create must name its retry ID %q: %v", sent, err)
	}

	must("update", "l1", "--status", "paused", "--title", "")
	want = map[string]any{"destination": "https://example.com/a", "campaign": "spring", "tags": []any{"x"}, "expires_at": "2027-01-01T00:00:00Z", "revision": 4.0, "status": "paused"}
	if got := bodies["PATCH /api/v1/workspaces/w/links/l1"]; !reflect.DeepEqual(got, want) {
		t.Errorf("update body = %#v", got)
	}

	path := filepath.Join(t.TempDir(), "code.svg")
	must("qr", "l1", "--format", "svg", "--output", path)
	if saved, err := os.ReadFile(path); err != nil || string(saved) != svg {
		t.Errorf("saved QR = %q, %v", saved, err)
	}
	if output := must("report", "--link-id", "l1", "--days", "7"); !strings.Contains(output, `"shared": true`) {
		t.Errorf("JSON report dropped placements: %s", output)
	}

	if _, err := run("domain", "disable", "go.customer.com"); err == nil || bodies["POST /api/v1/workspaces/w/links/domains"] != nil {
		t.Errorf("disabling a domain must need confirmation: %v", err)
	}
	must("domain", "disable", "go.customer.com", "--yes")
	want = map[string]any{"action": "disable", "hostname": "go.customer.com"}
	if got := bodies["POST /api/v1/workspaces/w/links/domains"]; !reflect.DeepEqual(got, want) {
		t.Errorf("domain body = %#v", got)
	}
}
