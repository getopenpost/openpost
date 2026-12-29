package commands

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/zalando/go-keyring"

	"github.com/openpost/cli/internal/auth"
	"github.com/openpost/cli/internal/config"
)

func TestInstanceHealthChecksLivenessAndReadiness(t *testing.T) {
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
	t.Setenv("OPENPOST_TOKEN", "")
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

	t.Setenv("OPENPOST_CONFIG_DIR", t.TempDir())
	keyring.MockInit()
	var stdout bytes.Buffer
	root := NewRoot("test")
	root.SetOut(&stdout)
	root.SetArgs(args)
	err := root.Execute()
	return stdout.String(), err
}

func TestInstanceRemoveCleansUpCredentials(t *testing.T) {
	cfgDir := t.TempDir()
	t.Setenv("OPENPOST_CONFIG_DIR", cfgDir)
	keyring.MockInit()

	if err := config.Save(config.Config{
		CurrentProfile: "staging",
		Profiles: map[string]config.Profile{
			"staging": {Instance: "https://staging.example.com"},
			"prod":    {Instance: "https://prod.example.com"},
		},
	}); err != nil {
		t.Fatalf("save config: %v", err)
	}

	credPath := filepath.Join(cfgDir, "credentials.json")
	fileStore := auth.NewInsecureStore(credPath)
	keyringStore := auth.NewKeyringStore()
	for _, name := range []string{"staging", "prod"} {
		if err := keyringStore.Set(name, "op_cli_kr_"+name); err != nil {
			t.Fatalf("seed keyring %s: %v", name, err)
		}
		if err := fileStore.Set(name, "op_cli_file_"+name); err != nil {
			t.Fatalf("seed file %s: %v", name, err)
		}
	}

	var stdout, stderr bytes.Buffer
	root := NewRoot("test")
	root.SetOut(&stdout)
	root.SetErr(&stderr)
	root.SetArgs([]string{"instance", "remove", "staging"})
	if err := root.Execute(); err != nil {
		t.Fatalf("instance remove staging: %v", err)
	}
	if stderr.Len() != 0 {
		t.Fatalf("unexpected stderr = %q", stderr.String())
	}

	loaded, err := config.LoadConfig()
	if err != nil {
		t.Fatalf("LoadConfig: %v", err)
	}
	if _, ok := loaded.Profiles["staging"]; ok {
		t.Fatalf("staging profile still in config: %#v", loaded.Profiles)
	}
	if loaded.CurrentProfile != "" {
		t.Fatalf("CurrentProfile = %q, want empty after removing active profile", loaded.CurrentProfile)
	}
	if _, ok := loaded.Profiles["prod"]; !ok {
		t.Fatalf("prod profile was unexpectedly removed: %#v", loaded.Profiles)
	}

	if _, err := keyringStore.Get("staging"); err == nil {
		t.Fatal("staging keyring token was not deleted")
	}
	if _, err := fileStore.Get("staging"); err == nil {
		t.Fatal("staging file token was not deleted")
	}
	if tok, err := keyringStore.Get("prod"); err != nil || tok != "op_cli_kr_prod" {
		t.Fatalf("prod keyring token = (%q, %v), want preserved", tok, err)
	}
	if tok, err := fileStore.Get("prod"); err != nil || tok != "op_cli_file_prod" {
		t.Fatalf("prod file token = (%q, %v), want preserved", tok, err)
	}
}

func TestInstanceRemoveSucceedsWithWarningWhenKeyringUnavailable(t *testing.T) {
	cfgDir := t.TempDir()
	t.Setenv("OPENPOST_CONFIG_DIR", cfgDir)

	if err := config.Save(config.Config{
		CurrentProfile: "staging",
		Profiles: map[string]config.Profile{
			"staging": {Instance: "https://staging.example.com"},
		},
	}); err != nil {
		t.Fatalf("save config: %v", err)
	}

	credPath := filepath.Join(cfgDir, "credentials.json")
	fileStore := auth.NewInsecureStore(credPath)
	if err := fileStore.Set("staging", "op_cli_file_staging"); err != nil {
		t.Fatalf("seed file token: %v", err)
	}

	keyring.MockInitWithError(errors.New("dbus unavailable"))

	var stdout, stderr bytes.Buffer
	root := NewRoot("test")
	root.SetOut(&stdout)
	root.SetErr(&stderr)
	root.SetArgs([]string{"instance", "remove", "staging"})
	if err := root.Execute(); err != nil {
		t.Fatalf("instance remove should not fail on unavailable keyring: %v", err)
	}
	if !strings.Contains(stdout.String(), `Removed profile "staging".`) {
		t.Fatalf("stdout = %q, want removal confirmation", stdout.String())
	}
	if !strings.Contains(stderr.String(), "warning:") || !strings.Contains(stderr.String(), "dbus unavailable") {
		t.Fatalf("stderr = %q, want keyring warning", stderr.String())
	}

	loaded, err := config.LoadConfig()
	if err != nil {
		t.Fatalf("LoadConfig: %v", err)
	}
	if _, ok := loaded.Profiles["staging"]; ok {
		t.Fatalf("staging profile still in config: %#v", loaded.Profiles)
	}
	if _, err := fileStore.Get("staging"); err == nil {
		t.Fatal("staging file token was not deleted when keyring failed")
	}
}
