package handlers

import (
	"context"
	"sort"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

// Each list search folds accents and case, finds words from their first
// letters, honors "phrases" and -exclusions, and stays inside its workspace.

func TestPublicationListSearchFoldsAccentsAndMatchesWordPrefixes(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	seedFKWorkspace(t, db, "workspace-1", "", "user-1")
	seedFKWorkspace(t, db, "workspace-2", "", "user-1")
	createdAt := time.Date(2026, time.August, 9, 12, 0, 0, 0, time.UTC)
	for _, publication := range []models.Publication{
		{ID: "creme", WorkspaceID: "workspace-1", Title: "Crème brûlée launch", SourceText: "Dessert menu"},
		{ID: "body", WorkspaceID: "workspace-1", Title: "Untitled", SourceText: "The summer LAUNCH is next week"},
		{ID: "unrelated", WorkspaceID: "workspace-1", Title: "Weekly recap", SourceText: "Numbers"},
		{ID: "other-workspace", WorkspaceID: "workspace-2", Title: "Creme brulee launch", SourceText: "Dessert menu"},
	} {
		publication.CreatedByID, publication.ContentProfile, publication.Status = "user-1", models.ContentProfileShortText, models.PublicationStatusDraft
		publication.SourceContent, publication.CreatedAt, publication.UpdatedAt = publication.SourceText, createdAt, createdAt
		_, err := db.NewInsert().Model(&publication).Exec(context.Background())
		require.NoError(t, err)
	}
	handler := &PublicationHandler{db: db}
	search := func(term string) []string {
		t.Helper()
		page, err := handler.listPublicationsPage(context.Background(), &ListPublicationsInput{WorkspaceID: "workspace-1", Search: term, Limit: 50}, "")
		require.NoError(t, err)
		ids := make([]string, 0, len(page.Body))
		for _, publication := range page.Body {
			ids = append(ids, publication.ID)
		}
		sort.Strings(ids)
		return ids
	}

	require.Equal(t, []string{"creme"}, search("CREME BRULEE"))
	require.Equal(t, []string{"body", "creme"}, search("launc"))
	require.Equal(t, []string{"body"}, search(`"summer launch"`))
	require.Equal(t, []string{"creme"}, search("launch -summer"))
	require.Equal(t, []string{"creme"}, search("dessert"), "search covers the source text")
	require.Empty(t, search("brulee launch recap"))
}

func TestMediaLibrarySearchMatchesFilenamesAltTextAndTags(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	seedFKWorkspace(t, db, "ws-1", "", "user-1")
	seedFKWorkspace(t, db, "ws-2", "", "user-1")
	for _, media := range []models.MediaAttachment{
		{ID: "filename", WorkspaceID: "ws-1", OriginalFilename: "Café_Opening-2026.JPG"},
		{ID: "alt", WorkspaceID: "ws-1", OriginalFilename: "upload.png", AltText: "Team photo at the Señora Lounge"},
		{ID: "tagged", WorkspaceID: "ws-1", OriginalFilename: "upload-2.png"},
		{ID: "unrelated", WorkspaceID: "ws-1", OriginalFilename: "logo.svg", AltText: "Logo"},
		{ID: "other-workspace", WorkspaceID: "ws-2", OriginalFilename: "cafe_opening.jpg", AltText: "Senora lounge", FileHash: "other"},
	} {
		media.FilePath, media.MimeType, media.ProcessingStatus = "media/"+media.ID, "image/png", "ready"
		if media.FileHash == "" {
			media.FileHash = media.ID
		}
		_, err := db.NewInsert().Model(&media).Exec(t.Context())
		require.NoError(t, err)
	}
	_, err := db.NewInsert().Model(&models.MediaTag{ID: "tag-1", WorkspaceID: "ws-1", Name: "Événements", NormalizedName: "événements"}).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.MediaTagAssignment{TagID: "tag-1", MediaID: "tagged"}).Exec(t.Context())
	require.NoError(t, err)
	handler := &MediaHandler{db: db}
	search := func(term string) []string {
		t.Helper()
		query, err := handler.buildListMediaQuery(&ListMediaInput{WorkspaceID: "ws-1", Search: term})
		require.NoError(t, err)
		var listed []models.MediaAttachment
		require.NoError(t, query.Scan(t.Context(), &listed))
		ids := make([]string, 0, len(listed))
		for _, item := range listed {
			ids = append(ids, item.ID)
		}
		sort.Strings(ids)
		return ids
	}

	require.Equal(t, []string{"filename"}, search("cafe_open"), "filenames match substrings without accents")
	require.Equal(t, []string{"filename"}, search("G-20"))
	require.Equal(t, []string{"alt"}, search("SENORA lou"), "alt text matches word prefixes without accents")
	require.Equal(t, []string{"tagged"}, search("evene"), "tag names match substrings without accents")
	require.Empty(t, search("o%e"), "LIKE wildcards match literally")
}

