package themes

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"os"
	"testing"
	"time"

	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func TestWorkspaceAssignmentLockAndDeleteGuards(t *testing.T) {
	service, _ := newThemeTestService(t)
	actor := workspaceaccess.ActorFacts{UserID: "admin-1"}
	theme, err := service.Create(t.Context(), actor, CreateInput{OrganizationID: "org-1", Name: "Custom", DuplicateBuiltInID: "flat-blue"})
	require.NoError(t, err)
	_, err = service.Publish(t.Context(), actor, theme.Summary.Reference.ID, PublishInput{OrganizationID: "org-1", ExpectedDraftRevision: 1, ExpectedPublishedRevision: 0})
	require.NoError(t, err)
	custom := ThemeReference{Kind: ReferenceCustom, ID: theme.Summary.Reference.ID, Version: 1}

	_, err = service.AssignWorkspace(t.Context(), actor, WorkspaceAssignmentInput{WorkspaceID: "workspace-1", Reference: &custom})
	require.NoError(t, err)
	err = service.Delete(t.Context(), actor, theme.Summary.Reference.ID, DeleteInput{OrganizationID: "org-1"})
	require.ErrorIs(t, err, ErrThemeInUse)

	organizationDefault, _ := builtIn("dither-orange")
	_, err = service.SetOrganizationSettings(t.Context(), actor, OrganizationSettingsInput{
		OrganizationID: "org-1", DefaultReference: builtInReference(organizationDefault), AssignmentsLocked: true,
	})
	require.NoError(t, err)
	resolved, err := service.Resolve(t.Context(), actor, ResolveInput{WorkspaceID: "workspace-1", Scheme: SchemeLight})
	require.NoError(t, err)
	require.Equal(t, "dither-orange", resolved.ID, "a lock must apply the Organization default, not a stale Workspace choice")
	_, err = service.AssignWorkspace(t.Context(), actor, WorkspaceAssignmentInput{WorkspaceID: "workspace-1", Reference: nil})
	require.ErrorIs(t, err, ErrAssignmentLocked)

	_, err = service.SetOrganizationSettings(t.Context(), actor, OrganizationSettingsInput{
		OrganizationID: "org-1", DefaultReference: builtInReference(organizationDefault), AssignmentsLocked: false,
	})
	require.NoError(t, err)
	resolved, err = service.Resolve(t.Context(), actor, ResolveInput{WorkspaceID: "workspace-1", Scheme: SchemeLight})
	require.NoError(t, err)
	require.Equal(t, "dither-orange", resolved.ID, "unlocking must not resurrect the deleted override")
	require.NoError(t, service.Delete(t.Context(), actor, theme.Summary.Reference.ID, DeleteInput{OrganizationID: "org-1"}))
}

func TestWorkspaceBoundTokenCannotReadOrganizationThemeLibrary(t *testing.T) {
	service, db := newThemeTestService(t)
	_, err := db.ExecContext(t.Context(), `INSERT INTO api_tokens (id, user_id, workspace_id, name, token_hash, token_prefix) VALUES ('workspace-token', 'admin-1', 'workspace-1', 'Workspace', 'hash', 'op_')`)
	require.NoError(t, err)

	_, err = service.List(t.Context(), workspaceaccess.ActorFacts{UserID: "admin-1", TokenID: "workspace-token"}, "org-1", PageOptions{})
	require.ErrorIs(t, err, ErrInaccessible)
}

