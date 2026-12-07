package handlers

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestPublicationAPIPreservesExplicitInstagramStoryFormat(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	srv := newMCPTestServerOnDB(t, testdb.New(t), nil)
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
