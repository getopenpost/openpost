package handlers

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestValidatePublicationIncludesMissingScope(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	ctx := context.Background()
	seedFKWorkspace(t, db, "ws-1", "", "user-1")
	_, err := db.NewInsert().Model(&models.Publication{
		ID:             "publication-scopes",
		WorkspaceID:    "ws-1",
		CreatedByID:    "user-1",
		Title:          "Launch",
		ContentProfile: models.ContentProfileLongVideo,
		SourceText:     "Launch",
		SourceContent:  "Launch",
		Status:         models.PublicationStatusDraft,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.SocialAccount{
		ID:             "youtube-account",
		WorkspaceID:    "ws-1",
		Platform:       "youtube",
		AccountID:      "channel-1",
		AccessTokenEnc: []byte("token"),
		GrantedScopes:  "https://www.googleapis.com/auth/youtube",
		IsActive:       true,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Rendition{
		ID:              "youtube-rendition",
		PublicationID:   "publication-scopes",
		SocialAccountID: "youtube-account",
		Platform:        "youtube",
		Profile:         models.ContentProfileLongVideo,
		Body:            "Launch",
		Title:           "Launch video",
		SettingsJSON:    `{"privacy":"private"}`,
		Status:          models.RenditionStatusDraft,
	}).Exec(ctx)
	require.NoError(t, err)

	issues, err := (&PublicationHandler{db: db}).validatePublicationByID(ctx, "publication-scopes")

	require.NoError(t, err)
	requirePublicationIssueCode(t, issues, "missing_scope")
}

func requirePublicationIssueCode(t *testing.T, issues []capabilities.ValidationIssue, code string) {
	t.Helper()
	for _, issue := range issues {
		if issue.Code == code {
			return
		}
	}
	require.Failf(t, "missing validation issue", "code %q not found in %#v", code, issues)
}

func TestStoredPublicationValidationReadsDoNotGrowWithDestinations(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	ctx := context.Background()
	seedFKWorkspace(t, db, "ws-1", "", "user-1")
	hook := &countingQueryHook{}
	db.AddQueryHook(hook)
	longBody := strings.Repeat("x", 400)
	seed := func(publicationID string, destinations int) {
		_, err := db.NewInsert().Model(&models.Publication{
			ID: publicationID, WorkspaceID: "ws-1", CreatedByID: "user-1",
			ContentProfile: models.ContentProfileThread, SourceText: "Hello",
			SourceContent: "Hello", Status: models.PublicationStatusDraft,
		}).Exec(ctx)
		require.NoError(t, err)
		for position := range 2 {
			_, err = db.NewInsert().Model(&models.PublicationSegment{
				ID: fmt.Sprintf("%s-source-%d", publicationID, position), PublicationID: publicationID,
				Position: position, Body: "Hello",
			}).Exec(ctx)
			require.NoError(t, err)
		}
		for destination := range destinations {
			id := fmt.Sprintf("%s-%d", publicationID, destination)
			_, err = db.NewInsert().Model(&models.SocialAccount{
				ID: id, WorkspaceID: "ws-1", Slug: id, Platform: "x", AccountID: "remote-" + id,
				AccessTokenEnc: []byte("token"), IsActive: true,
			}).Exec(ctx)
			require.NoError(t, err)
			_, err = db.NewInsert().Model(&models.Rendition{
				ID: id, PublicationID: publicationID, SocialAccountID: id, Platform: "x",
				Profile: models.ContentProfileThread, Position: destination, Body: "Hello",
				SettingsJSON: "{}", Status: models.RenditionStatusDraft,
			}).Exec(ctx)
			require.NoError(t, err)
			_, err = db.NewInsert().Model(&models.MediaAttachment{
				ID: id + "-media", WorkspaceID: "ws-1", FilePath: id + ".png", FileHash: id, MimeType: "image/png",
				Size: 100, Width: 100, Height: 100,
			}).Exec(ctx)
			require.NoError(t, err)
			for position := range 2 {
				body := "Hello"
				if position == 1 {
					body = longBody
				}
				segmentID := fmt.Sprintf("%s-segment-%d", id, position)
				_, err = db.NewInsert().Model(&models.RenditionSegment{
					ID: segmentID, RenditionID: id, Position: position, Body: body,
					PublicationSegmentID: fmt.Sprintf("%s-source-%d", publicationID, position),
				}).Exec(ctx)
				require.NoError(t, err)
				_, err = db.NewInsert().Model(&models.RenditionSegmentMedia{
					RenditionSegmentID: segmentID, MediaID: id + "-media",
				}).Exec(ctx)
				require.NoError(t, err)
			}
		}
	}
	seed("publication-one", 1)
	seed("publication-many", 3)
	handler := &PublicationHandler{db: db}
	validate := func(publicationID string) (int32, []capabilities.ValidationIssue) {
		hook.queries.Store(0)
		issues, err := handler.validatePublicationByID(ctx, publicationID)
		require.NoError(t, err)
		return hook.queries.Load(), issues
	}

	queriesForOne, _ := validate("publication-one")
	queriesForMany, issues := validate("publication-many")

	require.Equal(t, queriesForOne, queriesForMany, "database queries grew with the number of destinations")
	scopes := map[string][]string{}
	for _, issue := range issues {
		scopes[issue.Code] = append(scopes[issue.Code], issue.ScopeID)
	}
	require.ElementsMatch(t, []string{"publication-many-0", "publication-many-1", "publication-many-2"}, scopes["account_capability_refresh_failed"])
	require.ElementsMatch(t, []string{"publication-many-0-segment-1", "publication-many-1-segment-1", "publication-many-2-segment-1"}, scopes["dynamic_text_limit"])
}
