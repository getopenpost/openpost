// Package auth handles CLI-side credential storage: OS keyring by
// default, 0600 credentials.json fallback, and resolve-from-everywhere
// lookup for runtime use.
package auth

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/zalando/go-keyring"

	"github.com/openpost/cli/internal/config"
)

// keyringService is the constant used as the "service" parameter in
// libsecret / macOS keychain / Windows credential manager.
const keyringService = "openpost-cli"

// Store is the credential store interface. Implementations:
//   - KeyringStore: OS keyring via zalando/go-keyring (default).
//   - InsecureStore: 0600 file at $XDG_CONFIG_HOME/openpost/credentials.json.
type Store interface {
	Get(profileName string) (string, error)
	Set(profileName, token string) error
	Delete(profileName string) error
}

func useInsecureStorage(cfg *config.Runtime) bool {
	return os.Getenv("OPENPOST_INSECURE_STORAGE") == "1" || hasFileToken(cfg.CredentialPath, cfg.ProfileName)
}

// NewStore uses the keyring unless the user selected file storage or the
// profile already has a nonempty credential in the file store.
func NewStore(cfg *config.Runtime) Store {
	if useInsecureStorage(cfg) {
		return NewInsecureStore(cfg.CredentialPath)
	}
	return NewKeyringStore()
}

// HasToken reports whether the active profile has a stored token in the
// store that runtime API calls select via NewStore.
func HasToken(cfg *config.Runtime) (storeName string, ok bool) {
	if useInsecureStorage(cfg) {
		if hasFileToken(cfg.CredentialPath, cfg.ProfileName) {
			return "file", true
		}
		return "", false
	}
	if tok, err := keyring.Get(keyringService, profileKey(cfg.ProfileName)); err == nil && strings.TrimSpace(tok) != "" {
		return "keyring", true
	}
	return "", false
}

type KeyringStore struct{}

func NewKeyringStore() *KeyringStore { return &KeyringStore{} }

func (k *KeyringStore) Get(profileName string) (string, error) {
	tok, err := keyring.Get(keyringService, profileKey(profileName))
	if err != nil {
		return "", fmt.Errorf("no token in keyring for profile %q: %w", profileName, err)
	}
	return tok, nil
}

func (k *KeyringStore) Set(profileName, token string) error {
	return keyring.Set(keyringService, profileKey(profileName), token)
}

func (k *KeyringStore) Delete(profileName string) error {
	if err := keyring.Delete(keyringService, profileKey(profileName)); err != nil && !errors.Is(err, keyring.ErrNotFound) {
		return err
	}
	return nil
}

type InsecureStore struct {
	path string
}

func NewInsecureStore(path string) *InsecureStore { return &InsecureStore{path: path} }

func (f *InsecureStore) Get(profileName string) (string, error) {
	creds, err := loadCreds(f.path)
	if err != nil {
		return "", err
	}
	tok, ok := creds.Profiles[profileName]
	if !ok || strings.TrimSpace(tok) == "" {
		return "", fmt.Errorf("no token in %s for profile %q", f.path, profileName)
	}
	return tok, nil
}

func (f *InsecureStore) Set(profileName, token string) error {
	creds, err := loadCreds(f.path)
	if err != nil {
		return err
	}
	creds.Profiles[profileName] = token
	return saveCreds(f.path, creds)
}

func (f *InsecureStore) Delete(profileName string) error {
	creds, err := loadCreds(f.path)
	if err != nil {
		return err
	}
	if _, ok := creds.Profiles[profileName]; !ok {
		return nil
	}
	delete(creds.Profiles, profileName)
	return saveCreds(f.path, creds)
}

func profileKey(profileName string) string {
	return "profile:" + profileName
}

func hasFileToken(path, profileName string) bool {
	creds, err := loadCreds(path)
	if err != nil {
		return false
	}
	token, ok := creds.Profiles[profileName]
	return ok && strings.TrimSpace(token) != ""
}

type fileCreds struct {
	Profiles map[string]string `json:"profiles"`
}

func loadCreds(path string) (fileCreds, error) {
	c := fileCreds{Profiles: map[string]string{}}
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return c, nil
	}
	if err != nil {
		return c, err
	}
	if err := json.Unmarshal(data, &c); err != nil {
		return c, err
	}
	return c, nil
}

func saveCreds(path string, c fileCreds) error {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE, 0600)
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()
	if err = f.Chmod(0600); err != nil {
		return err
	}
	if err = f.Truncate(0); err != nil {
		return err
	}
	_, err = f.Write(data)
	return err
}
