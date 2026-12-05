package instancebackup

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"time"

	"github.com/openpost/backend/internal/sqliteimport"
)

var (
	ErrInvalidArchive    = errors.New("the file is not a valid OpenPost backup")
	ErrUnsupportedBackup = errors.New("this backup was made by an incompatible setup")
	ErrBackupTooNew      = errors.New("this backup was made by a newer version of OpenPost")
	ErrKeyMismatch       = errors.New("this backup was made with a different encryption key")
)

type pendingMarker struct {
	Manifest  Manifest  `json:"manifest"`
	StagedAt  time.Time `json:"staged_at"`
	Confirmed bool      `json:"confirmed"`
}

type Pending struct {
	Manifest  Manifest
	StagedAt  time.Time
	Confirmed bool
}

func Stage(ctx context.Context, paths Paths, current Current, upload io.Reader, now time.Time) (Manifest, error) {
	if err := paths.Validate(); err != nil {
		return Manifest{}, err
	}
	pendingDir := paths.PendingDir()
	if err := os.RemoveAll(pendingDir); err != nil {
		return Manifest{}, fmt.Errorf("clear previous staged restore: %w", err)
	}
	if err := os.MkdirAll(pendingDir, 0o700); err != nil {
		return Manifest{}, fmt.Errorf("create staging directory: %w", err)
	}
	manifest, err := stageInto(ctx, pendingDir, current, upload, now)
	if err != nil {
		_ = os.RemoveAll(pendingDir)
		return Manifest{}, err
	}
	return manifest, nil
}

func stageInto(ctx context.Context, pendingDir string, current Current, upload io.Reader, now time.Time) (Manifest, error) {
	uploadPath := filepath.Join(pendingDir, pendingUploadName)
	uploadFile, err := os.OpenFile(uploadPath, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return Manifest{}, fmt.Errorf("save uploaded backup: %w", err)
	}
	if _, err := io.Copy(uploadFile, upload); err != nil {
		_ = uploadFile.Close()
		return Manifest{}, fmt.Errorf("save uploaded backup: %w", err)
	}
	if err := uploadFile.Close(); err != nil {
		return Manifest{}, err
	}

	reader, err := zip.OpenReader(uploadPath)
	if err != nil {
		return Manifest{}, ErrInvalidArchive
	}
	defer reader.Close()

	manifest, err := readManifest(reader)
	if err != nil {
		return Manifest{}, err
	}
	if err := checkCompatible(manifest, current); err != nil {
		return Manifest{}, err
	}
	if err := extractArchive(reader, pendingDir, manifest); err != nil {
		return Manifest{}, err
	}
	if err := checkDatabase(ctx, pendingDir, manifest); err != nil {
		return Manifest{}, err
	}
	if err := reader.Close(); err != nil {
		return Manifest{}, err
	}
	if err := os.Remove(uploadPath); err != nil {
		return Manifest{}, err
	}

	if err := syncTreeDirectories(pendingDir); err != nil {
		return Manifest{}, err
	}
	marker, err := json.Marshal(pendingMarker{Manifest: manifest, StagedAt: now.UTC()})
	if err != nil {
		return Manifest{}, err
	}
	if err := writeAtomic(filepath.Join(pendingDir, pendingMarkerName), marker); err != nil {
		return Manifest{}, err
	}
	return manifest, nil
}

func readManifest(reader *zip.ReadCloser) (Manifest, error) {
	for _, file := range reader.File {
		if file.Name != manifestEntry {
			continue
		}
		if file.UncompressedSize64 > 1<<20 {
			return Manifest{}, ErrInvalidArchive
		}
		handle, err := file.Open()
		if err != nil {
			return Manifest{}, ErrInvalidArchive
		}
		defer handle.Close()
		var manifest Manifest
		if err := json.NewDecoder(io.LimitReader(handle, 1<<20)).Decode(&manifest); err != nil {
			return Manifest{}, ErrInvalidArchive
		}
		return manifest, nil
	}
	return Manifest{}, ErrInvalidArchive
}

func checkCompatible(manifest Manifest, current Current) error {
	if manifest.DatabaseBytes < 0 || manifest.MediaBytes < 0 || manifest.MediaFiles < 0 || manifest.DatabaseBytes > 64<<30 || manifest.MediaBytes > (64<<30)-manifest.DatabaseBytes {
		return ErrInvalidArchive
	}
	if manifest.StorageDriver != current.StorageDriver {
		return ErrUnsupportedBackup
	}
	var err error
	switch {
	case manifest.FormatVersion == formatVersionV7 && manifest.DatabaseDriver == driverSQLite:
		err = checkV7Manifest(manifest)
	case manifest.FormatVersion == FormatVersion && manifest.DatabaseDriver == driverPostgres:
		err = checkPostgresManifest(manifest, current.SchemaVersions)
	default:
		err = ErrUnsupportedBackup
	}
	if err != nil {
		return err
	}
	if manifest.EncryptionKeyFingerprint != current.EncryptionKeyFingerprint {
		return ErrKeyMismatch
	}
	return nil
}