func TestThemeSettingsExposeServerAuthorizedCapabilities(t *testing.T) {
	service, db := newThemeTestService(t)
	_, err := db.ExecContext(t.Context(), `INSERT INTO organization_members (organization_id, user_id, role) VALUES ('org-1', 'editor-1', 'member')`)
	require.NoError(t, err)
	_, err = db.ExecContext(t.Context(), `INSERT INTO workspace_members (workspace_id, user_id, role, status) VALUES ('workspace-1', 'editor-1', 'editor', 'active'), ('workspace-1', 'workspace-admin', 'admin', 'active')`)
	require.NoError(t, err)

	denied := []struct {
		name  string
		actor workspaceaccess.ActorFacts
	}{
		{"viewer", workspaceaccess.ActorFacts{UserID: "member-1"}},
		{"editor", workspaceaccess.ActorFacts{UserID: "editor-1"}},
	}
	for _, test := range denied {
		t.Run(test.name, func(t *testing.T) {
			_, err := service.Settings(t.Context(), test.actor, "workspace-1")
			require.ErrorIs(t, err, ErrInaccessible)
		})
	}

	allowed := []struct {
		name                  string
		actor                 workspaceaccess.ActorFacts
		canManageWorkspace    bool
		canManageOrganization bool
	}{
		{"workspace admin", workspaceaccess.ActorFacts{UserID: "workspace-admin"}, true, false},
		{"organization admin", workspaceaccess.ActorFacts{UserID: "admin-1"}, true, true},
		{"workspace scoped organization admin", workspaceaccess.ActorFacts{UserID: "admin-1", CredentialWorkspaceID: "workspace-1"}, true, false},
	}
	for _, test := range allowed {
		t.Run(test.name, func(t *testing.T) {
			settings, err := service.Settings(t.Context(), test.actor, "workspace-1")
			require.NoError(t, err)
			require.Equal(t, test.canManageWorkspace, settings.CanManageWorkspace)
			require.Equal(t, test.canManageOrganization, settings.CanManageOrganization)
		})
	}

	_, err = service.Settings(t.Context(), workspaceaccess.ActorFacts{UserID: "admin-1", CredentialWorkspaceID: "other-workspace"}, "workspace-1")
	require.ErrorIs(t, err, ErrInaccessible)
	_, err = service.Settings(t.Context(), workspaceaccess.ActorFacts{UserID: "member-1"}, "missing-workspace")
	require.ErrorIs(t, err, ErrInaccessible, "denials must not reveal whether a Workspace exists")
	_, err = service.Settings(t.Context(), workspaceaccess.ActorFacts{UserID: "admin-1"}, "missing-workspace")
	require.ErrorIs(t, err, ErrInaccessible, "management credentials must not enumerate Workspace IDs")
}

func TestWorkspaceAdministratorCanListOnlyPublishedAvailableThemes(t *testing.T) {
	service, db := newThemeTestService(t)
	admin := workspaceaccess.ActorFacts{UserID: "admin-1"}
	_, err := db.ExecContext(t.Context(), `INSERT INTO workspace_members (workspace_id, user_id, role, status) VALUES ('workspace-1', 'workspace-admin', 'admin', 'active')`)
	require.NoError(t, err)
	publishedTheme, err := service.Create(t.Context(), admin, CreateInput{OrganizationID: "org-1", Name: "Published", DuplicateBuiltInID: "flat-blue"})
	require.NoError(t, err)
	_, err = service.Publish(t.Context(), admin, publishedTheme.Summary.Reference.ID, PublishInput{OrganizationID: "org-1", ExpectedDraftRevision: 1, ExpectedPublishedRevision: 0})
	require.NoError(t, err)
	_, err = service.Create(t.Context(), admin, CreateInput{OrganizationID: "org-1", Name: "Draft only", DuplicateBuiltInID: "soft-green"})
	require.NoError(t, err)

	workspaceAdmin := workspaceaccess.ActorFacts{UserID: "workspace-admin"}
	available, err := service.Available(t.Context(), workspaceAdmin, "workspace-1", PageOptions{Limit: MaxThemePageLimit})
	require.NoError(t, err)
	require.Len(t, available.Items, len(builtInCatalog().order)+1)
	require.Equal(t, builtInCatalog().order, summaryIDs(available.Items[:len(builtInCatalog().order)]))
	require.Equal(t, "Published", available.Items[len(builtInCatalog().order)].Name)
	require.Zero(t, available.Items[len(builtInCatalog().order)].DraftRevision)
	preview, err := service.AvailableDetail(t.Context(), workspaceAdmin, "workspace-1", publishedTheme.Summary.Reference.ID, 1)
	require.NoError(t, err)
	require.Equal(t, publishedTheme.Summary.Reference.ID, preview.Manifest.ID)
	require.Equal(t, "1", preview.Manifest.Revision)
	publishedAt := available.Items[len(builtInCatalog().order)].UpdatedAt
	changedDraft := publishedTheme.Draft.Manifest
	changedDraft.Description = "Unpublished activity"
	_, err = service.UpdateDraft(t.Context(), admin, publishedTheme.Summary.Reference.ID, UpdateDraftInput{
		OrganizationID: "org-1", ExpectedRevision: 1, Name: "Published", Manifest: changedDraft,
	})
	require.NoError(t, err)
	available, err = service.Available(t.Context(), workspaceAdmin, "workspace-1", PageOptions{Limit: MaxThemePageLimit})
	require.NoError(t, err)
	require.Equal(t, publishedAt, available.Items[len(builtInCatalog().order)].UpdatedAt, "catalog timestamps must not reveal draft activity")
	preview, err = service.AvailableDetail(t.Context(), workspaceAdmin, "workspace-1", publishedTheme.Summary.Reference.ID, 1)
	require.NoError(t, err)
	require.NotEqual(t, "Unpublished activity", preview.Manifest.Description)
	_, err = service.List(t.Context(), workspaceAdmin, "org-1", PageOptions{})
	require.ErrorIs(t, err, ErrInaccessible)

	_, err = service.Available(t.Context(), workspaceaccess.ActorFacts{UserID: "member-1"}, "workspace-1", PageOptions{})
	require.ErrorIs(t, err, ErrInaccessible)
}

