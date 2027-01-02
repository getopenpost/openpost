package commands

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/zalando/go-keyring"

	"github.com/openpost/cli/internal/auth"
)

func TestAuthLogoutRevokeEndsTheStoredToken(t *testing.T) {
	for _, tc := range []struct {
		name    string
		status  int
		body    string
		wantErr string
	}{
		{name: "ended", status: http.StatusOK, body: `{"message":"logged out","ended":"api_token"}`},
		{name: "had already ended", status: http.StatusUnauthorized, body: `{"status":401,"detail":"invalid token"}`},
		{name: "older server keeps the token", status: http.StatusOK, body: `{"message":"logged out"}`, wantErr: "Developer access"},
		{name: "server fails", status: http.StatusServiceUnavailable, body: `{"status":503,"detail":"try again"}`, wantErr: "try again"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var requests []string
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests = append(requests, r.Method+" "+r.URL.Path+" "+r.Header.Get("Authorization"))
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer srv.Close()
			dir := t.TempDir()
			if _, _, err := runRootInConfigDir(t, dir, "op_cli_stored\n", "auth", "login", srv.URL, "--with-token", "--insecure-storage"); err != nil {
				t.Fatalf("log in: %v", err)
			}

			// A token given for one command belongs to someone else's automation.
			out, _, err := runRootInConfigDir(t, dir, "", "--token", "op_cli_other", "--json", "auth", "logout", "--revoke")
			if want := []string{"POST /api/v1/auth/logout Bearer op_cli_stored"}; !slices.Equal(requests, want) {
				t.Fatalf("requests = %q, want %q", requests, want)
			}
			_, missing := auth.NewInsecureStore(filepath.Join(dir, "credentials.json")).Get("default")
			if tc.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
					t.Fatalf("error = %v, want it to mention %q", err, tc.wantErr)
				}
				if missing != nil {
					t.Fatalf("the stored token is gone although the server kept it: %v", missing)
				}
				return
			}
			if err != nil {
				t.Fatalf("log out: %v", err)
			}
			if missing == nil {
				t.Fatal("the ended token is still stored")
			}
			if !strings.Contains(out, `"token_revoked": true`) {
				t.Fatalf("output = %s, want it to say the token was revoked", out)
			}
		})
	}
}

func TestAuthLogoutSaysThatTheTokenStillWorks(t *testing.T) {
	dir := t.TempDir()
	if _, _, err := runRootInConfigDir(t, dir, "op_cli_stored\n", "auth", "login", "https://example.com", "--with-token", "--insecure-storage"); err != nil {
		t.Fatalf("log in: %v", err)
	}
	out, _, err := runRootInConfigDir(t, dir, "", "auth", "logout")
	if err != nil || !strings.Contains(out, "works until it expires") {
		t.Fatalf("output = %q, %v, want it to say that the token still works", out, err)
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
