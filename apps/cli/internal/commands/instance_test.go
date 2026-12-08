package commands

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
)

func TestInstanceHealthChecksLivenessAndReadiness(t *testing.T) {
	t.Setenv("OPENPOST_CONFIG_DIR", t.TempDir())

	var paths []string
	var pathsMu sync.Mutex
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		pathsMu.Lock()
		paths = append(paths, r.URL.Path)
		pathsMu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/health":
			_, _ = w.Write([]byte(`{"status":"ok"}`))
		case "/api/v1/ready":
			if got := r.Header.Get("User-Agent"); got != "openpost-cli/test" {
				t.Fatalf("user-agent = %q, want openpost-cli/test", got)
			}
			_, _ = w.Write([]byte(`{"status":"ready","database":"ok"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	out, err := executeRootCaptureStdout(t, "--instance", srv.URL, "--json", "instance", "health")
	if err != nil {
		t.Fatalf("instance health returned error: %v", err)
	}

	var got map[string]string
	if err := json.Unmarshal([]byte(out), &got); err != nil {
		t.Fatalf("decode json output: %v\noutput:\n%s", err, out)
	}
	if got["instance"] != srv.URL {
		t.Fatalf("instance = %q, want %q", got["instance"], srv.URL)
	}
	if got["health"] != "ok" || got["ready"] != "ready" || got["database"] != "ok" {
		t.Fatalf("health output = %#v, want ok/ready/ok", got)
	}
	wantPaths := []string{"/api/v1/health", "/api/v1/ready"}
	pathsMu.Lock()
	defer pathsMu.Unlock()
	slices.Sort(paths)
	if !slices.Equal(paths, wantPaths) {
		t.Fatalf("paths = %#v, want %#v", paths, wantPaths)
	}
}

func TestInstanceHealthFailsWhenReadinessIsNotReady(t *testing.T) {
	t.Setenv("OPENPOST_CONFIG_DIR", t.TempDir())

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/health":
			_, _ = w.Write([]byte(`{"status":"ok"}`))
		case "/api/v1/ready":
			_, _ = w.Write([]byte(`{"status":"starting","database":"ok"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	_, err := executeRootCaptureStdout(t, "--instance", srv.URL, "instance", "health")
	if err == nil {
		t.Fatal("instance health returned nil error, want readiness failure")
	}
	if !strings.Contains(err.Error(), `readiness: unexpected status "starting"`) {
		t.Fatalf("error = %v, want readiness failure", err)
	}
}

func TestInstanceDiagnosticsWithoutTokenUsesPublicProbes(t *testing.T) {
	t.Setenv("OPENPOST_CONFIG_DIR", t.TempDir())

	var paths []string
	var pathsMu sync.Mutex
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		pathsMu.Lock()
		paths = append(paths, r.URL.Path)
		pathsMu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/health":
			_, _ = w.Write([]byte(`{"status":"ok"}`))
		case "/api/v1/ready":
			_, _ = w.Write([]byte(`{"status":"ready","database":"ok"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	out, err := executeRootCaptureStdout(t, "--instance", srv.URL, "--json", "instance", "diagnostics")
	if err != nil {
		t.Fatalf("instance diagnostics returned error: %v", err)
	}

	var got map[string]any
	if err := json.Unmarshal([]byte(out), &got); err != nil {
		t.Fatalf("decode json output: %v\noutput:\n%s", err, out)
	}
	if got["token"] != false || got["authenticated"] != false {
		t.Fatalf("diagnostics auth fields = %#v", got)
	}
	if got["health"] != "ok" || got["ready"] != "ready" || got["database"] != "ok" {
		t.Fatalf("diagnostics probes = %#v, want ok/ready/ok", got)
	}
	wantPaths := []string{"/api/v1/health", "/api/v1/ready"}
	pathsMu.Lock()
	defer pathsMu.Unlock()
	slices.Sort(paths)
	if !slices.Equal(paths, wantPaths) {
		t.Fatalf("paths = %#v, want %#v", paths, wantPaths)
	}
}

func TestInstanceDiagnosticsIncludesRedactedContextAndLogTail(t *testing.T) {
	t.Setenv("OPENPOST_CONFIG_DIR", t.TempDir())

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/health":
			_, _ = w.Write([]byte(`{"status":"ok"}`))
		case "/api/v1/ready":
			_, _ = w.Write([]byte(`{"status":"ready","database":"ok"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	var logs strings.Builder
	for i := 1; i <= 105; i++ {
		_, _ = fmt.Fprintf(&logs, "line %03d\n", i)
	}
	logs.WriteString(`Authorization: Bearer supersecret OPENPOST_JWT_SECRET=abc access_token=tok op_cli_sensitive --token flag-secret`)

	logPath := t.TempDir() + "/openpost.log"
	if err := os.WriteFile(logPath, []byte(logs.String()), 0o600); err != nil {
		t.Fatalf("write log fixture: %v", err)
	}

	out, err := executeRootCaptureStdout(
		t,
		"--instance", srv.URL,
		"--json",
		"instance", "diagnostics",
		"--deployment", "docker-compose",
		"--provider", "youtube",
		"--logs-file", logPath,
	)
	if err != nil {
		t.Fatalf("instance diagnostics returned error: %v", err)
	}

	var got map[string]any
	if err := json.Unmarshal([]byte(out), &got); err != nil {
		t.Fatalf("decode json output: %v\noutput:\n%s", err, out)
	}
	if got["deployment_method"] != "docker-compose" || got["provider"] != "youtube" {
		t.Fatalf("diagnostics context = %#v", got)
	}
	if got["log_tail_line_cap"] != float64(100) {
		t.Fatalf("log_tail_line_cap = %#v, want 100", got["log_tail_line_cap"])
	}
	tail, ok := got["redacted_log_tail"].([]any)
	if !ok || len(tail) != 100 {
		t.Fatalf("redacted_log_tail length = %#v, want 100", got["redacted_log_tail"])
	}
	joinedTail := fmt.Sprint(tail)
	for _, secret := range []string{"supersecret", "OPENPOST_JWT_SECRET=abc", "access_token=tok", "op_cli_sensitive", "flag-secret"} {
		if strings.Contains(joinedTail, secret) {
			t.Fatalf("redacted log tail leaked %q: %s", secret, joinedTail)
		}
	}
	if !strings.Contains(joinedTail, "[redacted]") {
		t.Fatalf("redacted log tail = %s, want redaction marker", joinedTail)
	}
}

func TestInstanceDiagnosticsResolvesTwitterToCatalogX(t *testing.T) {
	t.Setenv("OPENPOST_CONFIG_DIR", t.TempDir())
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/health":
			_, _ = w.Write([]byte(`{"status":"ok"}`))
		case "/api/v1/ready":
			_, _ = w.Write([]byte(`{"status":"ready","database":"ok"}`))
		case "/api/v1/auth/me":
			_, _ = w.Write([]byte(`{"id":"user-1"}`))
		case "/api/v1/workspaces":
			_, _ = w.Write([]byte(`[]`))
		case "/api/v1/accounts/providers":
			_, _ = w.Write([]byte(`[
				{"platform":"mastodon","display_name":"Mastodon","configured":true,"status":"available"},
				{"platform":"x","display_name":"X","configured":true,"status":"available"}
			]`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	out, err := executeRootCaptureStdout(t, "--instance", srv.URL, "--token", "op_cli_test", "--json",
		"instance", "diagnostics", "--provider", "Twitter")
	if err != nil {
		t.Fatalf("instance diagnostics: %v", err)
	}
	var got struct {
		ProviderStatus string `json:"provider_status"`
	}
	if err := json.Unmarshal([]byte(out), &got); err != nil || got.ProviderStatus != "X: available (configured)" {
		t.Fatalf("provider status = %q, want X: available (configured), decode error: %v", got.ProviderStatus, err)
	}
}

func executeRootCaptureStdout(t *testing.T, args ...string) (string, error) {
	t.Helper()

	oldStdout := os.Stdout
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatalf("create stdout pipe: %v", err)
	}
	os.Stdout = w
	defer func() {
		os.Stdout = oldStdout
		_ = r.Close()
	}()

	done := make(chan string, 1)
	go func() {
		var buf bytes.Buffer
		_, _ = io.Copy(&buf, r)
		done <- buf.String()
	}()

	root := NewRoot("test")
	root.SetArgs(args)
	execErr := root.Execute()

	_ = w.Close()
	out := <-done
	return out, execErr
}