func TestWorkspaceAdministratorCanPreviewPublishedCatalogResources(t *testing.T) {
	service, db := newThemeTestService(t)
	service.storage = mediastore.NewLocalStorage(t.TempDir(), "/theme-assets")
	admin := workspaceaccess.ActorFacts{UserID: "admin-1"}
	_, err := db.ExecContext(t.Context(), `INSERT INTO workspace_members (workspace_id, user_id, role, status) VALUES ('workspace-1', 'workspace-admin', 'admin', 'active')`)
	require.NoError(t, err)
	asset, err := service.UploadAsset(t.Context(), admin, UploadAssetInput{
		OrganizationID: "org-1", Kind: AssetIllustration, Name: "Preview art", MediaType: "image/png", Content: bytes.NewReader(pngImage(t, 80, 40)),
	})
	require.NoError(t, err)
	manifest, _ := builtIn("dither-orange")
	manifest.Assets = []ThemeAsset{{ID: asset.ID, Slot: "header-decoration", SourceURL: "asset:" + asset.ID, MimeType: "image/png", Alt: "Preview"}}
	theme, err := service.Create(t.Context(), admin, CreateInput{OrganizationID: "org-1", Name: "Previewable", Manifest: manifest})
	require.NoError(t, err)
	_, err = service.Publish(t.Context(), admin, theme.Summary.Reference.ID, PublishInput{OrganizationID: "org-1", ExpectedDraftRevision: 1, ExpectedPublishedRevision: 0})
	require.NoError(t, err)

	workspaceAdmin := workspaceaccess.ActorFacts{UserID: "workspace-admin"}
	available, err := service.Available(t.Context(), workspaceAdmin, "workspace-1", PageOptions{Limit: MaxThemePageLimit})
	require.NoError(t, err)
	require.Equal(t, theme.Summary.Reference.ID, available.Items[len(available.Items)-1].Reference.ID)
	preview, err := service.AvailableDetail(t.Context(), workspaceAdmin, "workspace-1", theme.Summary.Reference.ID, 1)
	require.NoError(t, err)
	expectedURL := "/api/v1/theme-assets/" + asset.ID + "/content?workspace_id=workspace-1&theme_id=" + theme.Summary.Reference.ID + "&revision=1"
	require.Equal(t, expectedURL, preview.Manifest.Assets[0].SourceURL)
	require.Zero(t, preview.Summary.DraftRevision)

	_, err = service.OpenAsset(t.Context(), workspaceAdmin, asset.ID, AssetAccessScope{WorkspaceID: "workspace-1"})
	require.ErrorIs(t, err, ErrNotFound, "ordinary Workspace scope only exposes the effective theme")
	content, err := service.OpenAsset(t.Context(), workspaceAdmin, asset.ID, AssetAccessScope{WorkspaceID: "workspace-1", ThemeID: theme.Summary.Reference.ID, Revision: 1})
	require.NoError(t, err)
	require.NoError(t, content.Reader.Close())
	_, err = service.OpenAsset(t.Context(), workspaceaccess.ActorFacts{UserID: "member-1"}, asset.ID, AssetAccessScope{WorkspaceID: "workspace-1", ThemeID: theme.Summary.Reference.ID, Revision: 1})
	require.ErrorIs(t, err, ErrNotFound, "published previews require Workspace administration")
	_, err = service.OpenAsset(t.Context(), workspaceAdmin, asset.ID, AssetAccessScope{WorkspaceID: "workspace-1", ThemeID: theme.Summary.Reference.ID})
	require.ErrorIs(t, err, ErrInvalidInput)
}

