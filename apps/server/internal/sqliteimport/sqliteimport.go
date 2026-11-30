// Package sqliteimport imports an OpenPost v7 SQLite database into an empty
// PostgreSQL database. It is the only code in OpenPost that reads SQLite.
package sqliteimport

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	_ "modernc.org/sqlite" // Registers the pure-Go "sqlite" database/sql driver.

	"github.com/openpost/backend/internal/database"
)

const (
	// MinSourceVersion is the last v7 migration of v7.0.0, the oldest SQLite
	// file this importer reads. Tables added later start empty, columns take
	// their defaults, and the data changes of the v7 migrations the file is
	// missing run after the copy.
	MinSourceVersion = database.OldestV7Migration
	// MaxSourceVersion is the final v7 migration (database.FinalV7Release).
	MaxSourceVersion = database.FinalV7Migration

	// BackupSuffix names the copy taken before anything else happens.
	BackupSuffix = ".pre-v8-backup"
	// MigratedSuffix names the SQLite file after a committed import.
	MigratedSuffix = ".migrated-to-postgres"

	// baselineVersion is the v7.43.2 schema that the data is copied into.
	baselineVersion int64 = 1
)

var (
	// ErrUnsupportedSource reports a SQLite file this importer cannot read.
	ErrUnsupportedSource = errors.New("unsupported SQLite database")
	// ErrTargetNotEmpty reports a PostgreSQL database that already has tables.
	ErrTargetNotEmpty = errors.New("the PostgreSQL database is not empty")
	// errCountMismatch reports a table whose copied rows differ from SQLite.
	errCountMismatch = errors.New("row count mismatch")
)

// Options control one import.
type Options struct {
	// DryRun does everything except COMMIT: the PostgreSQL database and the
	// SQLite file are left as they were.
	DryRun bool
	// Logf receives progress lines; log.Printf when nil.
	Logf func(format string, args ...any)

	// beforeVerify runs inside the transaction after the copy, for tests.
	beforeVerify func(context.Context, pgx.Tx) error
}

func (o Options) logf(format string, args ...any) {
	if o.Logf != nil {
		o.Logf(format, args...)
		return
	}
	log.Printf(format, args...)
}

// TableCount is the number of rows copied into one table.
type TableCount struct {
	Table string
	Rows  int64
}

// Result describes a finished import or dry run.
type Result struct {
	SourceVersion int64
	Tables        []TableCount
	// Skipped lists SQLite tables that have no PostgreSQL counterpart.
	Skipped      []TableCount
	BackupPath   string
	MigratedPath string
	Committed    bool
}

// Pending reports whether start-up would import the SQLite file at
// sqlitePath: the file exists and the PostgreSQL database at targetURL has no
// schema at all.
func Pending(ctx context.Context, sqlitePath, targetURL string) (bool, error) {
	if strings.TrimSpace(sqlitePath) == "" {
		return false, nil
	}
	if info, err := os.Stat(sqlitePath); errors.Is(err, fs.ErrNotExist) {
		return false, nil
	} else if err != nil {
		return false, fmt.Errorf("inspect v7 SQLite database %s: %w", sqlitePath, err)
	} else if !info.Mode().IsRegular() {
		return false, nil
	}
	pool, err := database.OpenPool(ctx, targetURL, "migrate")
	if err != nil {
		return false, err
	}
	defer pool.Close()
	return isEmpty(ctx, pool)
}

