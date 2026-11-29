package instancebackup

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const (
	// FormatVersion 2 holds one PostgreSQL COPY file per table.
	FormatVersion = 2
	// formatVersionV7 is a v7 backup, which holds a SQLite database.
	formatVersionV7 = 1

	driverPostgres = "postgres"
	driverSQLite   = "sqlite"

	manifestEntry = "manifest.json"
	tablePrefix   = "database/"
	tableSuffix   = ".copy"
	sqliteEntry   = "database/openpost.db"
	mediaPrefix   = "media/"

	pendingDirName     = "restore-pending"
	pendingMarkerName  = "pending.json"
	pendingUploadName  = "upload.zip"
	restorePointPrefix = "pre-restore-"
	restorePointBackup = "backup.zip"

	// bundledPostgresDir is the bundled PostgreSQL's folder in the data folder.
	bundledPostgresDir = "postgres"
)

var (
	restorePointNamePattern = regexp.MustCompile(`^pre-restore-\d{8}T\d{6}Z$`)
	tableNamePattern        = regexp.MustCompile(`^[a-z_][a-z0-9_]{0,62}$`)
)

// Table is one exported table: its COPY columns, rows and file digest.
type Table struct {
	Name    string   `json:"name"`
	Columns []string `json:"columns"`
	Rows    int64    `json:"rows"`
	Bytes   int64    `json:"bytes"`
	SHA256  string   `json:"sha256"`
}

type Manifest struct {
	FormatVersion  int       `json:"format_version"`
	CreatedAt      time.Time `json:"created_at"`
	AppVersion     string    `json:"app_version"`
	DatabaseDriver string    `json:"database_driver"`
	StorageDriver  string    `json:"storage_driver"`
	// SchemaVersion is the highest applied schema version (the last v7
	// migration in a v7 backup).
	SchemaVersion int64 `json:"schema_version"`
	// SchemaVersions are every applied v8 schema version.
	SchemaVersions []int64 `json:"schema_versions,omitempty"`
	Tables         []Table `json:"tables,omitempty"`
	// DatabaseBytes is the size of the database entries.
	DatabaseBytes int64 `json:"database_bytes"`
	// DatabaseSHA256 is the digest of a v7 SQLite entry.
	DatabaseSHA256           string `json:"database_sha256,omitempty"`
	MediaFiles               int    `json:"media_files"`
	MediaBytes               int64  `json:"media_bytes"`
	EncryptionKeyFingerprint string `json:"encryption_key_fingerprint"`
}

// Paths are the local folders a backup reads and replaces. DataDir holds the
// staging, export and restore-point folders; MediaDir is local media storage.
type Paths struct {
	DataDir  string
	MediaDir string
}

func (p Paths) PendingDir() string {
	return filepath.Join(p.DataDir, pendingDirName)
}

// Current describes this server, for compatibility checks.
type Current struct {
	StorageDriver            string
	SchemaVersions           []int64
	EncryptionKeyFingerprint string
}

func KeyFingerprint(key string) string {
	if key == "" {
		return ""
	}
	sum := sha256.Sum256([]byte("openpost-backup-key:" + key))
	return hex.EncodeToString(sum[:8])
}

// Validate rejects overlapping paths that would let replacing media remove
// staged input, recovery copies, the export workspace or the bundled database.
func (p Paths) Validate() error {
	dataDir, err := filepath.Abs(p.DataDir)
	if err != nil || p.DataDir == "" {
		return fmt.Errorf("backup requires a data directory")
	}
	media, err := filepath.Abs(p.MediaDir)
	if err != nil || p.MediaDir == "" {
		return fmt.Errorf("backup requires a media directory")
	}
	if resolved, err := filepath.EvalSymlinks(dataDir); err == nil {
		dataDir = resolved
	}
	if resolved, err := filepath.EvalSymlinks(media); err == nil {
		media = resolved
	}
	if relative, err := filepath.Rel(media, dataDir); err != nil || relative == "." || !strings.HasPrefix(relative, "..") {
		return fmt.Errorf("the data directory must be outside the media directory")
	}
	if overlapsBackupDirectory(dataDir, media) {
		return fmt.Errorf("media overlaps backup working directories")
	}
	return nil
}

func overlapsBackupDirectory(dataDir, media string) bool {
	relative, err := filepath.Rel(dataDir, media)
	if err != nil {
		return true
	}
	root := strings.Split(relative, string(filepath.Separator))[0]
	return root == pendingDirName || root == bundledPostgresDir || restorePointNamePattern.MatchString(root) || strings.HasPrefix(root, "backup-export-")
}