func TestListFailsClosedWhenDraftStorageIsMissing(t *testing.T) {
	service, db := newThemeTestService(t)
	_, err := service.Create(t.Context(), workspaceaccess.ActorFacts{UserID: "admin-1"}, CreateInput{OrganizationID: "org-1", Name: "Stored", DuplicateBuiltInID: "flat-blue"})
	require.NoError(t, err)
	_, err = db.ExecContext(t.Context(), `ALTER TABLE organization_theme_drafts RENAME TO organization_theme_drafts_unavailable`)
	require.NoError(t, err)

	_, err = service.List(t.Context(), workspaceaccess.ActorFacts{UserID: "admin-1"}, "org-1", PageOptions{})
	require.ErrorIs(t, err, ErrUnavailable)
}

func TestThemeUploadQueuesCleanupWhenCompensatingBlobDeleteFails(t *testing.T) {
	service, db := newThemeTestService(t)
	service.storage = deleteFailingStorage{BlobStorage: mediastore.NewLocalStorage(t.TempDir(), "/theme-assets")}
	_, err := db.ExecContext(t.Context(), `ALTER TABLE organization_theme_assets RENAME TO organization_theme_assets_unavailable`)
	require.NoError(t, err)

	_, err = service.UploadAsset(t.Context(), workspaceaccess.ActorFacts{UserID: "admin-1"}, UploadAssetInput{
		OrganizationID: "org-1", Kind: AssetIllustration, Name: "Uncommitted", MediaType: "image/png", Content: bytes.NewReader(pngImage(t, 16, 16)),
	})
	require.ErrorIs(t, err, ErrUnavailable)
	var payload string
	require.NoError(t, db.NewSelect().Table("jobs").Column("payload").Where("type = ?", "storage_delete").Scan(t.Context(), &payload))
	require.Contains(t, payload, "theme-assets/org-1/")
}

func pngImage(t *testing.T, width, height int) []byte {
	t.Helper()
	canvas := image.NewRGBA(image.Rect(0, 0, width, height))
	canvas.Set(0, 0, color.RGBA{R: 255, G: 128, B: 32, A: 255})
	var encoded bytes.Buffer
	require.NoError(t, png.Encode(&encoded, canvas))
	return encoded.Bytes()
}

func newThemeTestService(t *testing.T) (*Service, *bun.DB) {
	t.Helper()
	db := testdb.New(t)
	seedThemeTestAccess(t, db)

	service := New(db)
	now := time.Date(2026, time.September, 2, 12, 0, 0, 0, time.UTC)
	service.now = func() time.Time { now = now.Add(time.Second); return now }
	sequence := 0
	service.newID = func() string { sequence++; return fmt.Sprintf("theme-%d", sequence) }
	return service, db
}

type deleteFailingStorage struct {
	mediastore.BlobStorage
}

func (deleteFailingStorage) Delete(context.Context, string) error {
	return errors.New("transient delete failure")
}

func seedThemeTestAccess(t *testing.T, db *bun.DB) {
	t.Helper()
	statements := []string{
		`INSERT INTO users (id, email) VALUES ('admin-1', 'admin@example.test'), ('member-1', 'member@example.test'), ('editor-1', 'editor@example.test'), ('workspace-admin', 'workspace-admin@example.test')`,
		`INSERT INTO organizations (id, name, created_by) VALUES ('org-1', 'OpenPost', 'admin-1')`,
		`INSERT INTO organization_members (organization_id, user_id, role) VALUES ('org-1', 'admin-1', 'admin'), ('org-1', 'member-1', 'member')`,
		`INSERT INTO workspaces (id, organization_id, name) VALUES ('workspace-1', 'org-1', 'Main')`,
		`INSERT INTO workspace_members (workspace_id, user_id, role, status) VALUES ('workspace-1', 'admin-1', 'admin', 'active'), ('workspace-1', 'member-1', 'viewer', 'active')`,
	}
	for _, statement := range statements {
		_, err := db.Exec(statement)
		require.NoError(t, err)
	}
}

func TestValidateFontAcceptsTransformedWOFF2Metrics(t *testing.T) {
	// Derived from the existing Roboto fixture with FontTools 4.61.1, enabling
	// glyf, loca and hmtx WOFF2 transforms. This exercises omitted side bearings.
	content, err := os.ReadFile("testdata/roboto-latin-400-hmtx-transform.woff2")
	require.NoError(t, err)
	require.NoError(t, ValidateFontContent(content, "woff2"))
	require.NoError(t, validateWOFF2(content, "Roboto", 400, "normal"))
	derivative, err := prepareNativeFontDerivative(content, "Roboto", 400, "normal")
	require.NoError(t, err)
	require.Equal(t, "ttf", derivative.Format)
	require.NoError(t, ValidateFontContent(derivative.Content, "ttf"))
}