// checkV7Manifest accepts a v7 SQLite backup the importer can read: v7.0.0
// and later.
func checkV7Manifest(manifest Manifest) error {
	if manifest.DatabaseBytes == 0 {
		return ErrInvalidArchive
	}
	if manifest.SchemaVersion < sqliteimport.MinSourceVersion {
		return ErrUnsupportedBackup
	}
	if manifest.SchemaVersion > sqliteimport.MaxSourceVersion {
		return ErrBackupTooNew
	}
	return nil
}

// checkPostgresManifest accepts a v8 backup whose migrations this build knows
// and whose table list is well formed and adds up to the database size.
func checkPostgresManifest(manifest Manifest, schemaVersions []int64) error {
	if len(manifest.SchemaVersions) == 0 || len(manifest.Tables) == 0 {
		return ErrInvalidArchive
	}
	for _, version := range manifest.SchemaVersions {
		if !slices.Contains(schemaVersions, version) {
			return ErrBackupTooNew
		}
	}
	var total int64
	seen := map[string]bool{}
	for _, table := range manifest.Tables {
		if !tableNamePattern.MatchString(table.Name) || seen[table.Name] || len(table.Columns) == 0 || table.Rows < 0 || table.Bytes < 0 {
			return ErrInvalidArchive
		}
		for _, column := range table.Columns {
			if !tableNamePattern.MatchString(column) {
				return ErrInvalidArchive
			}
		}
		seen[table.Name] = true
		total += table.Bytes
	}
	if total != manifest.DatabaseBytes {
		return ErrInvalidArchive
	}
	return nil
}

func extractArchive(reader *zip.ReadCloser, pendingDir string, manifest Manifest) error {
	root, err := os.OpenRoot(pendingDir)
	if err != nil {
		return err
	}
	defer root.Close()
	extraction := archiveExtraction{
		manifest:    manifest,
		root:        root,
		tables:      map[string]Table{},
		foundTables: map[string]bool{},
	}
	for _, table := range manifest.Tables {
		extraction.tables[tablePrefix+table.Name+tableSuffix] = table
	}
	for _, file := range reader.File {
		if err := extraction.extract(file); err != nil {
			return err
		}
	}
	return extraction.complete()
}

// archiveExtraction tracks what an archive held so far against its manifest.
type archiveExtraction struct {
	manifest      Manifest
	root          *os.Root
	tables        map[string]Table
	foundTables   map[string]bool
	foundDatabase bool
	mediaFiles    int
	mediaBytes    int64
}

// extract writes one archive entry under the pending folder, or rejects an
// entry the manifest does not describe.
func (e *archiveExtraction) extract(file *zip.File) error {
	table, isTable := e.tables[file.Name]
	switch {
	case file.Name == manifestEntry:
		return nil
	case e.manifest.FormatVersion == formatVersionV7 && file.Name == sqliteEntry:
		e.foundDatabase = true
		return extractVerifiedFile(e.root, file, filepath.FromSlash(sqliteEntry), e.manifest.DatabaseBytes, e.manifest.DatabaseSHA256)
	case isTable && !e.foundTables[file.Name]:
		e.foundTables[file.Name] = true
		target := filepath.FromSlash(tablePrefix + table.Name + tableSuffix)
		return extractVerifiedFile(e.root, file, target, table.Bytes, table.SHA256)
	case strings.HasPrefix(file.Name, mediaPrefix):
		if file.FileInfo().IsDir() {
			return nil
		}
		relative, ok := safeRelativePath(strings.TrimPrefix(file.Name, mediaPrefix))
		if !ok {
			return ErrInvalidArchive
		}
		target := filepath.Join("media", filepath.FromSlash(relative))
		written, _, err := extractFile(e.root, file, target, e.manifest.MediaBytes-e.mediaBytes)
		if err != nil {
			return err
		}
		e.mediaFiles++
		e.mediaBytes += written
		return nil
	default:
		return ErrInvalidArchive
	}
}

