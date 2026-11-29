package migrations

import (
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

func TestSDKPublicationAuthorizationOriginMigrationKeepsReceipts(t *testing.T) {
	t.Parallel()
	db := newMigrationsTestDB(t)
	require.NoError(t, runTestMigrations(t, db))
	ctx := t.Context()

	// Restore the migration 075 checks and forget migration 184, as on an
	// instance upgrading from the previous release.
	var createSQL string
	require.NoError(t, db.NewSelect().TableExpr("sqlite_master").Column("sql").
		Where("type = 'table' AND name = 'publication_authorizations'").Scan(ctx, &createSQL))
	legacySQL := strings.Replace(createSQL, publicationAuthorizationOriginCheckAfter, publicationAuthorizationOriginCheckBefore, 1)
	legacySQL = strings.Replace(legacySQL, publicationAuthorizationTokenCheckAfter, publicationAuthorizationTokenCheckBefore, 1)
	legacySQL = strings.Replace(legacySQL, `CREATE TABLE "publication_authorizations"`, "CREATE TABLE publication_authorizations_legacy", 1)
	require.NotEqual(t, createSQL, legacySQL)
	var schemaObjects []sqliteSchemaObject
	require.NoError(t, db.NewSelect().TableExpr("sqlite_master").Column("type", "name", "sql").
		Where("type IN ('index', 'trigger') AND tbl_name = 'publication_authorizations' AND sql IS NOT NULL").
		Scan(ctx, &schemaObjects))
	require.NotEmpty(t, schemaObjects)
	statements := make([]string, 0, 6+len(schemaObjects))
	statements = append(statements,
		"PRAGMA foreign_keys=OFF",
		legacySQL,
		"DROP TABLE publication_authorizations",
		"ALTER TABLE publication_authorizations_legacy RENAME TO publication_authorizations",
	)
	for _, object := range schemaObjects {
		statements = append(statements, object.SQL)
	}
	statements = append(statements, "PRAGMA foreign_keys=ON", "DELETE FROM schema_migrations WHERE version = 184")
	for _, statement := range statements {
		_, err := db.ExecContext(ctx, statement)
		require.NoError(t, err)
	}

	// Seed only the receipt's parents; the publication's other owners are not under test.
	_, err := db.ExecContext(ctx, "PRAGMA foreign_keys=OFF")
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: "workspace-1", Name: "Launch"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Publication{ID: "publication-1", WorkspaceID: "workspace-1", Status: models.PublicationStatusScheduled}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, "PRAGMA foreign_keys=ON")
	require.NoError(t, err)
	_, err = db.NewInsert().Model(sdkMigrationReceipt("api-receipt", "api")).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(sdkMigrationReceipt("rejected-sdk-receipt", "sdk")).Exec(ctx)
	require.ErrorContains(t, err, "CHECK constraint failed", "the legacy schema must reproduce the rejected SDK receipt")

	require.NoError(t, RunMigrations(db))

	count, err := db.NewSelect().Model((*models.PublicationAuthorization)(nil)).Where("id = ?", "api-receipt").Count(ctx)
	require.NoError(t, err)
	require.EqualValues(t, 1, count, "the rebuild must keep existing receipts")
	_, err = db.NewInsert().Model(sdkMigrationReceipt("sdk-receipt", "sdk")).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.PublicationAuthorization{
		ID: "sdk-without-token", BatchID: "batch-x", WorkspaceID: "workspace-1", PublicationID: "publication-1",
		RenditionID: "rendition-1", Action: "publish", ActorOrigin: "sdk", ActorUserID: "user-1",
		PublicationRevision: 1, SocialAccountID: "account-1", TargetKey: "x", ScheduledAt: time.Now().UTC(),
		ContentHash: "sha256:c", MediaHash: "sha256:m", SettingsHash: "sha256:s", PolicyMode: "scheduled", ConfirmedAt: time.Now().UTC(),
	}).Exec(ctx)
	require.ErrorContains(t, err, "CHECK constraint failed", "SDK receipts still require a token")
	_, err = db.ExecContext(ctx, "UPDATE publication_authorizations SET policy_mode = 'retry' WHERE id = 'api-receipt'")
	require.ErrorContains(t, err, "immutable")
	_, err = db.ExecContext(ctx, "DELETE FROM workspaces WHERE id = 'workspace-1'")
	require.NoError(t, err)
	count, err = db.NewSelect().Model((*models.PublicationAuthorization)(nil)).Count(ctx)
	require.NoError(t, err)
	require.Zero(t, count, "the rebuilt table keeps its workspace cascade")
}