// ReadSource opens the SQLite file at path read-only and calls read with one
// read transaction on it. has reports whether a table has a column, since
// older v7 files lack tables and columns that later releases added.
func ReadSource(ctx context.Context, path string, read func(ctx context.Context, source *sql.Tx, has func(table, column string) bool) error) error {
	source, err := openSource(path)
	if err != nil {
		return err
	}
	defer func() { _ = source.Close() }()
	tx, err := source.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("read the SQLite database: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	tables, err := sqliteTables(ctx, tx)
	if err != nil {
		return err
	}
	columns := map[string]map[string]bool{}
	for lower, name := range tables {
		if columns[lower], err = sqliteColumns(ctx, tx, name); err != nil {
			return err
		}
	}
	return read(ctx, tx, func(table, column string) bool {
		return columns[strings.ToLower(table)][strings.ToLower(column)]
	})
}

type querier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// isEmpty reports whether the current schema has no relations or functions
// of its own (extensions do not count).
func isEmpty(ctx context.Context, db querier) (bool, error) {
	var objects int64
	err := db.QueryRow(ctx, `
		SELECT
			(SELECT count(*) FROM pg_class c
				JOIN pg_namespace n ON n.oid = c.relnamespace
				WHERE n.nspname = current_schema()
				AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
				AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e'))
			+
			(SELECT count(*) FROM pg_proc p
				JOIN pg_namespace n ON n.oid = p.pronamespace
				WHERE n.nspname = current_schema()
				AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e'))
	`).Scan(&objects)
	if err != nil {
		return false, fmt.Errorf("inspect the PostgreSQL database: %w", err)
	}
	return objects == 0, nil
}

// Import copies the v7 SQLite file at sqlitePath into the empty PostgreSQL
// database at targetURL, then applies the remaining migrations. A failure
// rolls back and leaves the SQLite file untouched; a committed import renames
// it with MigratedSuffix and keeps the BackupSuffix copy.
func Import(ctx context.Context, sqlitePath, targetURL string, options Options) (Result, error) {
	started := time.Now()
	if _, err := os.Stat(sqlitePath); err != nil {
		return Result{}, fmt.Errorf("open v7 SQLite database: %w", err)
	}
	backup, err := backupSource(ctx, sqlitePath, options)
	if err != nil {
		return Result{}, err
	}

	pool, err := database.OpenPool(ctx, targetURL, "migrate")
	if err != nil {
		return Result{}, err
	}
	defer pool.Close()
	tx, err := pool.Begin(ctx)
	if err != nil {
		return Result{}, fmt.Errorf("connect to PostgreSQL: %w", err)
	}
	defer func() { _ = tx.Rollback(context.WithoutCancel(ctx)) }()
	empty, err := isEmpty(ctx, tx)
	if err != nil {
		return Result{}, err
	}
	if !empty {
		return Result{}, fmt.Errorf("%w: import into an empty database only", ErrTargetNotEmpty)
	}

	result, err := Load(ctx, tx, sqlitePath, options)
	if err != nil {
		return result, err
	}
	result.BackupPath = backup
	if options.DryRun {
		if err := tx.Rollback(ctx); err != nil {
			return result, fmt.Errorf("roll back dry run: %w", err)
		}
		options.logf("Dry run finished in %s; nothing was committed", time.Since(started).Round(time.Millisecond))
		return result, nil
	}
	if err := tx.Commit(ctx); err != nil {
		return result, fmt.Errorf("commit the import: %w", err)
	}
	result.Committed = true
	options.logf("Imported %d tables from %s in %s", len(result.Tables), sqlitePath, time.Since(started).Round(time.Millisecond))

	// The data now lives in PostgreSQL. Rename before the remaining migrations
	// so a later migration failure cannot trigger a second import attempt.
	migrated, err := renameMigrated(sqlitePath)
	if err != nil {
		return result, err
	}
	result.MigratedPath = migrated
	options.logf("Renamed the v7 SQLite database to %s; the backup is %s", migrated, backup)

	db, err := database.Open(targetURL, "migrate")
	if err != nil {
		return result, err
	}
	defer func() { _ = db.Close() }()
	if err := database.Migrate(ctx, db); err != nil {
		return result, fmt.Errorf("apply migrations after the import: %w", err)
	}
	return result, nil
}

// Load creates the v7.43.2 schema inside tx and copies every table of the
// SQLite file into it in foreign-key order, then verifies the row counts. The
// caller owns the transaction and must start from an empty schema.
func Load(ctx context.Context, tx pgx.Tx, sqlitePath string, options Options) (Result, error) {
	source, err := openSource(sqlitePath)
	if err != nil {
		return Result{}, err
	}
	defer func() { _ = source.Close() }()
	if err := checkIntegrity(ctx, source); err != nil {
		return Result{}, err
	}
	version, err := sourceVersion(ctx, source)
	if err != nil {
		return Result{}, err
	}
	result := Result{SourceVersion: version}
	options.logf("Importing v7 SQLite database at migration %d", version)

	if err := database.ApplySchemaTx(ctx, tx, []int64{baselineVersion}); err != nil {
		return result, err
	}
	// The source stays still while it is read: one read transaction.
	sourceTx, err := source.BeginTx(ctx, nil)
	if err != nil {
		return result, fmt.Errorf("read the SQLite database: %w", err)
	}
	defer func() { _ = sourceTx.Rollback() }()

	plan, err := planCopy(ctx, tx, sourceTx)
	if err != nil {
		return result, err
	}
	result.Skipped = plan.skipped
	logSkippedTables(plan.skipped, options)
	if result.Tables, err = copyPlanned(ctx, tx, sourceTx, plan, options); err != nil {
		return result, err
	}
	if err := database.ResetSequencesTx(ctx, tx); err != nil {
		return result, err
	}
	if options.beforeVerify != nil {
		if err := options.beforeVerify(ctx, tx); err != nil {
			return result, err
		}
	}
	if err := verifyCounts(ctx, tx, plan); err != nil {
		return result, err
	}
	if err := catchUp(ctx, tx, sourceTx); err != nil {
		return result, err
	}
	return result, nil
}

func logSkippedTables(skipped []TableCount, options Options) {
	for _, table := range skipped {
		if table.Rows > 0 && table.Table != "schema_migrations" {
			options.logf("Skipped SQLite table %s (%d rows): OpenPost v8 has no such table", table.Table, table.Rows)
		}
	}
}

// copyPlanned copies every planned table and checks each count. Foreign keys
// that cannot be ordered are dropped for the copy and restored after it, which
// validates the copied rows against them.
func copyPlanned(ctx context.Context, tx pgx.Tx, sourceTx *sql.Tx, plan copyPlan, options Options) ([]TableCount, error) {
	for _, constraint := range plan.deferred {
		if _, err := tx.Exec(ctx, fmt.Sprintf("ALTER TABLE %s DROP CONSTRAINT %s",
			pgx.Identifier{constraint.Table}.Sanitize(), pgx.Identifier{constraint.Name}.Sanitize())); err != nil {
			return nil, fmt.Errorf("defer foreign key %s: %w", constraint.Name, err)
		}
	}
	counts := make([]TableCount, 0, len(plan.tables))
	for _, table := range plan.tables {
		copied, err := copyTable(ctx, tx, sourceTx, table, options)
		if err != nil {
			return nil, err
		}
		if copied != table.SourceRows {
			return nil, fmt.Errorf("%w in table %s: SQLite has %d rows, copied %d", errCountMismatch, table.Name, table.SourceRows, copied)
		}
		counts = append(counts, TableCount{Table: table.Name, Rows: copied})
	}
	for _, constraint := range plan.deferred {
		if _, err := tx.Exec(ctx, fmt.Sprintf("ALTER TABLE %s ADD CONSTRAINT %s %s",
			pgx.Identifier{constraint.Table}.Sanitize(), pgx.Identifier{constraint.Name}.Sanitize(), constraint.Definition)); err != nil {
			return nil, fmt.Errorf("restore foreign key %s on %s: %w", constraint.Name, constraint.Table, err)
		}
	}
	return counts, nil
}

// catchUp runs the data changes of the v7 migrations the SQLite file is
// missing (schema file 0003) on the copied rows. 0003 reads the file's v7
// history from a temporary schema_migrations that the commit drops.
func catchUp(ctx context.Context, tx pgx.Tx, source *sql.Tx) error {
	versions, err := sourceMigrationHistory(ctx, source)
	if err != nil {
		return fmt.Errorf("read the SQLite migration history: %w", err)
	}
	if _, err := tx.Exec(ctx, `CREATE TEMP TABLE schema_migrations (
		version BIGINT PRIMARY KEY,
		applied_at BIGINT NOT NULL
	) ON COMMIT DROP`); err != nil {
		return fmt.Errorf("stage the v7 migration history: %w", err)
	}
	if _, err := tx.Exec(ctx, "INSERT INTO schema_migrations (version, applied_at) SELECT unnest($1::bigint[]), 0", versions); err != nil {
		return fmt.Errorf("stage the v7 migration history: %w", err)
	}
	return database.ApplySchemaTx(ctx, tx, []int64{database.V7CatchUpVersion})
}

func sourceMigrationHistory(ctx context.Context, source *sql.Tx) ([]int64, error) {
	rows, err := source.QueryContext(ctx, "SELECT version FROM schema_migrations")
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var versions []int64
	for rows.Next() {
		var version int64
		if err := rows.Scan(&version); err != nil {
			return nil, err
		}
		versions = append(versions, version)
	}
	return versions, rows.Err()
}

func openSource(path string) (*sql.DB, error) {
	db, err := sql.Open("sqlite", sqliteDSN(path, "mode=ro&_pragma=busy_timeout(5000)"))
	if err != nil {
		return nil, fmt.Errorf("open v7 SQLite database: %w", err)
	}
	db.SetMaxOpenConns(1)
	return db, nil
}

func sqliteDSN(path, query string) string {
	absolute, err := filepath.Abs(path)
	if err != nil {
		absolute = path
	}
	return "file:" + (&url.URL{Path: filepath.ToSlash(absolute)}).EscapedPath() + "?" + query
}

func checkIntegrity(ctx context.Context, source *sql.DB) error {
	var result string
	if err := source.QueryRowContext(ctx, "PRAGMA quick_check").Scan(&result); err != nil {
		return fmt.Errorf("%w: cannot read the SQLite file: %w", ErrUnsupportedSource, err)
	}
	if result != "ok" {
		return fmt.Errorf("%w: the SQLite integrity check failed: %s", ErrUnsupportedSource, result)
	}
	return nil
}

func sourceVersion(ctx context.Context, source *sql.DB) (int64, error) {
	var version sql.NullInt64
	if err := source.QueryRowContext(ctx, "SELECT max(version) FROM schema_migrations").Scan(&version); err != nil {
		return 0, fmt.Errorf("%w: it has no OpenPost v7 migration history: %w", ErrUnsupportedSource, err)
	}
	switch {
	case !version.Valid || version.Int64 < MinSourceVersion:
		return 0, fmt.Errorf("%w: it was last migrated by an OpenPost older than v7.0 (migration %d). Start OpenPost %s once against it, wait until it is serving, stop it, then start v8",
			ErrUnsupportedSource, version.Int64, database.FinalV7Release)
	case version.Int64 > MaxSourceVersion:
		return 0, fmt.Errorf("%w: its migration %d is newer than OpenPost %s", ErrUnsupportedSource, version.Int64, database.FinalV7Release)
	}
	return version.Int64, nil
}

// SourceVersion opens a v7 SQLite file read-only and returns its last v7
// migration, failing as Import would for an unreadable or unsupported file.
func SourceVersion(ctx context.Context, path string) (int64, error) {
	source, err := openSource(path)
	if err != nil {
		return 0, err
	}
	defer func() { _ = source.Close() }()
	if err := checkIntegrity(ctx, source); err != nil {
		return 0, err
	}
	return sourceVersion(ctx, source)
}

// backupSource checkpoints the WAL when the file is writable and copies the
// database to path+BackupSuffix. A read-only file keeps its WAL, which is
// copied beside the backup.
func backupSource(ctx context.Context, path string, options Options) (string, error) {
	if writable, err := sql.Open("sqlite", sqliteDSN(path, "_pragma=busy_timeout(5000)")); err == nil {
		if _, err := writable.ExecContext(ctx, "PRAGMA wal_checkpoint(TRUNCATE)"); err != nil {
			options.logf("Could not checkpoint the SQLite WAL (%v); copying it with the backup", err)
		}
		_ = writable.Close()
	}
	backup := path + BackupSuffix
	if err := copyFile(path, backup); err != nil {
		return "", fmt.Errorf("back up the v7 SQLite database: %w", err)
	}
	for _, suffix := range []string{"-wal"} {
		info, err := os.Stat(path + suffix)
		if err != nil || info.Size() == 0 {
			_ = os.Remove(backup + suffix)
			continue
		}
		if err := copyFile(path+suffix, backup+suffix); err != nil {
			return "", fmt.Errorf("back up the v7 SQLite WAL: %w", err)
		}
	}
	options.logf("Backed up the v7 SQLite database to %s", backup)
	return backup, nil
}

func copyFile(source, target string) error {
	in, err := os.Open(source)
	if err != nil {
		return err
	}
	defer func() { _ = in.Close() }()
	out, err := os.CreateTemp(filepath.Dir(target), "."+filepath.Base(target)+".*")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(out.Name()) }()
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		return err
	}
	if err := out.Sync(); err != nil {
		_ = out.Close()
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	return os.Rename(out.Name(), target)
}

func renameMigrated(path string) (string, error) {
	target := path + MigratedSuffix
	if err := os.Rename(path, target); err != nil {
		return "", fmt.Errorf("rename the imported SQLite database: %w", err)
	}
	// An empty WAL and the shared-memory index can go; a WAL with content
	// stays with the database it belongs to.
	if info, err := os.Stat(path + "-wal"); err == nil && info.Size() == 0 {
		_ = os.Remove(path + "-wal")
		_ = os.Remove(path + "-shm")
	}
	for _, suffix := range []string{"-wal", "-shm"} {
		if _, err := os.Stat(path + suffix); err == nil {
			if err := os.Rename(path+suffix, target+suffix); err != nil {
				return target, fmt.Errorf("rename the imported SQLite %s file: %w", suffix, err)
			}
		}
	}
	return target, nil
}
