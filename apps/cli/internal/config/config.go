// Package config owns the on-disk config file (~/.config/openpost/config.toml)
// and the runtime effective-config that subcommands see.
//
// Precedence: explicit flag > env var > profile in config file > built-in default.
//
// The secret token is never stored in the config file. It lives in the
// OS keyring under the profile name, with a documented fallback to a
// 0600 credentials.json when keyring is unavailable.
package config

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"

	"github.com/BurntSushi/toml"
	"github.com/spf13/cobra"
)

// FlagOverrides is the set of values supplied via the global CLI flags
// on the root command. Empty values are ignored — they fall through to
// the env / file / default chain.
type FlagOverrides struct {
	Profile   string
	Instance  string
	Workspace string
	Token     string
	AsJSON    bool
	Quiet     bool
	Yes       bool
	NoColor   bool
}

// Profile is one named entry in the config file.
type Profile struct {
	Instance      string `toml:"instance"`
	WorkspaceID   string `toml:"workspace_id"`
	WorkspaceName string `toml:"workspace_name"`
	EditorSession string `toml:"editor_session,omitempty"`
	DefaultSet    string `toml:"default_set"`
	Timezone      string `toml:"timezone"`
	Output        string `toml:"output"`      // "table" or "json"
	TokenLabel    string `toml:"token_label"` // keyring user-key; defaults to "profile:<name>"
}

// Config is the full file on disk.
type Config struct {
	CurrentProfile string             `toml:"current_profile"`
	Profiles       map[string]Profile `toml:"profiles"`
}

type Runtime struct {
	Stdout         io.Writer
	ProfileName    string
	Profile        Profile
	Instance       string
	Workspace      string // resolved name or id; subcommands can pass through to API
	EditorSession  string // saved or env editor session ID; --session overrides per call
	Token          string // flag or environment only
	AsJSON         bool
	Quiet          bool
	Yes            bool
	NoColor        bool
	ConfigPath     string
	CredentialPath string
}

type ctxKey struct{}

func AttachTo(cmd *cobra.Command, cfg *Runtime) {
	cfg.Stdout = cmd.OutOrStdout()
	cmd.SetContext(context.WithValue(cmd.Context(), ctxKey{}, cfg))
}

func FromCommand(cmd *cobra.Command) *Runtime {
	if cmd == nil || cmd.Context() == nil {
		return nil
	}
	cfg, _ := cmd.Context().Value(ctxKey{}).(*Runtime)
	return cfg
}

// Load resolves precedence, loads the config file from disk, and
// returns the effective Runtime. It does NOT touch the keyring —
// callers that need the token should call TokenStore.Get with the
// resolved label.
func Load(overrides FlagOverrides) (*Runtime, error) {
	path, err := configPath()
	if err != nil {
		return nil, err
	}

	cfg, err := readConfig(path)
	if err != nil {
		return nil, err
	}

	profileName := cmp.Or(overrides.Profile, os.Getenv("OPENPOST_PROFILE"), cfg.CurrentProfile, "default")

	prof, ok := cfg.Profiles[profileName]
	if !ok && profileName != "default" {
		return nil, fmt.Errorf("profile %q not found in %s", profileName, path)
	}

	rt := &Runtime{
		ProfileName:    profileName,
		Profile:        prof,
		Instance:       cmp.Or(overrides.Instance, os.Getenv("OPENPOST_INSTANCE"), prof.Instance),
		Workspace:      cmp.Or(overrides.Workspace, os.Getenv("OPENPOST_WORKSPACE"), prof.WorkspaceName, prof.WorkspaceID),
		EditorSession:  cmp.Or(os.Getenv("OPENPOST_EDITOR_SESSION"), prof.EditorSession),
		Token:          cmp.Or(overrides.Token, os.Getenv("OPENPOST_TOKEN")),
		AsJSON:         overrides.AsJSON || envBool("OPENPOST_OUTPUT_JSON") || prof.Output == "json",
		Quiet:          overrides.Quiet || envBool("OPENPOST_QUIET"),
		Yes:            overrides.Yes || envBool("OPENPOST_YES"),
		NoColor:        overrides.NoColor || envBool("OPENPOST_NO_COLOR") || os.Getenv("NO_COLOR") != "",
		ConfigPath:     path,
		CredentialPath: filepath.Join(filepath.Dir(path), "credentials.json"),
	}

	rt.Instance = strings.TrimRight(rt.Instance, "/")
	return rt, nil
}

// LoadConfig reads the on-disk config file, returning an empty config
// when it does not exist yet.
func LoadConfig() (Config, error) {
	path, err := configPath()
	if err != nil {
		return Config{}, err
	}
	return readConfig(path)
}

func readConfig(path string) (Config, error) {
	cfg := Config{Profiles: map[string]Profile{}}
	if data, err := os.ReadFile(path); err == nil {
		if err := toml.Unmarshal(data, &cfg); err != nil {
			return cfg, fmt.Errorf("invalid config at %s: %w", path, err)
		}
	} else if !errors.Is(err, fs.ErrNotExist) {
		return cfg, fmt.Errorf("failed to read config: %w", err)
	}
	if cfg.Profiles == nil {
		cfg.Profiles = map[string]Profile{}
	}
	return cfg, nil
}

// Save writes the config back to disk atomically with 0600 perms. It does not
// touch the credential file. Use this from `instance add/use`,
// `workspace use`, etc.
func Save(cfg Config) error {
	path, err := configPath()
	if err != nil {
		return err
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	if cfg.Profiles == nil {
		cfg.Profiles = map[string]Profile{}
	}
	tmp, err := os.CreateTemp(dir, ".config-*.toml.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := toml.NewEncoder(tmp).Encode(cfg); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, path); err != nil {
		return err
	}
	cleanup = false
	return nil
}

func envBool(key string) bool {
	v := strings.ToLower(strings.TrimSpace(os.Getenv(key)))
	b, _ := strconv.ParseBool(v)
	return b
}

func configPath() (string, error) {
	if dir := os.Getenv("OPENPOST_CONFIG_DIR"); dir != "" {
		return filepath.Join(dir, "config.toml"), nil
	}
	base, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(base, "openpost", "config.toml"), nil
}

func Platform() string { return runtime.GOOS + "/" + runtime.GOARCH }
