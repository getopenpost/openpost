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
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/openpost/backend/internal/services/secretlifecycle"
	"github.com/uptrace/bun"
)

type ExportOptions struct {
	AppVersion               string
	StorageDriver            string
	EncryptionKeyFingerprint string
	MediaSnapshotMu          *sync.RWMutex
	Paths                    Paths
	Now                      func() time.Time
}

// withConn runs fn on one native pgx connection from the Bun pool, which
// COPY needs.
func withConn(ctx context.Context, db *bun.DB, fn func(*pgx.Conn) error) error {
	conn, err := db.DB.Conn(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = conn.Close() }()
	return conn.Raw(func(driverConn any) error {
		stdlibConn, ok := driverConn.(*stdlib.Conn)
		if !ok {
			return errors.New("instance backups need the pgx database driver")
		}
		return fn(stdlibConn.Conn())
	})
}

// WriteArchive writes every table with COPY from one repeatable-read
// snapshot, plus the media folder, into a ZIP with a manifest. Short-lived
// credentials are left out.
func WriteArchive(ctx context.Context, db *bun.DB, options ExportOptions, output io.Writer) (Manifest, error) {
	if err := options.Paths.Validate(); err != nil {
		return Manifest{}, err
	}
	now := time.Now
	if options.Now != nil {
		now = options.Now
	}
	manifest := Manifest{
		FormatVersion:            FormatVersion,
		CreatedAt:                now().UTC(),
		AppVersion:               options.AppVersion,
		DatabaseDriver:           driverPostgres,
		StorageDriver:            options.StorageDriver,
		EncryptionKeyFingerprint: options.EncryptionKeyFingerprint,
	}
	err := withConn(ctx, db, func(conn *pgx.Conn) error {
		return writeArchive(ctx, conn, options, &manifest, output)
	})
	return manifest, err
}

func writeArchive(ctx context.Context, conn *pgx.Conn, options ExportOptions, manifest *Manifest, output io.Writer) error {
	snapshotDir, err := os.MkdirTemp(options.Paths.DataDir, "backup-export-")
	if err != nil {
		return fmt.Errorf("create backup workspace: %w", err)
	}
	defer os.RemoveAll(snapshotDir)

	tx, err := conn.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return fmt.Errorf("begin backup snapshot: %w", err)
	}
	defer func() { _ = tx.Rollback(context.WithoutCancel(ctx)) }()

	// Local storage publishes immutable files by rename. Holding this gate
	// until the database snapshot exists and media has private copies keeps
	// blobs that the snapshot references, without blocking a slow download.
	if options.MediaSnapshotMu != nil {
		options.MediaSnapshotMu.Lock()
	}
	tables, versions, snapshotErr := readSchema(ctx, tx)
	mediaSnapshot := filepath.Join(snapshotDir, "media")
	if snapshotErr == nil {
		if err := copyOptionalTree(options.Paths.MediaDir, mediaSnapshot); err != nil {
			snapshotErr = fmt.Errorf("snapshot media: %w", err)
		}
	}
	if options.MediaSnapshotMu != nil {
		options.MediaSnapshotMu.Unlock()
	}
	if snapshotErr != nil {
		return snapshotErr
	}
	manifest.SchemaVersions = versions
	if len(versions) > 0 {
		manifest.SchemaVersion = versions[len(versions)-1]
	}

	archive := zip.NewWriter(output)
	shortLived := secretlifecycle.ShortLivedTables()
	for _, table := range tables {
		writer, err := archive.CreateHeader(&zip.FileHeader{Name: tablePrefix + table.Name + tableSuffix, Method: zip.Deflate, Modified: manifest.CreatedAt})
		if err != nil {
			return err
		}
		hash := sha256.New()
		counter := &countingWriter{}
		tag, err := tx.Conn().PgConn().CopyTo(ctx, io.MultiWriter(writer, hash, counter), exportStatement(table, shortLived[table.Name]))
		if err != nil {
			return fmt.Errorf("export table %s: %w", table.Name, err)
		}
		table.Rows = tag.RowsAffected()
		table.Bytes = counter.n
		table.SHA256 = hex.EncodeToString(hash.Sum(nil))
		manifest.DatabaseBytes += counter.n
		manifest.Tables = append(manifest.Tables, table)
	}
	if err := writeMediaEntries(ctx, archive, mediaSnapshot, manifest); err != nil {
		return err
	}
	manifestWriter, err := archive.CreateHeader(&zip.FileHeader{Name: manifestEntry, Method: zip.Deflate, Modified: manifest.CreatedAt})
	if err != nil {
		return err
	}
	if err := json.NewEncoder(manifestWriter).Encode(manifest); err != nil {
		return err
	}
	return archive.Close()
}

