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
			return fmt.Errorf("apply schema %s: %w", file.Name, err)
		}
		if _, err := tx.Exec(ctx, "INSERT INTO schema_versions (version, name) VALUES ($1, $2)", file.Version, file.Name); err != nil {
			return fmt.Errorf("record schema %s: %w", file.Name, err)
		}
	}
	return nil
}
