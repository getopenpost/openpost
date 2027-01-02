package database

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"database/sql/driver"
	"embed"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"regexp"
	"sort"
	"strconv"
	"sync"
	"time"

	"github.com/uptrace/bun"
)

//go:embed schema/*.sql
var embeddedSchema embed.FS

const (
	// migrationLockID is the session advisory lock every migrating process
	// takes, so concurrent starts apply each file once.
	migrationLockID int64 = 0x4f70656e506f7374

	// baselineVersion is the v7.43.2 schema. v7 databases adopt it without
	// running it; 0003 replays the v7 migrations an older one is missing.
	baselineVersion int64 = 1

	// OldestV7Migration is the last migration of v7.0.0, the oldest v7
	// database that v8 upgrades by itself.
	OldestV7Migration int64 = 144
	// FinalV7Migration is the last entry v7 wrote to schema_migrations, by
	// FinalV7Release. Migration 185 only changed data, so a database at 185
	// has the v7.43.2 schema that 0001 holds; 0063 repeats its data change.
	FinalV7Migration int64 = 185
	// FinalV7Release is the v7 release that ran FinalV7Migration.
	FinalV7Release = "v7.45.0"
	// V7CatchUpVersion is the schema file that replays the v7 migrations an
	// older v7 database is missing.
	V7CatchUpVersion int64 = 3
)

// ErrV7SchemaTooOld reports a database from before v7.0. Only v7 can bring it
// forward.
var ErrV7SchemaTooOld = errors.New("database was created by an OpenPost older than v7.0")

// ErrSchemaMissing means a non-migrating role started before the upgrade.
var ErrSchemaMissing = errors.New("database schema is incomplete")

// ErrUnknownSchema indicates an incompatible build, never a migration to replay.
var ErrUnknownSchema = errors.New("database was migrated by a newer or different build")

// MigrationError identifies the embedded schema file that failed without
// exposing database names, SQL fragments or record values to diagnostics.
type MigrationError struct {
	Version int64
	Err     error
}

func (e *MigrationError) Error() string { return e.Err.Error() }
func (e *MigrationError) Unwrap() error { return e.Err }

var schemaFileName = regexp.MustCompile(`^(\d{4})_[a-z0-9_]+\.sql$`)

// schemaFile is one ordered migration. Each runs in its own transaction.
type schemaFile struct {
	Version int64
	Name    string
	SQL     string
}

// Migrate brings the database to the schema shipped in this binary.
func Migrate(ctx context.Context, db *bun.DB) error {
	files, err := loadSchemaFiles(schemaFS())
	if err != nil {
		return err
	}
	return migrate(ctx, db, files)
}

// RequireCurrentSchema keeps long-lived web and worker roles from serving
// against a schema that the migrate role has not finished.
func RequireCurrentSchema(ctx context.Context, db *bun.DB) error {
	files, err := loadSchemaFiles(schemaFS())
	if err != nil {
		return err
	}
	if err := requireApplied(ctx, db, files); err != nil {
		return fmt.Errorf("database schema is not current; run openpost migrate first: %w", err)
	}
	return nil
}

// LatestSchemaVersion is the highest schema version shipped in this binary.
func LatestSchemaVersion() (int64, error) {
	files, err := loadSchemaFiles(schemaFS())
	if err != nil {
		return 0, err
	}
	return files[len(files)-1].Version, nil
}

var (
	schemaHashOnce  sync.Once
	schemaHashValue string
	schemaHashErr   error
)

// SchemaHash returns a deterministic SHA-256 hex digest of all embedded SQL
// schema migrations, allowing test runners to reuse one migrated template
// database across packages and runs when the schema has not changed.
func SchemaHash() (string, error) {
	schemaHashOnce.Do(func() {
		files, err := loadSchemaFiles(schemaFS())
		if err != nil {
			schemaHashErr = err
			return
		}
		h := sha256.New()
		for _, f := range files {
			fmt.Fprintf(h, "%04d:%s\x00", f.Version, f.Name)
			h.Write([]byte(f.SQL))
			h.Write([]byte{0})
		}
		schemaHashValue = hex.EncodeToString(h.Sum(nil))
	})
	return schemaHashValue, schemaHashErr
}

func schemaFS() fs.FS {
	sub, err := fs.Sub(embeddedSchema, "schema")
	if err != nil {
		panic(err) // The embed pattern guarantees the directory.
	}
	return sub
}

