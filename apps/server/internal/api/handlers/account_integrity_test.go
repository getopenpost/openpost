package handlers

import (
	"context"
	"fmt"
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// createHandlerTestDB opens a fully migrated schema with foreign keys and
// triggers enforced, so fixtures seed the parent rows production requires.
// The listed models are accepted for readability and already exist.
func createHandlerTestDB(t testing.TB, _ ...interface{}) *bun.DB {
	t.Helper()
	return testdb.New(t)
}

// seedHandlerUsers inserts minimal users for membership and authorship keys.
// Existing ids are left alone.
func seedHandlerUsers(t testing.TB, db bun.IDB, ids ...string) {
	t.Helper()
	for _, id := range ids {
		_, err := db.NewInsert().Model(&models.User{ID: id, Email: id + "@example.test"}).
			On("CONFLICT (id) DO NOTHING").Exec(context.Background())
		require.NoError(t, err)
	}
}

// failRowsWith installs a row trigger that raises message for event (for
// example "BEFORE INSERT"), on rows matching the optional when condition.
func failRowsWith(t testing.TB, db bun.IDB, table, event, when, message string) {
	t.Helper()
	name := "fail_" + table
	_, err := db.ExecContext(context.Background(), fmt.Sprintf(
		"CREATE FUNCTION %s() RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN RAISE EXCEPTION '%s'; END $fn$",
		name, message))
	require.NoError(t, err)
	condition := ""
	if when != "" {
		condition = "WHEN (" + when + ")"
	}
	_, err = db.ExecContext(context.Background(), fmt.Sprintf(
		"CREATE TRIGGER %s %s ON %s FOR EACH ROW %s EXECUTE FUNCTION %s()", name, event, table, condition, name))
	require.NoError(t, err)
}

func seedHandlerAccount(t *testing.T, db *bun.DB, id, platform string) {
	t.Helper()
	for _, model := range []any{
		(*models.SocialAccount)(nil), (*models.MediaAttachment)(nil), (*models.RenditionMedia)(nil),
	} {
		_, err := db.NewCreateTable().Model(model).IfNotExists().Exec(t.Context())
		require.NoError(t, err)
	}
	_, err := db.NewInsert().Model(&models.SocialAccount{
		ID: id, WorkspaceID: "workspace-1", Slug: id, Platform: platform,
		AccountID: id, AccessTokenEnc: []byte("ciphertext"), IsActive: true,
	}).Exec(t.Context())
	require.NoError(t, err)
}

//nolint:unparam // Test helper keeps platform explicit at call sites.
func seedHandlerRendition(t *testing.T, db *bun.DB, id, publicationID, accountID, platform, body, status string) {
	t.Helper()
	_, err := db.NewInsert().Model(&models.Rendition{
		ID: id, PublicationID: publicationID, SocialAccountID: accountID,
		Platform: platform, Profile: models.ContentProfileShortText,
		Body: body, SettingsJSON: "{}", Status: status,
	}).Exec(t.Context())
	require.NoError(t, err)
}

// seedHandlerWorkspace stores the workspace whose settings scheduling and review gates read.
func seedHandlerWorkspace(t testing.TB, db *bun.DB) {
	t.Helper()
	_, err := db.NewCreateTable().Model((*models.Workspace)(nil)).IfNotExists().Exec(context.Background())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: "workspace-1", Name: "Workspace"}).Exec(context.Background())
	require.NoError(t, err)
}
