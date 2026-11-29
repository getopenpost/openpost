package migrations

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"github.com/uptrace/bun"
	"github.com/uptrace/bun/dialect"
)

// Migration 075 predates the SDK actor origin, so receipts for requests from
// openpost-sdk clients violated the actor checks and scheduling failed.
const (
	publicationAuthorizationOriginCheckBefore = `CHECK (actor_origin IN ('browser', 'api', 'mcp', 'cli', 'worker', 'legacy'))`
	publicationAuthorizationOriginCheckAfter  = `CHECK (actor_origin IN ('browser', 'api', 'sdk', 'mcp', 'cli', 'worker', 'legacy'))`
	publicationAuthorizationTokenCheckBefore  = `(actor_origin IN ('api', 'cli') AND actor_user_id <> '' AND actor_token_id <> '')`
	publicationAuthorizationTokenCheckAfter   = `(actor_origin IN ('api', 'sdk', 'cli') AND actor_user_id <> '' AND actor_token_id <> '')`
)

func allowSDKPublicationAuthorizationOrigin(ctx context.Context, db *bun.DB) error {
	switch db.Dialect().Name() {
	case dialect.SQLite:
		return allowSQLiteSDKPublicationAuthorizationOrigin(ctx, db)
	case dialect.PG:
		return allowPostgresSDKPublicationAuthorizationOrigin(ctx, db)
	default:
		return fmt.Errorf("unsupported database dialect %s", db.Dialect().Name())
	}
}

func allowPostgresSDKPublicationAuthorizationOrigin(ctx context.Context, db *bun.DB) error {
	return db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		var names []string
		if err := tx.NewRaw(`SELECT conname FROM pg_constraint
			WHERE conrelid = 'publication_authorizations'::regclass AND contype = 'c'
			AND pg_get_constraintdef(oid) LIKE '%actor_origin%'`).Scan(txCtx, &names); err != nil {
			return err
		}
		for _, name := range names {
			if _, err := tx.ExecContext(txCtx, "ALTER TABLE publication_authorizations DROP CONSTRAINT "+pgQuoteIdentifier(name)); err != nil {
				return err
			}
		}
		for _, statement := range []string{
			`ALTER TABLE publication_authorizations ADD CONSTRAINT publication_authorizations_actor_origin_check
				` + publicationAuthorizationOriginCheckAfter,
			`ALTER TABLE publication_authorizations ADD CONSTRAINT publication_authorizations_actor_identity_check CHECK (
				(actor_origin = 'browser' AND actor_user_id <> '' AND actor_session_id <> '' AND actor_token_id = '') OR
				` + publicationAuthorizationTokenCheckAfter + ` OR
				(actor_origin = 'mcp' AND actor_user_id <> '' AND (actor_token_id <> '' OR actor_session_id <> '')) OR
				(actor_origin IN ('worker', 'legacy') AND actor_user_id <> '')
			)`,
		} {
			if _, err := tx.ExecContext(txCtx, statement); err != nil {
				return err
			}
		}
		return nil
	})
}

func pgQuoteIdentifier(name string) string {
	return `"` + strings.ReplaceAll(name, `"`, `""`) + `"`
}

// allowSQLiteSDKPublicationAuthorizationOrigin rebuilds the table with the
// widened checks. SQLite cannot alter a CHECK constraint in place. Foreign
// keys stay off on the dedicated connection so dropping the original table
// cannot cascade into provider write attempts that reference its receipts.
func allowSQLiteSDKPublicationAuthorizationOrigin(ctx context.Context, db *bun.DB) error {
	conn, err := db.Conn(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = conn.Close() }()

	var createSQL string
	if err := conn.NewSelect().TableExpr("sqlite_master").Column("sql").
		Where("type = 'table' AND name = 'publication_authorizations'").
		Scan(ctx, &createSQL); err != nil {
		return fmt.Errorf("load publication_authorizations definition: %w", err)
	}
	if strings.Contains(createSQL, publicationAuthorizationOriginCheckAfter) {
		return nil
	}
	rebuildSQL, err := sqliteSDKPublicationAuthorizationSQL(createSQL)
	if err != nil {
		return err
	}
	var schemaObjects []sqliteSchemaObject
	if err := conn.NewSelect().TableExpr("sqlite_master").Column("type", "name", "sql").
		Where("type IN ('index', 'trigger') AND tbl_name = 'publication_authorizations' AND sql IS NOT NULL").
		Order("type ASC", "name ASC").
		Scan(ctx, &schemaObjects); err != nil {
		return err
	}

	if _, err := conn.ExecContext(ctx, "PRAGMA foreign_keys=OFF"); err != nil {
		return err
	}
	defer func() { _, _ = conn.ExecContext(context.Background(), "PRAGMA foreign_keys=ON") }()

	return conn.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		statements := make([]string, 0, 4+len(schemaObjects))
		statements = append(statements,
			rebuildSQL,
			"INSERT INTO publication_authorizations_rebuild_184 SELECT * FROM publication_authorizations",
			"DROP TABLE publication_authorizations",
			"ALTER TABLE publication_authorizations_rebuild_184 RENAME TO publication_authorizations",
		)
		for _, object := range schemaObjects {
			statements = append(statements, object.SQL)
		}
		for _, statement := range statements {
			if _, err := tx.ExecContext(txCtx, statement); err != nil {
				return fmt.Errorf("rebuild publication_authorizations: %w", err)
			}
		}
		var violations []struct {
			Table string `bun:"table"`
		}
		if err := tx.NewRaw("SELECT \"table\" FROM pragma_foreign_key_check('publication_authorizations')").Scan(txCtx, &violations); err != nil {
			return err
		}
		if len(violations) > 0 {
			return errors.New("rebuilt publication_authorizations has foreign key violations")
		}
		return nil
	})
}

func sqliteSDKPublicationAuthorizationSQL(createSQL string) (string, error) {
	trimmed := strings.TrimSpace(createSQL)
	prefix := ""
	for _, candidate := range []string{"CREATE TABLE publication_authorizations", `CREATE TABLE "publication_authorizations"`} {
		if strings.HasPrefix(trimmed, candidate) {
			prefix = candidate
		}
	}
	if prefix == "" {
		return "", errors.New("unexpected publication_authorizations definition")
	}
	for _, check := range []string{publicationAuthorizationOriginCheckBefore, publicationAuthorizationTokenCheckBefore} {
		if strings.Count(trimmed, check) != 1 {
			return "", fmt.Errorf("publication_authorizations definition does not contain %q exactly once", check)
		}
	}
	rebuilt := strings.Replace(trimmed, publicationAuthorizationOriginCheckBefore, publicationAuthorizationOriginCheckAfter, 1)
	rebuilt = strings.Replace(rebuilt, publicationAuthorizationTokenCheckBefore, publicationAuthorizationTokenCheckAfter, 1)
	return "CREATE TABLE publication_authorizations_rebuild_184" + strings.TrimPrefix(rebuilt, prefix), nil
}
