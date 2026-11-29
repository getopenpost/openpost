package database

import (
	"context"
	"io/fs"
	"testing/fstest"

	"github.com/uptrace/bun"
)

// MigrateWithExtraFiles runs the shipped schema files plus extra ones, keyed by
// file name, through the production runner.
func MigrateWithExtraFiles(ctx context.Context, db *bun.DB, extra map[string]string) error {
	source := fstest.MapFS{}
	shipped, err := fs.ReadDir(schemaFS(), ".")
	if err != nil {
		return err
	}
	for _, entry := range shipped {
		body, err := fs.ReadFile(schemaFS(), entry.Name())
		if err != nil {
			return err
		}
		source[entry.Name()] = &fstest.MapFile{Data: body}
	}
	for name, body := range extra {
		source[name] = &fstest.MapFile{Data: []byte(body)}
	}
	files, err := loadSchemaFiles(source)
	if err != nil {
		return err
	}
	return migrate(ctx, db, files)
}

// BaselineSQL is the v7.43.2 schema shipped as 0001.
func BaselineSQL() string {
	body, err := fs.ReadFile(schemaFS(), "0001_v7_baseline.sql")
	if err != nil {
		panic(err)
	}
	return string(body)
}
