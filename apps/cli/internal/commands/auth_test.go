package commands

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/zalando/go-keyring"

	"github.com/openpost/cli/internal/auth"
)

func TestAuthTokenListShowsNeverForTokensWithoutExpiry(t *testing.T) {
	listed := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/api/v1/api-tokens" {
			http.NotFound(w, r)
			return
		}
		listed = true
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`[
			{"id":"tok-open","name":"Home server","token_prefix":"aaaa1111","scope":"api:read","created_at":"2026-11-01T00:00:00Z","status":"active"},
			{"id":"tok-dated","name":"CI","token_prefix":"bbbb2222","scope":"api:write","expires_at":"2027-02-01T00:00:00Z","created_at":"2026-11-01T00:00:00Z","status":"active"}
		]`))
	}))
	defer srv.Close()

	out, err := executeRootCaptureStdout(t, "--instance", srv.URL, "--token", "op_cli_test", "auth", "token", "list")
	if err != nil {
		t.Fatalf("auth token list returned error: %v", err)
	}
	if !listed {
		t.Fatal("auth token list did not request /api/v1/api-tokens")
	}
	rows := map[string]string{}
	for line := range strings.SplitSeq(out, "\n") {
		if fields := strings.Fields(line); len(fields) > 0 {
			rows[fields[0]] = line
		}
	}
	if !strings.Contains(rows["tok-open"], "never") {
		t.Fatalf("token without expiry row = %q, want it to show never\noutput:\n%s", rows["tok-open"], out)
	}
	if !strings.Contains(rows["tok-dated"], "2027-02-01T00:00:00Z") || strings.Contains(rows["tok-dated"], "never") {
		t.Fatalf("dated token row = %q, want its expiry date\noutput:\n%s", rows["tok-dated"], out)
	}
}

func TestAuthLogoutDeletesFileTokenWhenKeyringFails(t *testing.T) {
	cfgDir := t.TempDir()
	t.Setenv("OPENPOST_CONFIG_DIR", cfgDir)
	credPath := filepath.Join(cfgDir, "credentials.json")

	fileStore := auth.NewInsecureStore(credPath)
	if err := fileStore.Set("default", "op_cli_secret"); err != nil {
		t.Fatalf("seed default file token: %v", err)
	}
	if err := fileStore.Set("other", "op_cli_other"); err != nil {
		t.Fatalf("seed other file token: %v", err)
	}

	keyringErr := errors.New("keyring backend unavailable")
	keyring.MockInitWithError(keyringErr)

	var stdout bytes.Buffer
	root := NewRoot("test")
	root.SetOut(&stdout)
	root.SetArgs([]string{"auth", "logout"})
	err := root.Execute()
	if !errors.Is(err, keyringErr) {
		t.Fatalf("auth logout error = %v, want wrapped %v", err, keyringErr)
	}

	if _, getErr := fileStore.Get("default"); getErr == nil {
		t.Fatal("default plaintext file token was left behind after keyring error")
	}
	otherTok, getErr := fileStore.Get("other")
	if getErr != nil || otherTok != "op_cli_other" {
		t.Fatalf("unrelated profile token = (%q, %v), want preserved", otherTok, getErr)
	}
}

func TestAuthStatusMatchesRuntimeStorePrecedence(t *testing.T) {
	runStatus := func(t *testing.T, cfgDir string) map[string]any {
		t.Helper()
		t.Setenv("OPENPOST_CONFIG_DIR", cfgDir)
		t.Setenv("OPENPOST_TOKEN", "")
		var stdout bytes.Buffer
		root := NewRoot("test")
		root.SetOut(&stdout)
		root.SetArgs([]string{"--json", "auth", "status"})
		if err := root.Execute(); err != nil {
			t.Fatalf("auth status: %v", err)
		}
		var out map[string]any
		if err := json.Unmarshal(stdout.Bytes(), &out); err != nil {
			t.Fatalf("decode auth status json: %v\noutput:\n%s", err, stdout.String())
		}
		return out
	}

	t.Run("reports file store when both file and keyring tokens exist", func(t *testing.T) {
		keyring.MockInit()
		t.Setenv("OPENPOST_INSECURE_STORAGE", "")
		cfgDir := t.TempDir()
		if err := auth.NewKeyringStore().Set("default", "op_cli_keyring"); err != nil {
			t.Fatalf("seed keyring: %v", err)
		}
		if err := auth.NewInsecureStore(filepath.Join(cfgDir, "credentials.json")).Set("default", "op_cli_file"); err != nil {
			t.Fatalf("seed file: %v", err)
		}

		status := runStatus(t, cfgDir)
		if status["token"] != true || status["store"] != "file" {
			t.Fatalf("auth status = %#v, want token=true store=file", status)
		}
	})

	t.Run("reports no token when insecure storage is forced and only keyring has token", func(t *testing.T) {
		keyring.MockInit()
		t.Setenv("OPENPOST_INSECURE_STORAGE", "1")
		cfgDir := t.TempDir()
		if err := auth.NewKeyringStore().Set("default", "op_cli_keyring"); err != nil {
			t.Fatalf("seed keyring: %v", err)
		}

		status := runStatus(t, cfgDir)
		if status["token"] != false || status["store"] != "" {
			t.Fatalf("auth status = %#v, want token=false store=\"\"", status)
		}
	})

	t.Run("reports keyring store when only keyring has token", func(t *testing.T) {
		keyring.MockInit()
		t.Setenv("OPENPOST_INSECURE_STORAGE", "")
		cfgDir := t.TempDir()
		if err := auth.NewKeyringStore().Set("default", "op_cli_keyring"); err != nil {
			t.Fatalf("seed keyring: %v", err)
		}

		status := runStatus(t, cfgDir)
		if status["token"] != true || status["store"] != "keyring" {
			t.Fatalf("auth status = %#v, want token=true store=keyring", status)
		}
	})
}
