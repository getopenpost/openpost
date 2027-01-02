package instancebackup

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"sort"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/uptrace/bun"

	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/sqliteimport"
)

type RestorePoint struct {
	Name      string
	CreatedAt time.Time
	Bytes     int64
}

// ApplyPending runs at startup, before migrations and before any worker,
// when a confirmed restore is staged. It saves the current data as a restore
// point once, replaces every table in one transaction, then replaces media.
// An interrupted restore repeats from the staged files on the next start;
// they stay unchanged until the restore completes.
func ApplyPending(ctx context.Context, db *bun.DB, paths Paths, current Current, now time.Time) (bool, error) {
	pending, err := ReadPending(paths)
	if err != nil {
		return false, fmt.Errorf("read staged restore: %w", err)
	}
	if pending == nil || !pending.Confirmed {
		return false, nil
	}
	if err := paths.Validate(); err != nil {
		return false, err
	}
	if err := checkCompatible(pending.Manifest, current); err != nil {
		return false, err
	}
	journal := filepath.Join(paths.PendingDir(), "applying.json")
	if _, err := os.Stat(journal); errors.Is(err, fs.ErrNotExist) {
		name, err := saveRestorePoint(ctx, db, paths, current, now)
		if err != nil {
			return false, fmt.Errorf("save the current data before restoring: %w", err)
		}
		raw, _ := json.Marshal(name)
		if err := writeAtomic(journal, raw); err != nil {
			return false, err
		}
		log.Printf("Saved the current data to %s before restoring", name)
	} else if err != nil {
		return false, err
	} else {
		log.Printf("Resuming an interrupted restore from the staged backup")
	}

	if err := withConn(ctx, db, func(conn *pgx.Conn) error {
		return restoreDatabase(ctx, conn, paths.PendingDir(), pending.Manifest)
	}); err != nil {
		return false, fmt.Errorf("restore the database: %w", err)
	}
	if err := replaceMedia(paths, filepath.Join(paths.PendingDir(), "media")); err != nil {
		return false, fmt.Errorf("restore media: %w", err)
	}
	// Removing the staged marker completes the restore.
	if err := os.Remove(filepath.Join(paths.PendingDir(), pendingMarkerName)); err != nil {
		return false, err
	}
	if err := syncDirectory(paths.PendingDir()); err != nil {
		return false, err
	}
	if err := os.RemoveAll(paths.PendingDir()); err != nil {
		log.Printf("restore applied but staging cleanup failed: %v", err)
	}
	return true, nil
}

// saveRestorePoint writes the current database and media as an ordinary
// backup ZIP into a new pre-restore folder.
func saveRestorePoint(ctx context.Context, db *bun.DB, paths Paths, current Current, now time.Time) (string, error) {
	name := restorePointPrefix + now.UTC().Format("20060102T150405Z")
	point := filepath.Join(paths.DataDir, name)
	// Never merge into or overwrite an existing recovery copy.
	if err := os.Mkdir(point, 0o700); err != nil {
		return "", err
	}
	file, err := os.OpenFile(filepath.Join(point, restorePointBackup), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		_ = os.RemoveAll(point)
		return "", err
	}
	_, err = WriteArchive(ctx, db, ExportOptions{
		AppVersion:               "pre-restore",
		StorageDriver:            current.StorageDriver,
		EncryptionKeyFingerprint: current.EncryptionKeyFingerprint,
		Paths:                    paths,
		Now:                      func() time.Time { return now },
	}, file)
	if err == nil {
		err = file.Sync()
	}
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		_ = os.RemoveAll(point)
		return "", err
	}
	return name, syncTreeDirectories(point)
}

// restoreDatabase replaces the application schema and its rows in one
// transaction, so a failure leaves the current database as it was.
func restoreDatabase(ctx context.Context, conn *pgx.Conn, pendingDir string, manifest Manifest) error {
	// Schema files may create session-temporary helpers; a pooled session
	// can still hold them from an earlier run.
	if _, err := conn.Exec(ctx, "DISCARD TEMP"); err != nil {
		return err
	}
	tx, err := conn.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(context.WithoutCancel(ctx)) }()
	if err := dropApplicationObjects(ctx, tx); err != nil {
		return err
	}
	if manifest.FormatVersion == formatVersionV7 {
		if _, err := sqliteimport.Load(ctx, tx, filepath.Join(pendingDir, filepath.FromSlash(sqliteEntry)), sqliteimport.Options{}); err != nil {
			return err
		}
		return tx.Commit(ctx)
	}
	if err := database.ApplySchemaTx(ctx, tx, manifest.SchemaVersions); err != nil {
		return err
	}
	if err := loadTables(ctx, tx, pendingDir, manifest.Tables); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// dropApplicationObjects removes every table, view, sequence, routine, text