// loadSchemaFiles reads NNNN_name.sql files in version order. Versions must be
// unique and start at the baseline; gaps are allowed so parallel work can
// reserve number ranges.
func loadSchemaFiles(fsys fs.FS) ([]schemaFile, error) {
	entries, err := fs.ReadDir(fsys, ".")
	if err != nil {
		return nil, fmt.Errorf("read schema files: %w", err)
	}
	files := make([]schemaFile, 0, len(entries))
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		match := schemaFileName.FindStringSubmatch(entry.Name())
		if match == nil {
			return nil, fmt.Errorf("schema file %q must be named NNNN_name.sql", entry.Name())
		}
		version, err := strconv.ParseInt(match[1], 10, 64)
		if err != nil {
			return nil, fmt.Errorf("schema file %q: %w", entry.Name(), err)
		}
		body, err := fs.ReadFile(fsys, entry.Name())
		if err != nil {
			return nil, fmt.Errorf("read schema file %q: %w", entry.Name(), err)
		}
		files = append(files, schemaFile{Version: version, Name: entry.Name(), SQL: string(body)})
	}
	if len(files) == 0 {
		return nil, errors.New("no schema files")
	}
	sort.Slice(files, func(i, j int) bool { return files[i].Version < files[j].Version })
	if files[0].Version != baselineVersion {
		return nil, fmt.Errorf("schema file %q comes before the baseline: want version %04d first", files[0].Name, baselineVersion)
	}
	for i := 1; i < len(files); i++ {
		if files[i].Version == files[i-1].Version {
			return nil, fmt.Errorf("schema files %q and %q share version %04d", files[i-1].Name, files[i].Name, files[i].Version)
		}
	}
	return files, nil
}

func acquireMigrationLock(ctx context.Context, conn *sql.Conn) error {
	// Bound waits on a second upgrader or an old process holding a table.
	// Keep any operator-supplied lock timeout and leave index builds unbounded.
	if _, err := conn.ExecContext(ctx, `SELECT set_config('lock_timeout','2min',false)
		WHERE current_setting('lock_timeout')='0'`); err != nil {
		return fmt.Errorf("set migration lock timeout: %w", err)
	}
	var acquired bool
	if err := conn.QueryRowContext(ctx, "SELECT pg_try_advisory_lock($1)", migrationLockID).Scan(&acquired); err != nil {
		return fmt.Errorf("check migration lock: %w", err)
	}
	if acquired {
		return nil
	}
	log.Print("Waiting for another OpenPost process to finish upgrading the database")
	if _, err := conn.ExecContext(ctx, "SELECT pg_advisory_lock($1)", migrationLockID); err != nil {
		return fmt.Errorf("acquire migration lock: %w", err)
	}
	return nil
}