func TestImageEditorDesignSearchFoldsAccentsAndMatchesWordPrefixes(t *testing.T) {
	t.Parallel()
	handler, ctx := newImageEditorHandlerTest(t)
	_, err := handler.db.NewInsert().Model(&models.Workspace{ID: "workspace-2", Name: "Other"}).Exec(ctx)
	require.NoError(t, err)
	_, err = handler.db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "workspace-2", UserID: "user-1", Role: models.WorkspaceRoleAdmin}).Exec(ctx)
	require.NoError(t, err)
	for _, design := range []struct{ workspace, title string }{
		{"workspace-1", "Été launch banner"},
		{"workspace-1", "Quarterly report"},
		{"workspace-2", "Ete launch banner"},
	} {
		create := &CreateImageEditorDesignInput{}
		create.Body.WorkspaceID, create.Body.Title, create.Body.PresetKey = design.workspace, design.title, "linkedin-square"
		_, err := handler.createDesign(ctx, create)
		require.NoError(t, err)
	}
	search := func(term string) []string {
		t.Helper()
		listed, err := handler.listDesigns(ctx, &ListImageEditorDesignsInput{WorkspaceID: "workspace-1", Search: term})
		require.NoError(t, err)
		titles := make([]string, 0, len(listed.Body.Designs))
		for _, design := range listed.Body.Designs {
			titles = append(titles, design.Title)
		}
		require.Equal(t, len(titles), listed.Body.Total)
		return titles
	}

	require.Equal(t, []string{"Été launch banner"}, search("ETE"))
	require.Equal(t, []string{"Été launch banner"}, search("laun ban"))
	require.Equal(t, []string{"Été launch banner"}, search(`"launch banner"`))
	require.Empty(t, search(`"banner launch"`))
	require.Equal(t, []string{"Quarterly report"}, search("-launch"))
}

func TestInstanceUserSearchMatchesEmailAndDisplayNameSubstrings(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	_, err := db.NewInsert().Model(&[]models.User{
		{ID: "email", Email: "jose.munoz@example.com", DisplayName: "Pepe"},
		{ID: "name", Email: "ana@example.com", DisplayName: "Zoë Brontë"},
		{ID: "wildcard", Email: "100_percent@example.com", DisplayName: "Percent"},
		{ID: "unrelated", Email: "bo@example.org", DisplayName: "Bo"},
	}).Exec(t.Context())
	require.NoError(t, err)
	search := func(term string) []string {
		t.Helper()
		var ids []string
		query := applyInstanceUserSearch(db.NewSelect().TableExpr("users AS instance_user").Column("instance_user.id"), term)
		require.NoError(t, query.Order("instance_user.id").Scan(t.Context(), &ids))
		return ids
	}

	require.Equal(t, []string{"email"}, search("MUÑOZ@"))
	require.Equal(t, []string{"name"}, search("zoe bro"))
	require.Equal(t, []string{"wildcard"}, search("0_p"))
	require.Equal(t, []string{"email", "name", "wildcard"}, search("example.com"))
}
