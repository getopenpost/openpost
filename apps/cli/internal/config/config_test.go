package config

import (
	"os"
	"path/filepath"
	"testing"
)

func TestSaveAtomicWriteAndCleanupOnFailure(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("OPENPOST_CONFIG_DIR", dir)

	initial := Config{
		CurrentProfile: "prod",
		Profiles: map[string]Profile{
			"prod": {Instance: "https://prod.example.com", WorkspaceName: "Main"},
		},
	}
	if err := Save(initial); err != nil {
		t.Fatalf("Save initial: %v", err)
	}

	path := filepath.Join(dir, "config.toml")
	info, err := os.Stat(path)
	if err != nil {
		t.Fatalf("stat config.toml: %v", err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("config permissions = %o, want 0600", info.Mode().Perm())
	}

	loaded, err := LoadConfig()
	if err != nil {
		t.Fatalf("LoadConfig initial: %v", err)
	}
	if loaded.CurrentProfile != "prod" || loaded.Profiles["prod"].Instance != "https://prod.example.com" {
		t.Fatalf("loaded initial config = %#v", loaded)
	}

	updated := Config{
		CurrentProfile: "staging",
		Profiles: map[string]Profile{
			"staging": {Instance: "https://staging.example.com"},
		},
	}
	if err := Save(updated); err != nil {
		t.Fatalf("Save updated: %v", err)
	}

	loaded, err = LoadConfig()
	if err != nil {
		t.Fatalf("LoadConfig updated: %v", err)
	}
	if loaded.CurrentProfile != "staging" || loaded.Profiles["staging"].Instance != "https://staging.example.com" {
		t.Fatalf("loaded updated config = %#v", loaded)
	}

	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("ReadDir: %v", err)
	}
	if len(entries) != 1 || entries[0].Name() != "config.toml" {
		t.Fatalf("unexpected files left in config dir: %v", entries)
	}

	// Simulate an atomic rename failure by making the destination path a directory.
	failDir := t.TempDir()
	t.Setenv("OPENPOST_CONFIG_DIR", failDir)
	if err := os.Mkdir(filepath.Join(failDir, "config.toml"), 0o700); err != nil {
		t.Fatalf("mkdir blocking config.toml: %v", err)
	}
	if err := Save(updated); err == nil {
		t.Fatal("Save succeeded when config.toml is a directory, want error")
	}

	failEntries, err := os.ReadDir(failDir)
	if err != nil {
		t.Fatalf("ReadDir failDir: %v", err)
	}
	if len(failEntries) != 1 || failEntries[0].Name() != "config.toml" {
		t.Fatalf("temp file was not cleaned up on failed Save: %v", failEntries)
	}
}