type countingWriter struct{ n int64 }

func (w *countingWriter) Write(p []byte) (int, error) {
	w.n += int64(len(p))
	return len(p), nil
}

// exportStatement copies a table out. A table of short-lived credentials is
// written without rows: a restore would only bring back sign-ins and codes that
// have ended, and a copied archive must not hold live ones. Its empty entry
// keeps the archive complete for restores that check every table.
func exportStatement(table Table, withoutRows bool) string {
	if !withoutRows {
		return copyStatement(table, "TO STDOUT")
	}
	return fmt.Sprintf("COPY (SELECT %s FROM %s WHERE FALSE) TO STDOUT", quotedColumns(table), pgx.Identifier{table.Name}.Sanitize())
}

func copyStatement(table Table, direction string) string {
	return fmt.Sprintf("COPY %s (%s) %s", pgx.Identifier{table.Name}.Sanitize(), quotedColumns(table), direction)
}

func quotedColumns(table Table) string {
	columns := make([]string, len(table.Columns))
	for i, column := range table.Columns {
		columns[i] = pgx.Identifier{column}.Sanitize()
	}
	return strings.Join(columns, ", ")
}

// readSchema lists the applied schema versions and every table with its
// insertable columns. The first statement also fixes the snapshot.
func readSchema(ctx context.Context, tx pgx.Tx) ([]Table, []int64, error) {
	var versions []int64
	var hasVersions bool
	if err := tx.QueryRow(ctx, "SELECT to_regclass('schema_versions') IS NOT NULL").Scan(&hasVersions); err != nil {
		return nil, nil, fmt.Errorf("read schema versions: %w", err)
	}
	if hasVersions {
		rows, err := tx.Query(ctx, "SELECT version FROM schema_versions ORDER BY version")
		if err != nil {
			return nil, nil, fmt.Errorf("read schema versions: %w", err)
		}
		versions, err = pgx.CollectRows(rows, pgx.RowTo[int64])
		if err != nil {
			return nil, nil, fmt.Errorf("read schema versions: %w", err)
		}
	}
	rows, err := tx.Query(ctx, `
		SELECT c.table_name, array_agg(c.column_name::text ORDER BY c.ordinal_position)
		FROM information_schema.columns c
		JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
		WHERE c.table_schema = current_schema() AND t.table_type = 'BASE TABLE'
			AND c.is_generated = 'NEVER' AND c.table_name <> 'schema_versions'
		GROUP BY c.table_name
		ORDER BY c.table_name`)
	if err != nil {
		return nil, nil, fmt.Errorf("list tables: %w", err)
	}
	tables, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Table, error) {
		var table Table
		err := row.Scan(&table.Name, &table.Columns)
		return table, err
	})
	if err != nil {
		return nil, nil, fmt.Errorf("list tables: %w", err)
	}
	return tables, versions, nil
}

func writeMediaEntries(ctx context.Context, archive *zip.Writer, mediaDir string, manifest *Manifest) error {
	if mediaDir == "" {
		return nil
	}
	err := filepath.WalkDir(mediaDir, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			if errors.Is(walkErr, fs.ErrNotExist) {
				return nil
			}
			return walkErr
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if entry.IsDir() {
			return nil
		}
		if !entry.Type().IsRegular() {
			return fmt.Errorf("unsupported media file type: %s", path)
		}
		relative, err := filepath.Rel(mediaDir, path)
		if err != nil {
			return err
		}
		size, err := copyFileIntoArchive(archive, path, mediaPrefix+filepath.ToSlash(relative))
		if err != nil {
			return err
		}
		manifest.MediaFiles++
		manifest.MediaBytes += size
		return nil
	})
	if err != nil {
		return fmt.Errorf("write media files: %w", err)
	}
	return nil
}

func copyFileIntoArchive(archive *zip.Writer, path, name string) (int64, error) {
	file, err := os.Open(path)
	if err != nil {
		return 0, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return 0, err
	}
	writer, err := archive.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Store, Modified: info.ModTime()})
	if err != nil {
		return 0, err
	}
	return io.Copy(writer, file)
}
