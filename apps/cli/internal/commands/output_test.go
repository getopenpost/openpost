package commands

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestJSONCommandOutput(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /api/v1/workspaces":
			_, _ = w.Write([]byte(`[{"id":"w1","name":"Studio"}]`))
		case "DELETE /api/v1/api-tokens/test":
			w.WriteHeader(204)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	for _, tc := range []struct{ args, key, value string }{
		{"version", "version", "test"},
		{"--version", "version", "test"},
		{"--help", "help", "Usage:"},
		{"completion fish", "script", "complete"},
		{"instance add demo https://example.com", "profile", "demo"},
		{"instance use demo", "profile", "demo"},
		{"workspace use Studio", "id", "w1"},
		{"auth token revoke test", "id", "test"},
		{"auth logout", "profile", "default"},
		{"instance remove demo", "profile", "demo"},
	} {
		t.Run(tc.args, func(t *testing.T) {
			dir := t.TempDir()
			if strings.HasPrefix(tc.args, "instance use") || strings.HasPrefix(tc.args, "instance remove") {
				if _, _, err := runRootInConfigDir(t, dir, "", "instance", "add", "demo", "https://example.com"); err != nil {
					t.Fatal(err)
				}
			}
			args := append([]string{"--instance", srv.URL, "--token", "op_cli_test", "--json"}, strings.Fields(tc.args)...)
			out, _, err := runRootInConfigDir(t, dir, "", args...)
			if err != nil {
				t.Fatal(err)
			}
			var obj map[string]any
			if json.Unmarshal([]byte(out), &obj) != nil {
				t.Fatalf("expected one JSON object, got %.80q", out)
			}
			if v, _ := obj[tc.key].(string); !strings.Contains(v, tc.value) {
				t.Fatalf("missing %s in %.80q", tc.key, out)
			}
		})
	}
}

func TestJSONTokenLoginReadsCommandInput(t *testing.T) {
	out, _, err := runRootInConfigDir(t, t.TempDir(), "op_cli_private\n", "auth", "login", "https://example.com", "--with-token", "--insecure-storage", "--json")
	if err != nil || !json.Valid([]byte(out)) || strings.Contains(out, "op_cli_private") {
		t.Fatalf("unexpected login result %q: %v", out, err)
	}
}

func TestJSONBatchRejectsTrailingValues(t *testing.T) {
	_, _, err := runRootInConfigDir(t, t.TempDir(), `[{"destination":"https://example.com"}] []`, "link", "create", "--file", "-")
	if err == nil || !strings.Contains(err.Error(), "read links") {
		t.Fatalf("expected invalid links JSON, got %v", err)
	}
}