// search object and type of the current schema that no extension owns. Extensions stay, because the
// database role may not be allowed to create them again.
func dropApplicationObjects(ctx context.Context, tx pgx.Tx) error {
	rows, err := tx.Query(ctx, `
		SELECT format('DROP %s IF EXISTS %I.%I CASCADE',
			CASE c.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' WHEN 'S' THEN 'SEQUENCE' ELSE 'TABLE' END,
			n.nspname, c.relname)
		FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
		WHERE n.nspname = current_schema() AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
			AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype IN ('e', 'a', 'i'))
		UNION ALL
		SELECT format('DROP ROUTINE IF EXISTS %s CASCADE', p.oid::regprocedure)
		FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
		WHERE n.nspname = current_schema() AND p.prokind IN ('f', 'p')
			AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
		UNION ALL
		SELECT format('DROP TEXT SEARCH CONFIGURATION IF EXISTS %I.%I CASCADE', n.nspname, c.cfgname)
		FROM pg_ts_config c JOIN pg_namespace n ON n.oid = c.cfgnamespace
		WHERE n.nspname = current_schema()
			AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')
		UNION ALL
		SELECT format('DROP TEXT SEARCH DICTIONARY IF EXISTS %I.%I CASCADE', n.nspname, c.dictname)
		FROM pg_ts_dict c JOIN pg_namespace n ON n.oid = c.dictnamespace
		WHERE n.nspname = current_schema()
			AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')
		UNION ALL
		SELECT format('DROP %s IF EXISTS %I.%I CASCADE', CASE t.typtype WHEN 'd' THEN 'DOMAIN' ELSE 'TYPE' END, n.nspname, t.typname)
		FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
		WHERE n.nspname = current_schema()
			AND (t.typtype IN ('e', 'd', 'r', 'm') OR (t.typtype = 'c' AND EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = t.typrelid AND c.relkind = 'c')))
			AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = t.oid AND d.deptype IN ('e', 'i'))`)
	if err != nil {
		return fmt.Errorf("list the current schema: %w", err)
	}
	statements, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return fmt.Errorf("list the current schema: %w", err)
	}
	for _, statement := range statements {
		if _, err := tx.Exec(ctx, statement); err != nil {
			return fmt.Errorf("clear the current schema: %w", err)
		}
	}
	return nil
}

// loadTables copies every table file back with foreign keys lifted for the
// copy and validated again before the counts are checked.
func loadTables(ctx context.Context, tx pgx.Tx, pendingDir string, tables []Table) error {
	rows, err := tx.Query(ctx, `
		SELECT child.relname, con.conname, pg_get_constraintdef(con.oid)
		FROM pg_constraint con
		JOIN pg_class child ON child.oid = con.conrelid
		JOIN pg_namespace n ON n.oid = child.relnamespace
		WHERE con.contype = 'f' AND n.nspname = current_schema()`)
	if err != nil {
		return fmt.Errorf("list foreign keys: %w", err)
	}
	type foreignKey struct{ table, name, definition string }
	keys, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (foreignKey, error) {
		var key foreignKey
		err := row.Scan(&key.table, &key.name, &key.definition)
		return key, err
	})
	if err != nil {
		return fmt.Errorf("list foreign keys: %w", err)
	}
	for _, key := range keys {
		if _, err := tx.Exec(ctx, fmt.Sprintf("ALTER TABLE %s DROP CONSTRAINT %s", pgx.Identifier{key.table}.Sanitize(), pgx.Identifier{key.name}.Sanitize())); err != nil {
			return fmt.Errorf("lift foreign key %s: %w", key.name, err)
		}
	}
	for _, table := range tables {
		file, err := os.Open(filepath.Join(pendingDir, filepath.FromSlash(tablePrefix+table.Name+tableSuffix)))
		if err != nil {
			return err
		}
		tag, err := tx.Conn().PgConn().CopyFrom(ctx, file, copyStatement(table, "FROM STDIN"))
		_ = file.Close()
		if err != nil {
			return fmt.Errorf("restore table %s: %w", table.Name, err)
		}
		if tag.RowsAffected() != table.Rows {
			return fmt.Errorf("restore table %s: the backup lists %d rows, copied %d", table.Name, table.Rows, tag.RowsAffected())
		}
	}
	for _, key := range keys {
		if _, err := tx.Exec(ctx, fmt.Sprintf("ALTER TABLE %s ADD CONSTRAINT %s %s", pgx.Identifier{key.table}.Sanitize(), pgx.Identifier{key.name}.Sanitize(), key.definition)); err != nil {
			return fmt.Errorf("restore foreign key %s on %s: %w", key.name, key.table, err)
		}
	}
	if err := database.ResetSequencesTx(ctx, tx); err != nil {
		return err
	}
	for _, table := range tables {
		var count int64
		if err := tx.QueryRow(ctx, "SELECT count(*) FROM "+pgx.Identifier{table.Name}.Sanitize()).Scan(&count); err != nil {
			return fmt.Errorf("count table %s: %w", table.Name, err)
		}
		if count != table.Rows {
			return fmt.Errorf("restore table %s: the backup lists %d rows, the database has %d", table.Name, table.Rows, count)
		}
	}
	return nil
}

