package instancebackup_test

import (
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/uptrace/bun"

	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/services/instancebackup"
	"github.com/openpost/backend/internal/testdb"
)

type fixture struct {
	db      *bun.DB
	paths   instancebackup.Paths
	current instancebackup.Current
}

func newFixture(t *testing.T, key string) fixture {
	t.Helper()
	root := t.TempDir()
	versions, err := database.SchemaVersions()
	if err != nil {
		t.Fatal(err)
	}
	return fixture{
		db:    testdb.New(t),
		paths: instancebackup.Paths{DataDir: root, MediaDir: filepath.Join(root, "media")},
		current: instancebackup.Current{
			StorageDriver:            "local",
			SchemaVersions:           versions,
			EncryptionKeyFingerprint: instancebackup.KeyFingerprint(key),
		},
	}
}

func (f fixture) export(t *testing.T) []byte {
	t.Helper()
	var buffer bytes.Buffer
	_, err := instancebackup.WriteArchive(context.Background(), f.db, instancebackup.ExportOptions{
		AppVersion:               "test",
		StorageDriver:            f.current.StorageDriver,
		EncryptionKeyFingerprint: f.current.EncryptionKeyFingerprint,
		Paths:                    f.paths,
	}, &buffer)
	if err != nil {
		t.Fatal(err)
	}
	return buffer.Bytes()
}

func (f fixture) restore(t *testing.T, archive []byte) {
	t.Helper()
	if _, err := instancebackup.Stage(t.Context(), f.paths, f.current, bytes.NewReader(archive), time.Now()); err != nil {
		t.Fatal(err)
	}
	if err := instancebackup.ConfirmPending(f.paths); err != nil {
		t.Fatal(err)
	}
	if applied, err := instancebackup.ApplyPending(t.Context(), f.db, f.paths, f.current, time.Now()); err != nil || !applied {
		t.Fatalf("applied = %v, err = %v", applied, err)
	}
}

func (f fixture) exec(t *testing.T, query string) {
	t.Helper()
	if _, err := f.db.ExecContext(context.Background(), query); err != nil {
		t.Fatalf("%s: %v", query, err)
	}
}

func (f fixture) emails(t *testing.T) []string {
	t.Helper()
	var emails []string
	if err := f.db.NewRaw("SELECT email::text FROM users ORDER BY email").Scan(context.Background(), &emails); err != nil {
		t.Fatal(err)
	}
	return emails
}

