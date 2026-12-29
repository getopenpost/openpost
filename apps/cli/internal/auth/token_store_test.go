package auth

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/zalando/go-keyring"

	"github.com/openpost/cli/internal/config"
)

func TestCredentialRewriteRepairsPermissions(t *testing.T) {
	path := filepath.Join(t.TempDir(), "credentials.json")
	if err := os.WriteFile(path, []byte(`{"profiles":{"default":"old"}}`), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, 0644); err != nil {
		t.Fatal(err)
	}
	if err := NewInsecureStore(path).Set("default", "new-secret"); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0600 {
		t.Fatalf("credential permissions=%o, want0600", info.Mode().Perm())
	}
	token, err := NewInsecureStore(path).Get("default")
	if err != nil || token != "new-secret" {
		t.Fatalf("token read=%q %v", token, err)
	}
}

func TestEmptyFileCredentialDoesNotSelectFileStorage(t *testing.T) {
	path := filepath.Join(t.TempDir(), "credentials.json")
	if err := os.WriteFile(path, []byte(`{"profiles":{"default":"  "}}`), 0600); err != nil {
		t.Fatal(err)
	}
	if hasFileToken(path, "default") {
		t.Fatal("empty credentials must not hide keyring token")
	}
}

func TestHasTokenMatchesNewStorePrecedence(t *testing.T) {
	tests := []struct {
		name         string
		insecureEnv  string
		fileToken    string
		keyringToken string
		wantStore    string
		wantHasToken bool
		wantToken    string
	}{
		{
			name:         "file token takes precedence over keyring when both exist",
			fileToken:    "op_cli_file",
			keyringToken: "op_cli_keyring",
			wantStore:    "file",
			wantHasToken: true,
			wantToken:    "op_cli_file",
		},
		{
			name:         "insecure env ignores keyring-only token",
			insecureEnv:  "1",
			keyringToken: "op_cli_keyring",
			wantStore:    "",
			wantHasToken: false,
		},
		{
			name:         "insecure env uses file token when present",
			insecureEnv:  "1",
			fileToken:    "op_cli_file",
			keyringToken: "op_cli_keyring",
			wantStore:    "file",
			wantHasToken: true,
			wantToken:    "op_cli_file",
		},
		{
			name:         "keyring token used when file token is absent",
			keyringToken: "op_cli_keyring",
			wantStore:    "keyring",
			wantHasToken: true,
			wantToken:    "op_cli_keyring",
		},
		{
			name:         "whitespace file token falls back to keyring",
			fileToken:    "   ",
			keyringToken: "op_cli_keyring",
			wantStore:    "keyring",
			wantHasToken: true,
			wantToken:    "op_cli_keyring",
		},
		{
			name:         "neither store has token",
			wantStore:    "",
			wantHasToken: false,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			keyring.MockInit()
			t.Setenv("OPENPOST_INSECURE_STORAGE", tc.insecureEnv)

			credPath := filepath.Join(t.TempDir(), "credentials.json")
			if tc.fileToken != "" {
				if err := NewInsecureStore(credPath).Set("default", tc.fileToken); err != nil {
					t.Fatalf("seed file token: %v", err)
				}
			}
			if tc.keyringToken != "" {
				if err := NewKeyringStore().Set("default", tc.keyringToken); err != nil {
					t.Fatalf("seed keyring token: %v", err)
				}
			}

			cfg := &config.Runtime{
				ProfileName:    "default",
				CredentialPath: credPath,
			}

			gotStore, gotHas := HasToken(cfg)
			if gotStore != tc.wantStore || gotHas != tc.wantHasToken {
				t.Fatalf("HasToken() = (%q, %v), want (%q, %v)", gotStore, gotHas, tc.wantStore, tc.wantHasToken)
			}

			gotToken, err := NewStore(cfg).Get(cfg.ProfileName)
			if tc.wantHasToken {
				if err != nil || gotToken != tc.wantToken {
					t.Fatalf("NewStore().Get() = (%q, %v), want (%q, nil)", gotToken, err, tc.wantToken)
				}
			} else if err == nil {
				t.Fatalf("NewStore().Get() succeeded with %q, want error when HasToken is false", gotToken)
			}
		})
	}
}
