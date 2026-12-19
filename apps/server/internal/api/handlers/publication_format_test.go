package handlers

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

func TestSnapchatStoryKeepsInternalPostTitleOutOfTheDestination(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	srv := newMCPTestServer(t)
	_, err := srv.db.NewInsert().Model(&models.SocialAccount{
		ID: "snap", WorkspaceID: "ws-1", Platform: "snapchat", AccountID: "profile",
		Slug: "snap", IsActive: true, AccessTokenEnc: []byte("token"), GrantedScopes: platform.SnapchatProfileScope,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = srv.db.NewUpdate().Model((*models.SocialAccount)(nil)).
		Set("granted_scopes = ?", platform.XOAuth2Scopes).Where("id = ?", "account-1").Exec(ctx)
	require.NoError(t, err)
	_, err = srv.db.NewInsert().Model(&models.MediaAttachment{
		ID: "portrait", WorkspaceID: "ws-1", FilePath: "story.jpg",
		MimeType: "image/jpeg", Width: 1080, Height: 1920, Size: 1 << 20,
	}).Exec(ctx)
	require.NoError(t, err)
	server := echo.New()
	api := humaecho.NewV4WithGroup(server, server.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	handler := NewPublicationHandler(srv.db, testAuthenticator{}, nil)
	handler.RegisterRoutes(api)
	for _, test := range []struct {
		name       string
		body       string
		renditions []map[string]any
		locked     bool
	}{
		{name: "explicit", renditions: []map[string]any{{"social_account_id": "snap", "output_profile": "snapchat.story"}}, locked: true},
		{name: "automatic", renditions: []map[string]any{{"social_account_id": "snap"}}},
		{name: "automatic alongside X", renditions: []map[string]any{
			{"social_account_id": "snap"},
			{"social_account_id": "account-1", "body": "Launching today"},
		}},
		{name: "shared caption cleared for Snapchat", body: "Launching today", renditions: []map[string]any{
			{"social_account_id": "snap", "segments": []map[string]any{{"body_override": "", "media_inherited": true}}},
			{"social_account_id": "account-1"},
		}},
	} {
		t.Run(test.name, func(t *testing.T) {
			created := publicationApplicationRequest(ctx, t, server, http.MethodPost, "/api/v1/publications", map[string]any{
				"workspace_id": "ws-1", "content_profile": models.ContentProfileImagePost, "source_text": test.body, "title": "Launch day",
				"renditions": test.renditions,
				"segments":   []map[string]any{{"body": test.body, "media": []map[string]any{{"media_id": "portrait"}}}},
			})
			require.Equal(t, http.StatusOK, created.Code, created.Body.String())
			var post PublicationResponse
			require.NoError(t, json.Unmarshal(created.Body.Bytes(), &post))
			require.Equal(t, "Launch day", post.Title)
			require.Len(t, post.Renditions, len(test.renditions))
			story := post.Renditions[0]
			require.Equal(t, "snapchat.story", story.OutputProfile)
			require.Equal(t, test.locked, story.FormatLocked)
			require.Empty(t, story.Body)
			require.Empty(t, story.Title)
			require.Len(t, story.Segments, 1)
			require.Empty(t, story.Segments[0].Title)
			require.Empty(t, story.Segments[0].Body)
			require.Len(t, story.Segments[0].Media, 1)
			require.Equal(t, "portrait", story.Segments[0].Media[0].ID)
			if len(test.renditions) == 2 {
				require.Equal(t, "x.post", post.Renditions[1].OutputProfile)
				require.Equal(t, "Launching today", post.Renditions[1].Body)
				require.Equal(t, "Launch day", post.Renditions[1].Title)
			}
			issues, err := handler.validatePublicationByIDWithDB(ctx, srv.db, post.ID)
			require.NoError(t, err)
			require.Empty(t, issues)
		})
	}
}

func TestPublicationAPIPreservesExplicitInstagramStoryFormat(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	srv := newMCPTestServer(t)
	_, err := srv.db.NewInsert().Model(&models.SocialAccount{
		ID: "instagram-1", WorkspaceID: "ws-1", Platform: "instagram", AccountID: "ig-1",
		Slug: "instagram", IsActive: true, AccessTokenEnc: []byte("token"),
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = srv.db.NewInsert().Model(&models.MediaAttachment{
		ID: "story-image", WorkspaceID: "ws-1", FilePath: "story.jpg",
		MimeType: "image/jpeg", Width: 1080, Height: 1920, Size: 1 << 20,
	}).Exec(ctx)
	require.NoError(t, err)

	server := echo.New()
	api := humaecho.NewV4WithGroup(server, server.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	NewPublicationHandler(srv.db, testAuthenticator{}, nil).RegisterRoutes(api)

	for _, test := range []struct {
		name      string
		fields    map[string]any
		wantLock  bool
		wantStory bool
	}{
		{"explicit story", map[string]any{"output_profile": "instagram.story"}, true, true},
		{"client-managed automatic", map[string]any{"output_profile": "instagram.story", "format_locked": false}, false, true},
		{"server-resolved automatic", map[string]any{}, false, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			rendition := map[string]any{"social_account_id": "instagram-1"}
			for key, value := range test.fields {
				rendition[key] = value
			}
			created := publicationApplicationRequest(ctx, t, server, http.MethodPost, "/api/v1/publications", map[string]any{
				"workspace_id": "ws-1", "content_profile": models.ContentProfileImagePost,
				"source_text": "", "title": "Draft", "renditions": []map[string]any{rendition},
				"segments": []map[string]any{{"media": []map[string]any{{"media_id": "story-image"}}}},
			})
			require.Equal(t, http.StatusOK, created.Code, created.Body.String())
			var publication PublicationResponse
			require.NoError(t, json.Unmarshal(created.Body.Bytes(), &publication))

			read := publicationApplicationRequest(ctx, t, server, http.MethodGet, "/api/v1/publications/"+publication.ID, nil)
			require.Equal(t, http.StatusOK, read.Code, read.Body.String())
			publication = PublicationResponse{}
			require.NoError(t, json.Unmarshal(read.Body.Bytes(), &publication))
			require.Len(t, publication.Renditions, 1)
			if test.wantStory {
				require.Equal(t, "instagram.story", publication.Renditions[0].OutputProfile)
			}
			require.Equal(t, test.wantLock, publication.Renditions[0].FormatLocked)
		})
	}
}