func replaceMedia(paths Paths, mediaSource string) error {
	if paths.MediaDir == "" {
		return nil
	}
	// Preserve the configured root, which may be a mounted volume.
	if err := os.MkdirAll(paths.MediaDir, 0o700); err != nil {
		return err
	}
	entries, err := os.ReadDir(paths.MediaDir)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	for _, entry := range entries {
		if err := os.RemoveAll(filepath.Join(paths.MediaDir, entry.Name())); err != nil {
			return err
		}
	}
	if err := copyOptionalTree(mediaSource, paths.MediaDir); err != nil {
		return err
	}
	return syncTreeDirectories(paths.MediaDir)
}

func copyOptionalTree(source, destination string) error {
	if source == "" {
		return nil
	}
	if _, err := os.Stat(source); errors.Is(err, fs.ErrNotExist) {
		return nil
	} else if err != nil {
		return err
	}
	return copyTree(source, destination)
}

func copyTree(source, destination string) error {
	// Follow the configured root once; preserve symlink entries inside the tree.
	// In particular a symlinked media mount must yield independent snapshot bytes.
	resolved, err := filepath.EvalSymlinks(source)
	if err != nil {
		return err
	}
	source = resolved
	err = filepath.WalkDir(source, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		relative, err := filepath.Rel(source, path)
		if err != nil {
			return err
		}
		target := filepath.Join(destination, relative)
		if entry.IsDir() {
			return os.MkdirAll(target, 0o700)
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
			return err
		}
		if entry.Type()&fs.ModeSymlink != 0 {
			link, err := os.Readlink(path)
			if err != nil {
				return err
			}
			return os.Symlink(link, target) //nolint:gosec // The operator copies folders of their own stopped server.
		}
		if !entry.Type().IsRegular() {
			return fmt.Errorf("cannot copy %s: unsupported file type", path)
		}
		return copyRegularFile(path, target)
	})
	if err != nil {
		return err
	}
	return syncTreeDirectories(destination)
}

func copyRegularFile(source, target string) error {
	in, err := os.Open(source)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.CreateTemp(filepath.Dir(target), ".restore-*")
	if err != nil {
		return err
	}
	defer os.Remove(out.Name())
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	if err := out.Sync(); err != nil {
		out.Close()
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	if err := os.Rename(out.Name(), target); err != nil {
		return err
	}
	return syncDirectory(filepath.Dir(target))
}

// Sync children before their parents, including the entry for the root itself,
// before publishing a journal that promises the recovery copy is complete.
func syncTreeDirectories(root string) error {
	resolved, err := filepath.EvalSymlinks(root)
	if err != nil {
		return err
	}
	root = resolved
	var directories []string
	if err := filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			directories = append(directories, path)
		}
		return nil
	}); err != nil {
		return err
	}
	for index := len(directories) - 1; index >= 0; index-- {
		if err := syncDirectory(directories[index]); err != nil {
			return err
		}
	}
	return syncDirectory(filepath.Dir(root))
}

func ListRestorePoints(paths Paths) ([]RestorePoint, error) {
	entries, err := os.ReadDir(paths.DataDir)
	if err != nil {
		return nil, err
	}
	var points []RestorePoint
	for _, entry := range entries {
		if !entry.IsDir() || !restorePointNamePattern.MatchString(entry.Name()) {
			continue
		}
		createdAt, err := time.Parse("20060102T150405Z", entry.Name()[len(restorePointPrefix):])
		if err != nil {
			continue
		}
		points = append(points, RestorePoint{
			Name:      entry.Name(),
			CreatedAt: createdAt,
			Bytes:     directorySize(filepath.Join(paths.DataDir, entry.Name())),
		})
	}
	sort.Slice(points, func(i, j int) bool { return points[i].CreatedAt.After(points[j].CreatedAt) })
	return points, nil
}

func DeleteRestorePoint(paths Paths, name string) error {
	if !restorePointNamePattern.MatchString(name) {
		return fs.ErrNotExist
	}
	target := filepath.Join(paths.DataDir, name)
	if _, err := os.Stat(target); err != nil {
		return err
	}
	return os.RemoveAll(target)
}

func directorySize(root string) int64 {
	var total int64
	_ = filepath.WalkDir(root, func(_ string, entry fs.DirEntry, err error) error {
		if err != nil || !entry.Type().IsRegular() {
			return nil
		}
		if info, infoErr := entry.Info(); infoErr == nil {
			total += info.Size()
		}
		return nil
	})
	return total
}