func migrate(ctx context.Context, db *bun.DB, files []schemaFile) (err error) {
	conn, err := db.DB.Conn(ctx)
	if err != nil {
		return fmt.Errorf("open migration connection: %w", err)
	}
	defer func() { _ = conn.Close() }()

	// The migration session owns its lock timeout and temporary schema.
	// Do not return either to the application's pool.
	defer func() { _ = conn.Raw(func(any) error { return driver.ErrBadConn }) }()
	if err := acquireMigrationLock(ctx, conn); err != nil {
		return err
	}
	defer func() {
		releaseCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		if _, releaseErr := conn.ExecContext(releaseCtx, "SELECT pg_advisory_unlock($1)", migrationLockID); releaseErr != nil && err == nil {
			err = fmt.Errorf("release migration lock: %w", releaseErr)
		}
	}()

	if _, err := conn.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS schema_versions (
		version BIGINT PRIMARY KEY,
		name TEXT NOT NULL,
		applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
	)`); err != nil {
		return fmt.Errorf("create schema_versions: %w", err)
	}
	applied, err := appliedVersions(ctx, conn)
	if err != nil {
		return err
	}
	known := make(map[int64]bool, len(files))
	for _, file := range files {
		known[file.Version] = true
	}
	for version := range applied {
		if !known[version] {
			return fmt.Errorf("database has schema version %d, which this OpenPost binary does not know; %w", version, ErrUnknownSchema)
		}
	}
	if !applied[baselineVersion] {
		adopted, err := adoptV7Schema(ctx, conn, files[0])
		if err != nil {
			return err
		}
		applied[baselineVersion] = adopted
	}

	for _, file := range files {
		if applied[file.Version] {
			continue
		}
		started := time.Now()
		if err := applySchemaFile(ctx, conn, file); err != nil {
			return &MigrationError{Version: file.Version, Err: err}
		}
		log.Printf("Applied schema %s in %s", file.Name, time.Since(started).Round(time.Millisecond))
	}
	return nil
}

func appliedVersions(ctx context.Context, conn *sql.Conn) (map[int64]bool, error) {
	rows, err := conn.QueryContext(ctx, "SELECT version FROM schema_versions")
	if err != nil {
		return nil, fmt.Errorf("read schema_versions: %w", err)
	}
	defer func() { _ = rows.Close() }()
	applied := map[int64]bool{}
	for rows.Next() {
		var version int64
		if err := rows.Scan(&version); err != nil {
			return nil, fmt.Errorf("read schema_versions: %w", err)
		}
		applied[version] = true
	}
	return applied, rows.Err()
}

// adoptV7Schema records the baseline as applied when the database holds a v7
// schema from v7.0.0 onward; 0003 brings an older v7 schema to v7.43.2. A
// database without v7 history gets the baseline from the normal file loop.
func adoptV7Schema(ctx context.Context, conn *sql.Conn, baseline schemaFile) (bool, error) {
	var hasV7History bool
	if err := conn.QueryRowContext(ctx, "SELECT to_regclass('schema_migrations') IS NOT NULL").Scan(&hasV7History); err != nil {
		return false, fmt.Errorf("detect v7 schema history: %w", err)
	}
	if !hasV7History {
		return false, nil
	}
	var latestV7 sql.NullInt64
	if err := conn.QueryRowContext(ctx, "SELECT max(version) FROM schema_migrations").Scan(&latestV7); err != nil {
		return false, fmt.Errorf("read v7 schema history: %w", err)
	}
	switch {
	case !latestV7.Valid || latestV7.Int64 < OldestV7Migration:
		return false, fmt.Errorf(
			"%w: it is at migration %d and OpenPost v8 upgrades v7.0.0 (migration %d) and later. Start OpenPost %s once against this database, wait until it is serving, stop it, then start v8",
			ErrV7SchemaTooOld, latestV7.Int64, OldestV7Migration, FinalV7Release,
		)
	case latestV7.Int64 > FinalV7Migration:
		return false, fmt.Errorf("database is at v7 migration %d, newer than OpenPost %s (migration %d): %w", latestV7.Int64, FinalV7Release, FinalV7Migration, ErrUnknownSchema)
	}
	if _, err := conn.ExecContext(ctx,
		"INSERT INTO schema_versions (version, name) VALUES ($1, $2)",
		baseline.Version, baseline.Name,
	); err != nil {
		return false, fmt.Errorf("record adopted v7 schema: %w", err)
	}
	log.Printf("Adopted the OpenPost v7 schema at v7 migration %d as %s", latestV7.Int64, baseline.Name)
	return true, nil
}

func applySchemaFile(ctx context.Context, conn *sql.Conn, file schemaFile) (err error) {
	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin schema %s: %w", file.Name, err)
	}
	defer func() {
		if err != nil {
			_ = tx.Rollback()
		}
	}()
	// No arguments: pgx sends the file over the simple protocol, which accepts
	// several statements, and nothing rewrites placeholders in it.
	if _, err := tx.ExecContext(ctx, file.SQL); err != nil {
		return fmt.Errorf("apply schema %s: %w", file.Name, err)
	}
	if _, err := tx.ExecContext(ctx,
		"INSERT INTO schema_versions (version, name) VALUES ($1, $2)",
		file.Version, file.Name,
	); err != nil {
		return fmt.Errorf("record schema %s: %w", file.Name, err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit schema %s: %w", file.Name, err)
	}
	return nil
}

func requireApplied(ctx context.Context, db bun.IDB, files []schemaFile) error {
	var exists bool
	if err := db.NewRaw("SELECT to_regclass('schema_versions') IS NOT NULL").Scan(ctx, &exists); err != nil {
		return fmt.Errorf("detect schema_versions: %w", err)
	}
	if !exists {
		return fmt.Errorf("schema_versions table is missing: %w", ErrSchemaMissing)
	}
	var versions []int64
	if err := db.NewRaw("SELECT version FROM schema_versions").Scan(ctx, &versions); err != nil {
		return fmt.Errorf("read schema_versions: %w", err)
	}
	applied := make(map[int64]bool, len(versions))
	for _, version := range versions {
		applied[version] = true
	}
	for _, file := range files {
		if !applied[file.Version] {
			return fmt.Errorf("schema %s has not been applied: %w", file.Name, ErrSchemaMissing)
		}
	}
	return nil
}