func writeMedia(t *testing.T, dir, name, content string) {
	t.Helper()
	path := filepath.Join(dir, filepath.FromSlash(name))
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestEmptyBackupClearsCurrentMedia(t *testing.T) {
	t.Parallel()
	f := newFixture(t, "test-key")
	archive := f.export(t)
	writeMedia(t, f.paths.MediaDir, "extra.png", "current-media")
	f.restore(t, archive)
	entries, err := os.ReadDir(f.paths.MediaDir)
	if err != nil || len(entries) != 0 {
		t.Fatalf("media = %v, %v; want empty directory", entries, err)
	}
}

func TestBackupRestoresTablesMediaAndKeepsARestorePoint(t *testing.T) {
	t.Parallel()
	f := newFixture(t, "test-key")
	f.exec(t, `INSERT INTO users (id, email, password_hash, is_admin, created_at) VALUES ('u1', 'kept@example.com', 'hash', true, now())`)
	writeMedia(t, f.paths.MediaDir, "w1/photo.png", "photo")
	archive := f.export(t)

	reader, err := zip.NewReader(bytes.NewReader(archive), int64(len(archive)))
	if err != nil {
		t.Fatal(err)
	}
	var manifest instancebackup.Manifest
	for _, file := range reader.File {
		if file.Name == "manifest.json" {
			handle, _ := file.Open()
			if err := json.NewDecoder(handle).Decode(&manifest); err != nil {
				t.Fatal(err)
			}
		}
	}
	if manifest.FormatVersion != instancebackup.FormatVersion || len(manifest.SchemaVersions) != len(f.current.SchemaVersions) || len(manifest.Tables) < 150 {
		t.Fatalf("manifest = format %d, %d versions, %d tables", manifest.FormatVersion, len(manifest.SchemaVersions), len(manifest.Tables))
	}

	f.exec(t, `DELETE FROM users`)
	f.exec(t, `INSERT INTO users (id, email, password_hash, created_at) VALUES ('u2', 'later@example.com', 'hash', now())`)
	if err := os.RemoveAll(filepath.Join(f.paths.MediaDir, "w1")); err != nil {
		t.Fatal(err)
	}
	writeMedia(t, f.paths.MediaDir, "later.png", "later")

	f.restore(t, archive)
	if emails := f.emails(t); len(emails) != 1 || emails[0] != "kept@example.com" {
		t.Fatalf("users after restore = %v", emails)
	}
	if content, err := os.ReadFile(filepath.Join(f.paths.MediaDir, "w1", "photo.png")); err != nil || string(content) != "photo" {
		t.Fatalf("restored media = %q, %v", content, err)
	}
	if _, err := os.Stat(filepath.Join(f.paths.MediaDir, "later.png")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("media added after the backup survived: %v", err)
	}
	if err := database.RequireCurrentSchema(context.Background(), f.db); err != nil {
		t.Fatal(err)
	}
	points, err := instancebackup.ListRestorePoints(f.paths)
	if err != nil || len(points) != 1 {
		t.Fatalf("restore points = %v, %v", points, err)
	}
	pointArchive, err := os.ReadFile(filepath.Join(f.paths.DataDir, points[0].Name, "backup.zip"))
	if err != nil {
		t.Fatal(err)
	}
	// The restore point is an ordinary backup of the replaced data.
	f.restore(t, pointArchive)
	if emails := f.emails(t); len(emails) != 1 || emails[0] != "later@example.com" {
		t.Fatalf("users after restoring the restore point = %v", emails)
	}
}

func TestBackupLeavesShortLivedCredentialsOut(t *testing.T) {
	t.Parallel()
	f := newFixture(t, "test-key")
	f.exec(t, `INSERT INTO users (id, email, password_hash, created_at) VALUES ('u1', 'kept@example.com', 'hash', now())`)
	f.exec(t, `INSERT INTO workspaces (id, name) VALUES ('w1', 'Workspace')`)
	f.exec(t, `INSERT INTO oauth_account_selections (id, user_id, workspace_id, platform, access_token_encrypted, expires_at)
		VALUES ('pending', 'u1', 'w1', 'facebook', 'broad-user-token', now() + interval '20 minutes')`)
	f.exec(t, `INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at) VALUES ('reset', 'u1', 'reset-link-hash', now() + interval '1 hour')`)
	f.exec(t, `INSERT INTO mcp_media_upload_tickets (id, ticket_hash, workspace_id, user_id, filename, size, expires_at)
		VALUES ('upload', 'ticket-hash', 'w1', 'u1', 'image.png', 10, now() + interval '5 minutes')`)
	f.exec(t, `INSERT INTO mcp_media_upload_authorities (ticket_id, authority) VALUES ('upload', '{"UserID":"u1","WorkspaceID":"w1"}')`)
	archive := f.export(t)

	reader, err := zip.NewReader(bytes.NewReader(archive), int64(len(archive)))
	if err != nil {
		t.Fatal(err)
	}
	sizes := map[string]uint64{}
	for _, file := range reader.File {
		sizes[file.Name] = file.UncompressedSize64
	}
	for _, name := range []string{
		"database/oauth_account_selections.copy", "database/password_reset_tokens.copy",
		"database/mcp_media_upload_tickets.copy", "database/mcp_media_upload_authorities.copy",
	} {
		if size, present := sizes[name]; !present || size != 0 {
			t.Fatalf("%s: present = %v, size = %d; want an empty entry", name, present, size)
		}
	}
	if sizes["database/users.copy"] == 0 {
		t.Fatal("users must still be exported")
	}

	f.restore(t, archive)
	var pending int
	if err := f.db.NewRaw("SELECT count(*) FROM oauth_account_selections").Scan(t.Context(), &pending); err != nil || pending != 0 {
		t.Fatalf("selections after restore = %d, %v", pending, err)
	}
	if emails := f.emails(t); len(emails) != 1 {
		t.Fatalf("users after restore = %v", emails)
	}
}

func TestStageRefusesOtherKeysNewerSchemasAndTamperedTables(t *testing.T) {
	t.Parallel()
	f := newFixture(t, "test-key")
	archive := f.export(t)

	other := f
	other.current.EncryptionKeyFingerprint = instancebackup.KeyFingerprint("other-key")
	if _, err := instancebackup.Stage(t.Context(), other.paths, other.current, bytes.NewReader(archive), time.Now()); !errors.Is(err, instancebackup.ErrKeyMismatch) {
		t.Fatalf("Stage with another key = %v", err)
	}
	older := f
	older.current.SchemaVersions = f.current.SchemaVersions[:1]
	if _, err := instancebackup.Stage(t.Context(), older.paths, older.current, bytes.NewReader(archive), time.Now()); !errors.Is(err, instancebackup.ErrBackupTooNew) {
		t.Fatalf("Stage on an older schema = %v", err)
	}

	tampered := rewriteEntry(t, archive, "database/users.copy", []byte("u9\tx\n"))
	if _, err := instancebackup.Stage(t.Context(), f.paths, f.current, bytes.NewReader(tampered), time.Now()); !errors.Is(err, instancebackup.ErrInvalidArchive) {
		t.Fatalf("Stage with a changed table = %v", err)
	}
	if pending, err := instancebackup.ReadPending(f.paths); err != nil || pending != nil {
		t.Fatalf("pending after refusals = %v, %v", pending, err)
	}
}

func rewriteEntry(t *testing.T, archive []byte, name string, content []byte) []byte {
	t.Helper()
	reader, err := zip.NewReader(bytes.NewReader(archive), int64(len(archive)))
	if err != nil {
		t.Fatal(err)
	}
	var output bytes.Buffer
	writer := zip.NewWriter(&output)
	for _, file := range reader.File {
		target, err := writer.Create(file.Name)
		if err != nil {
			t.Fatal(err)
		}
		if file.Name == name {
			_, err = target.Write(content)
		} else {
			var source io.ReadCloser
			source, err = file.Open()
			if err == nil {
				_, err = io.Copy(target, source)
				source.Close()
			}
		}
		if err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return output.Bytes()
}

// TestV7BackupRestoresThroughTheImporter builds the ZIP a v7 server exports:
// a SQLite database written by v7.43.2 and a format 1 manifest.
func TestV7BackupRestoresThroughTheImporter(t *testing.T) {
	t.Parallel()
	f := newFixture(t, "v7-key")
	compressed, err := os.Open(filepath.Join("..", "..", "sqliteimport", "testdata", "v7.43.2.db.gz"))
	if err != nil {
		t.Fatal(err)
	}
	defer compressed.Close()
	gz, err := gzip.NewReader(compressed)
	if err != nil {
		t.Fatal(err)
	}
	sqlite, err := io.ReadAll(gz)
	if err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256(sqlite)
	manifest := map[string]any{
		"format_version":             1,
		"created_at":                 time.Now().UTC(),
		"app_version":                "v7.43.2",
		"database_driver":            "sqlite",
		"storage_driver":             "local",
		"schema_version":             184,
		"database_bytes":             len(sqlite),
		"database_sha256":            hex.EncodeToString(digest[:]),
		"media_files":                1,
		"media_bytes":                5,
		"encryption_key_fingerprint": instancebackup.KeyFingerprint("v7-key"),
	}
	var output bytes.Buffer
	writer := zip.NewWriter(&output)
	for name, content := range map[string][]byte{"database/openpost.db": sqlite, "media/v7.png": []byte("v7img")} {
		entry, _ := writer.Create(name)
		if _, err := entry.Write(content); err != nil {
			t.Fatal(err)
		}
	}
	entry, _ := writer.Create("manifest.json")
	if err := json.NewEncoder(entry).Encode(manifest); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}

	f.exec(t, `INSERT INTO users (id, email, password_hash, created_at) VALUES ('u2', 'current@example.com', 'hash', now())`)
	f.restore(t, output.Bytes())
	// The importer restores v7.43.2's schema; startup migrations then run.
	if err := database.Migrate(context.Background(), f.db); err != nil {
		t.Fatal(err)
	}
	if emails := f.emails(t); len(emails) != 1 || emails[0] != "fixture@example.com" {
		t.Fatalf("users after the v7 restore = %v", emails)
	}
	if content, err := os.ReadFile(filepath.Join(f.paths.MediaDir, "v7.png")); err != nil || string(content) != "v7img" {
		t.Fatalf("v7 media = %q, %v", content, err)
	}
}