func sdkMigrationReceipt(id, origin string) *models.PublicationAuthorization {
	now := time.Now().UTC()
	return &models.PublicationAuthorization{
		ID: id, BatchID: "batch-" + id, WorkspaceID: "workspace-1", PublicationID: "publication-1",
		RenditionID: "rendition-1", Action: "publish", ActorOrigin: origin, ActorUserID: "user-1",
		ActorTokenID: "token-1", PublicationRevision: 1, SocialAccountID: "account-1", TargetKey: "x",
		ScheduledAt: now, ContentHash: "sha256:content", MediaHash: "sha256:media", SettingsHash: "sha256:settings",
		PolicyMode: "scheduled", ConfirmedAt: now,
	}
}

func TestSDKPublicationAuthorizationOriginMigrationPostgres(t *testing.T) {
	t.Parallel()
	db := newPostgresMigrationTestDB(t)
	require.NoError(t, RunMigrations(db))
	ctx := t.Context()
	// Restore the constraints migration 075 created under PostgreSQL's default names.
	for _, statement := range []string{
		"ALTER TABLE publication_authorizations DROP CONSTRAINT publication_authorizations_actor_origin_check",
		"ALTER TABLE publication_authorizations DROP CONSTRAINT publication_authorizations_actor_identity_check",
		"ALTER TABLE publication_authorizations ADD CONSTRAINT publication_authorizations_actor_origin_check " + publicationAuthorizationOriginCheckBefore,
		`ALTER TABLE publication_authorizations ADD CONSTRAINT publication_authorizations_check CHECK (
			(actor_origin = 'browser' AND actor_user_id <> '' AND actor_session_id <> '' AND actor_token_id = '') OR
			` + publicationAuthorizationTokenCheckBefore + ` OR
			(actor_origin = 'mcp' AND actor_user_id <> '' AND (actor_token_id <> '' OR actor_session_id <> '')) OR
			(actor_origin IN ('worker', 'legacy') AND actor_user_id <> ''))`,
		"DELETE FROM schema_migrations WHERE version = 184",
		"INSERT INTO workspaces (id, name) VALUES ('workspace-1', 'Launch')",
		"INSERT INTO users (id, email) VALUES ('user-1', 'user@example.test')",
	} {
		_, err := db.ExecContext(ctx, statement)
		require.NoError(t, err)
	}
	_, err := db.NewInsert().Model(&models.Publication{ID: "publication-1", WorkspaceID: "workspace-1", CreatedByID: "user-1", Status: models.PublicationStatusScheduled}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(sdkMigrationReceipt("rejected-sdk-receipt", "sdk")).Exec(ctx)
	require.ErrorContains(t, err, "publication_authorizations_actor_origin_check")

	require.NoError(t, RunMigrations(db))

	_, err = db.NewInsert().Model(sdkMigrationReceipt("sdk-receipt", "sdk")).Exec(ctx)
	require.NoError(t, err)
	var names []string
	require.NoError(t, db.NewRaw(`SELECT conname FROM pg_constraint
		WHERE conrelid = 'publication_authorizations'::regclass AND contype = 'c'
		AND pg_get_constraintdef(oid) LIKE '%actor_origin%' ORDER BY conname`).Scan(ctx, &names))
	require.Equal(t, []string{"publication_authorizations_actor_identity_check", "publication_authorizations_actor_origin_check"}, names)
}
