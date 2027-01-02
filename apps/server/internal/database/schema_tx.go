package database

import (
	"context"
	"fmt"
	"slices"

	"github.com/jackc/pgx/v5"
)

// SchemaVersions lists the versions of the schema files shipped in this
// binary, in order.
func SchemaVersions() ([]int64, error) {
	files, err := loadSchemaFiles(schemaFS())
	if err != nil {
		return nil, err
	}
	versions := make([]int64, 0, len(files))
	for _, file := range files {
		versions = append(versions, file.Version)
	}
	return versions, nil
}

// ApplySchemaTx applies the listed shipped schema versions in order inside tx
// and records them, under the migration lock for the transaction. Importers
// use it so that creating the schema and loading the data commit or roll back
// together; Migrate then applies whatever is left.
func ApplySchemaTx(ctx context.Context, tx pgx.Tx, versions []int64) error {
	files, err := loadSchemaFiles(schemaFS())
	if err != nil {
		return err
	}
	byVersion := make(map[int64]schemaFile, len(files))
	for _, file := range files {
		byVersion[file.Version] = file
	}
	ordered := slices.Clone(versions)
	slices.Sort(ordered)
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock($1)", migrationLockID); err != nil {
		return fmt.Errorf("acquire migration lock: %w", err)
	}
	if _, err := tx.Exec(ctx, `CREATE TABLE IF NOT EXISTS schema_versions (
		version BIGINT PRIMARY KEY,
		name TEXT NOT NULL,
		applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
	)`); err != nil {
		return fmt.Errorf("create schema_versions: %w", err)
	}
	for _, version := range ordered {
		file, ok := byVersion[version]
		if !ok {
			return fmt.Errorf("schema version %d is not shipped in this OpenPost binary", version)
		}
		// No arguments: pgx sends the file over the simple protocol, which
		// accepts several statements.
		if _, err := tx.Exec(ctx, file.SQL); err != nil {
			return &MigrationError{Version: version, Err: fmt.Errorf("apply schema %s: %w", file.Name, err)}
		}
		if _, err := tx.Exec(ctx, "INSERT INTO schema_versions (version, name) VALUES ($1, $2)", file.Version, file.Name); err != nil {
			return &MigrationError{Version: version, Err: fmt.Errorf("record schema %s: %w", file.Name, err)}
		}
		// Migrate commits each file, which drops its ON COMMIT DROP helper
		// tables; here the next file in the same transaction must not see them.
		if _, err := tx.Exec(ctx, "DISCARD TEMP"); err != nil {
			return &MigrationError{Version: version, Err: fmt.Errorf("discard temporary objects of schema %s: %w", file.Name, err)}
		}
	}
	return nil
}

// ResetSequencesTx moves every column-owned sequence of the current schema
// past the highest value in its column, after rows were copied in with ids.
func ResetSequencesTx(ctx context.Context, tx pgx.Tx) error {
	rows, err := tx.Query(ctx, `
		SELECT seq.relname, tbl.relname, att.attname
		FROM pg_depend d
		JOIN pg_class seq ON seq.oid = d.objid AND seq.relkind = 'S'
		JOIN pg_class tbl ON tbl.oid = d.refobjid
		JOIN pg_attribute att ON att.attrelid = tbl.oid AND att.attnum = d.refobjsubid
		JOIN pg_namespace n ON n.oid = seq.relnamespace
		WHERE d.deptype IN ('a', 'i') AND n.nspname = current_schema()`)
	if err != nil {
		return fmt.Errorf("list sequences: %w", err)
	}
	type sequence struct{ name, table, column string }
	var sequences []sequence
	for rows.Next() {
		var s sequence
		if err := rows.Scan(&s.name, &s.table, &s.column); err != nil {
			rows.Close()
			return fmt.Errorf("list sequences: %w", err)
		}
		sequences = append(sequences, s)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return fmt.Errorf("list sequences: %w", err)
	}
	for _, s := range sequences {
		query := fmt.Sprintf("SELECT setval($1::regclass, COALESCE(max(%s), 0) + 1, false) FROM %s",
			pgx.Identifier{s.column}.Sanitize(), pgx.Identifier{s.table}.Sanitize())
		if _, err := tx.Exec(ctx, query, pgx.Identifier{s.name}.Sanitize()); err != nil {
			return fmt.Errorf("reset sequence %s: %w", s.name, err)
		}
	}
	return nil
}