// complete checks that the archive held everything its manifest lists.
func (e *archiveExtraction) complete() error {
	if e.manifest.FormatVersion == formatVersionV7 && !e.foundDatabase {
		return ErrInvalidArchive
	}
	if len(e.foundTables) != len(e.tables) || e.mediaFiles != e.manifest.MediaFiles || e.mediaBytes != e.manifest.MediaBytes {
		return ErrInvalidArchive
	}
	return nil
}

// extractVerifiedFile extracts a file whose exact size and SHA-256 the
// manifest records.
func extractVerifiedFile(root *os.Root, file *zip.File, target string, size int64, sha string) error {
	written, digest, err := extractFile(root, file, target, size)
	if err != nil {
		return err
	}
	if written != size || digest != sha {
		return ErrInvalidArchive
	}
	return nil
}

func safeRelativePath(name string) (string, bool) {
	if name == "" || strings.Contains(name, "\\") || strings.Contains(name, "\x00") {
		return "", false
	}
	cleaned := path.Clean(name)
	if cleaned == "." || cleaned == ".." || strings.HasPrefix(cleaned, "../") || path.IsAbs(cleaned) {
		return "", false
	}
	return cleaned, true
}

func extractFile(root *os.Root, file *zip.File, target string, maxBytes int64) (int64, string, error) {
	if maxBytes < 0 || file.UncompressedSize64 > uint64(maxBytes) {
		return 0, "", ErrInvalidArchive
	}
	if err := root.MkdirAll(filepath.Dir(target), 0o700); err != nil {
		return 0, "", err
	}
	source, err := file.Open()
	if err != nil {
		return 0, "", ErrInvalidArchive
	}
	defer source.Close()
	destination, err := root.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return 0, "", err
	}
	hash := sha256.New()
	written, copyErr := io.Copy(io.MultiWriter(destination, hash), io.LimitReader(source, maxBytes+1))
	var syncErr error
	if copyErr == nil {
		syncErr = destination.Sync()
	}
	closeErr := destination.Close()
	if copyErr != nil {
		return 0, "", ErrInvalidArchive
	}
	if syncErr != nil {
		return 0, "", syncErr
	}
	if closeErr != nil {
		return 0, "", closeErr
	}
	if written > maxBytes {
		return 0, "", ErrInvalidArchive
	}
	return written, hex.EncodeToString(hash.Sum(nil)), nil
}

// checkDatabase opens a v7 SQLite entry the way the importer will.
func checkDatabase(ctx context.Context, pendingDir string, manifest Manifest) error {
	if manifest.FormatVersion != formatVersionV7 {
		return nil
	}
	version, err := sqliteimport.SourceVersion(ctx, filepath.Join(pendingDir, filepath.FromSlash(sqliteEntry)))
	if err != nil || version != manifest.SchemaVersion {
		return ErrInvalidArchive
	}
	return nil
}

func ReadPending(paths Paths) (*Pending, error) {
	raw, err := os.ReadFile(filepath.Join(paths.PendingDir(), pendingMarkerName))
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var marker pendingMarker
	if err := json.Unmarshal(raw, &marker); err != nil {
		return nil, err
	}
	return &Pending{Manifest: marker.Manifest, StagedAt: marker.StagedAt, Confirmed: marker.Confirmed}, nil
}

func CancelPending(paths Paths) error {
	return os.RemoveAll(paths.PendingDir())
}

// ConfirmPending is the durable authorization boundary. Uploading alone never
// authorizes a restore, including across an unrelated server restart.
func ConfirmPending(paths Paths) error {
	pending, err := ReadPending(paths)
	if err != nil {
		return err
	}
	if pending == nil {
		return os.ErrNotExist
	}
	return writePending(paths, pendingMarker{Manifest: pending.Manifest, StagedAt: pending.StagedAt, Confirmed: true})
}

func writePending(paths Paths, marker pendingMarker) error {
	data, err := json.Marshal(marker)
	if err != nil {
		return err
	}
	return writeAtomic(filepath.Join(paths.PendingDir(), pendingMarkerName), data)
}

func writeAtomic(target string, data []byte) error {
	file, err := os.CreateTemp(filepath.Dir(target), ".restore-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	if _, err := file.Write(data); err != nil {
		file.Close()
		return err
	}
	if err := file.Sync(); err != nil {
		file.Close()
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	if err := os.Rename(file.Name(), target); err != nil {
		return err
	}
	return syncDirectory(filepath.Dir(target))
}

func syncDirectory(path string) error {
	// Windows does not support flushing directory handles. Regular file writes
	// remain synced; directory metadata follows the filesystem journal there.
	if runtime.GOOS == "windows" {
		return nil
	}
	dir, err := os.Open(path)
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}
