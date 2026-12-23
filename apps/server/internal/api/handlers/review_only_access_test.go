package handlers

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

type reviewOnlyFixture struct {
	*reviewInboxFixture
	media, otherClientMedia *echo.Echo
	mediaHandler            *MediaHandler
	// Posts in ws-1, named for why a review-only approver may or may not see them.
	sentToClient, sentToOther, privateDraft, scheduled, published PublicationResponse
	sentReview                                                    PublicationReviewResponse
	otherWorkspaceDraft                                           string
}

func newReviewOnlyFixture(t *testing.T, reviewOnly bool) *reviewOnlyFixture {
	t.Helper()
	f := &reviewOnlyFixture{reviewInboxFixture: newReviewInboxFixture(t)}
	db := f.srv.db
	_, err := db.NewUpdate().Model((*models.Workspace)(nil)).Set("approver_review_only = ?", reviewOnly).Where("id = ?", "ws-1").Exec(t.Context())
	require.NoError(t, err)

	f.sentToClient = f.createPost(t, "Sent to client one")
	f.sentToOther = f.createPost(t, "Sent to client two")
	f.privateDraft = f.createPost(t, "Not sent to anyone")
	f.scheduled = f.createPost(t, "Scheduled")
	f.published = f.createPost(t, "Published")
	f.sentReview = f.sendReview(t, f.sentToClient.ID, "client-1")
	f.sendReview(t, f.sentToOther.ID, "client-2")
	for id, status := range map[string]string{f.scheduled.ID: models.PublicationStatusScheduled, f.published.ID: models.PublicationStatusPublished} {
		_, err = db.NewUpdate().Model((*models.Publication)(nil)).Set("status = ?", status).Where("id = ?", id).Exec(t.Context())
		require.NoError(t, err)
	}

	// The same person is an ordinary client of ws-2, which leaves the setting off.
	_, err = db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "ws-2", UserID: "client-1", Role: models.WorkspaceRoleApprover, Status: models.WorkspaceMemberStatusActive}).Exec(t.Context())
	require.NoError(t, err)
	f.otherWorkspaceDraft = "ws-2-draft"
	_, err = db.NewInsert().Model(&models.Publication{ID: f.otherWorkspaceDraft, WorkspaceID: "ws-2", CreatedByID: "user-1", Title: "Other", SourceText: "Other workspace draft", SourceContent: "Other workspace draft", Status: models.PublicationStatusDraft}).Exec(t.Context())
	require.NoError(t, err)

	// One media file per post that needs one, attached as a post asset.
	for mediaID, postID := range map[string]string{"media-sent": f.sentToClient.ID, "media-private": f.privateDraft.ID, "media-other": f.sentToOther.ID, "media-published": f.published.ID} {
		_, err = db.NewInsert().Model(&models.MediaAttachment{ID: mediaID, WorkspaceID: "ws-1", FilePath: mediaID + ".png", MimeType: "image/png", FileHash: mediaID}).Exec(t.Context())
		require.NoError(t, err)
		_, err = db.NewInsert().Model(&models.PublicationAsset{PublicationID: postID, MediaID: mediaID}).Exec(t.Context())
		require.NoError(t, err)
	}
	_, err = db.NewInsert().Model(&models.MediaAttachment{ID: "media-library", WorkspaceID: "ws-1", FilePath: "library.png", MimeType: "image/png", FileHash: "media-library"}).Exec(t.Context())
	require.NoError(t, err)

	mediaRoutes := func(handler *MediaHandler) *echo.Echo {
		server := echo.New()
		handler.RegisterRoutes(humaecho.NewV4WithGroup(server, server.Group("/api/v1"), huma.DefaultConfig("Test", "1")))
		handler.RegisterLegacyRoutes(server)
		return server
	}
	f.mediaHandler = NewMediaHandler(db, nil, nil, reviewClientAuthenticator{}, nil)
	f.media = mediaRoutes(f.mediaHandler)
	f.otherClientMedia = mediaRoutes(NewMediaHandler(db, nil, nil, reviewSecondClientAuthenticator{}, nil))
	return f
}

func (f *reviewOnlyFixture) get(t *testing.T, server *echo.Echo, path string) *httptest.ResponseRecorder {
	t.Helper()
	return publicationApplicationRequest(t.Context(), t, server, http.MethodGet, path, nil)
}

func (f *reviewOnlyFixture) listedPostIDs(t *testing.T, server *echo.Echo, workspaceID string) []string {
	t.Helper()
	response := f.get(t, server, "/api/v1/publications?workspace_id="+workspaceID)
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	var posts []PublicationResponse
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &posts))
	ids := make([]string, 0, len(posts))
	for _, post := range posts {
		ids = append(ids, post.ID)
	}
	sort.Strings(ids)
	return ids
}

func sortedIDs(ids ...string) []string {
	sort.Strings(ids)
	return ids
}

func TestReviewOnlyClientReadsOnlyTheirReviewScope(t *testing.T) {
	f := newReviewOnlyFixture(t, true)

	// A draft nobody sent them, and one sent to another client, do not exist for them.
	require.Equal(t, http.StatusNotFound, f.get(t, f.client, "/api/v1/publications/"+f.privateDraft.ID).Code)
	require.Equal(t, http.StatusNotFound, f.get(t, f.client, "/api/v1/publications/"+f.sentToOther.ID).Code)
	require.Equal(t, http.StatusNotFound, f.get(t, f.client, "/api/v1/publications/"+f.privateDraft.ID+"/reviews").Code)
	// A post that truly does not exist answers the same way.
	require.Equal(t, f.get(t, f.client, "/api/v1/publications/missing").Code, f.get(t, f.client, "/api/v1/publications/"+f.privateDraft.ID).Code)

	for _, visible := range []string{f.sentToClient.ID, f.scheduled.ID, f.published.ID} {
		require.Equal(t, http.StatusOK, f.get(t, f.client, "/api/v1/publications/"+visible).Code, visible)
	}
	require.Equal(t, sortedIDs(f.sentToClient.ID, f.scheduled.ID, f.published.ID), f.listedPostIDs(t, f.client, "ws-1"))
	// The other client sees their own draft and not the first client's.
	require.Equal(t, sortedIDs(f.sentToOther.ID, f.scheduled.ID, f.published.ID), f.listedPostIDs(t, f.otherClient, "ws-1"))
	require.Equal(t, http.StatusNotFound, f.get(t, f.otherClient, "/api/v1/publications/"+f.sentToClient.ID).Code)

	// The history of a post stays with the team.
	events := f.get(t, f.client, "/api/v1/publications/"+f.published.ID+"/events")
	require.Equal(t, http.StatusForbidden, events.Code, events.Body.String())

	// Media: the library is refused; a file is readable only through a visible post.
	require.Equal(t, http.StatusForbidden, f.get(t, f.media, "/api/v1/media?workspace_id=ws-1").Code)
	for mediaID, wantHidden := range map[string]bool{"media-sent": false, "media-published": false, "media-private": true, "media-other": true, "media-library": true} {
		_, err := f.mediaHandler.userCanViewMedia(t.Context(), &models.MediaAttachment{ID: mediaID, WorkspaceID: "ws-1"}, "client-1")
		if wantHidden {
			require.ErrorIs(t, err, errMediaOutsideReviewScope, mediaID)
			require.Equal(t, http.StatusNotFound, f.get(t, f.media, "/media/"+mediaID).Code, mediaID)
		} else {
			require.NoError(t, err, mediaID)
		}
	}
	_, err := f.mediaHandler.userCanViewMedia(t.Context(), &models.MediaAttachment{ID: "media-sent", WorkspaceID: "ws-1"}, "client-2")
	require.ErrorIs(t, err, errMediaOutsideReviewScope)

	// A file the author later removed from the post is still part of the version sent for review.
	_, err = f.srv.db.NewDelete().Model((*models.PublicationAsset)(nil)).Where("media_id = ?", "media-sent").Exec(t.Context())
	require.NoError(t, err)
	_, err = f.srv.db.NewUpdate().Model((*models.PublicationReview)(nil)).Set(`snapshot_json = ?`, `{"id":"post","media":[{"id":"media-sent"}]}`).Where("id = ?", f.sentReview.ID).Exec(t.Context())
	require.NoError(t, err)
	allowed, err := f.mediaHandler.userCanViewMedia(t.Context(), &models.MediaAttachment{ID: "media-sent", WorkspaceID: "ws-1"}, "client-1")
	require.NoError(t, err)
	require.True(t, allowed)

	// Connecting an account is refused.
	oauth := NewOAuthHandler(f.srv.db, nil, nil, reviewClientAuthenticator{}, false, "")
	require.Error(t, oauth.ensureCanStartAccountConnection(t.Context(), "ws-1", "client-1"))

	// Reviewing keeps working: the inbox lists the request and approving it succeeds.
	inbox := f.get(t, f.client, "/api/v1/publication-reviews?workspace_id=ws-1")
	require.Equal(t, http.StatusOK, inbox.Code, inbox.Body.String())
	require.Contains(t, inbox.Body.String(), f.sentToClient.ID)
	require.NotContains(t, inbox.Body.String(), f.sentToOther.ID)

	// In a workspace that leaves the setting off, the same person is an ordinary client.
	require.Equal(t, http.StatusOK, f.get(t, f.client, "/api/v1/publications/"+f.otherWorkspaceDraft).Code)
	require.Equal(t, []string{f.otherWorkspaceDraft}, f.listedPostIDs(t, f.client, "ws-2"))
	require.NoError(t, oauth.ensureCanStartAccountConnection(t.Context(), "ws-2", "client-1"))
}

func TestReviewOnlyClientStillApproves(t *testing.T) {
	f := newReviewOnlyFixture(t, true)
	reviews, err := f.reviewsFor(t, f.sentToClient.ID)
	require.NoError(t, err)
	require.Len(t, reviews, 1)
	body := f.approveAll(t, f.client, reviews[0])
	require.Equal(t, "approved", outcomesByReview(body)[reviews[0].ID])
}

func (f *reviewOnlyFixture) reviewsFor(t *testing.T, postID string) ([]PublicationReviewResponse, error) {
	t.Helper()
	response := f.get(t, f.client, "/api/v1/publications/"+postID+"/reviews")
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	var reviews []PublicationReviewResponse
	return reviews, json.Unmarshal(response.Body.Bytes(), &reviews)
}

// With the setting off nothing changes: a client reads every post, the media
// library and every file, and can connect accounts.
func TestClientAccessIsUnchangedWhileReviewOnlyIsOff(t *testing.T) {
	f := newReviewOnlyFixture(t, false)
	all := sortedIDs(f.sentToClient.ID, f.sentToOther.ID, f.privateDraft.ID, f.scheduled.ID, f.published.ID)
	for _, id := range all {
		require.Equal(t, http.StatusOK, f.get(t, f.client, "/api/v1/publications/"+id).Code, id)
	}
	require.Equal(t, all, f.listedPostIDs(t, f.client, "ws-1"))
	require.Equal(t, http.StatusOK, f.get(t, f.client, "/api/v1/publications/"+f.published.ID+"/events").Code)
	require.Equal(t, http.StatusOK, f.get(t, f.media, "/api/v1/media?workspace_id=ws-1").Code)
	for _, mediaID := range []string{"media-sent", "media-private", "media-other", "media-library"} {
		allowed, err := f.mediaHandler.userCanViewMedia(t.Context(), &models.MediaAttachment{ID: mediaID, WorkspaceID: "ws-1"}, "client-1")
		require.NoError(t, err)
		require.True(t, allowed, mediaID)
	}
	oauth := NewOAuthHandler(f.srv.db, nil, nil, reviewClientAuthenticator{}, false, "")
	require.NoError(t, oauth.ensureCanStartAccountConnection(t.Context(), "ws-1", "client-1"))
}

func TestOnlyAnAdminChangesReviewOnlyClientAccess(t *testing.T) {
	f := newReviewOnlyFixture(t, false)
	routes := func(handler *WorkspaceHandler) *echo.Echo {
		server := echo.New()
		api := humaecho.NewV4WithGroup(server, server.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
		handler.GetWorkspaceSettings(api)
		handler.UpdateWorkspaceSettings(api)
		return server
	}
	enabled := func() bool {
		var workspace models.Workspace
		require.NoError(t, f.srv.db.NewSelect().Model(&workspace).Where("id = ?", "ws-1").Scan(t.Context()))
		return workspace.ApproverReviewOnly
	}
	patch := func(server *echo.Echo, value bool) *httptest.ResponseRecorder {
		return publicationApplicationRequest(t.Context(), t, server, http.MethodPatch, "/api/v1/workspaces/ws-1/settings", map[string]any{"approver_review_only": value})
	}

	// user-1 administers ws-1 and edits ws-2.
	admin := routes(NewWorkspaceHandler(f.srv.db, testAuthenticator{}))
	client := routes(NewWorkspaceHandler(f.srv.db, reviewClientAuthenticator{}))

	require.Equal(t, http.StatusForbidden, patch(client, true).Code)
	require.False(t, enabled())
	editorAttempt := publicationApplicationRequest(t.Context(), t, admin, http.MethodPatch, "/api/v1/workspaces/ws-2/settings", map[string]any{"approver_review_only": true})
	require.Equal(t, http.StatusForbidden, editorAttempt.Code)

	response := patch(admin, true)
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	require.True(t, enabled())
	require.Contains(t, response.Body.String(), `"approver_review_only":true`)

	// Once confined, the client still reads the setting and still cannot change it.
	settings := f.get(t, client, "/api/v1/workspaces/ws-1/settings")
	require.Equal(t, http.StatusOK, settings.Code, settings.Body.String())
	require.Contains(t, settings.Body.String(), `"approver_review_only":true`)
	require.Equal(t, http.StatusForbidden, patch(client, false).Code)
	require.True(t, enabled())

	// An update that does not mention the setting leaves it alone.
	rename := publicationApplicationRequest(t.Context(), t, admin, http.MethodPatch, "/api/v1/workspaces/ws-1/settings", map[string]any{"name": "Renamed"})
	require.Equal(t, http.StatusOK, rename.Code, rename.Body.String())
	require.True(t, enabled())
}

// reviewOnlyReachable is every place in the server that asks for the scoped
// read a review-only approver keeps, with the decision taken for it. A review-only
// client is refused every other workspace level except approve, so these are
// the only workspace reads they can reach. Adding a use of requireReviewScope
// or LevelReview means deciding what a confined client may see there, and
// recording it here.
var reviewOnlyReachable = map[string]string{
	"internal/api/handlers/app_reads.go":               "workspace list and settings: the client's own memberships, the workspace name, colour, timezone and posting hours",
	"internal/api/handlers/media.go":                   "one media file, only when publicationauth.MediaInReviewScope allows it",
	"internal/api/handlers/notifications.go":           "the caller's own notifications in the workspace",
	"internal/api/handlers/publication_application.go": "post list, confined by publicationauth.ScopeToReviewer",
	"internal/api/handlers/publication_reviews.go":     "reviews of a visible post, confined to those assigned to the caller",
	"internal/api/handlers/publications_loading.go":    "one post, confined by publicationauth.PublicationInReviewScope",
	"internal/api/handlers/search.go":                  "posts only, confined by publicationauth.ScopeToReviewer",
	"internal/api/handlers/workspace_access.go":        "defines requireReviewScope",
	"internal/services/appbranding/images.go":          "the workspace's branding images, shown in the app shell",
	"internal/services/appbranding/service.go":         "the workspace's effective branding, shown in the app shell",
	"internal/services/themes/assets.go":               "fonts and images of the theme the workspace currently shows",
	"internal/services/themes/assignments.go":          "the workspace's resolved theme",
	"internal/services/workspaceaccess/access.go":      "defines LevelReview",
}

func TestReviewOnlyReachableEndpointsAreListed(t *testing.T) {
	root, err := filepath.Abs("../../..")
	require.NoError(t, err)
	found := []string{}
	err = filepath.WalkDir(filepath.Join(root, "internal"), func(path string, entry os.DirEntry, err error) error {
		if err != nil || entry.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return err
		}
		source, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if strings.Contains(string(source), "LevelReview") || strings.Contains(string(source), "requireReviewScope(") || strings.Contains(string(source), "loadPublicationInReviewScope(") {
			relative, err := filepath.Rel(root, path)
			if err != nil {
				return err
			}
			found = append(found, filepath.ToSlash(relative))
		}
		return nil
	})
	require.NoError(t, err)
	listed := make([]string, 0, len(reviewOnlyReachable))
	for file := range reviewOnlyReachable {
		listed = append(listed, file)
	}
	sort.Strings(found)
	sort.Strings(listed)
	require.Equal(t, listed, found, "a file started or stopped using the review-only scoped read; decide what a review-only approver may see there and update reviewOnlyReachable")
}

// The workspace list is how the web app learns that the caller is confined.
func TestWorkspaceListReportsReviewOnlyAccess(t *testing.T) {
	f := newReviewOnlyFixture(t, true)
	workspaces, err := (appReadModel{db: f.srv.db}).workspaces(t.Context(), "client-1")
	require.NoError(t, err)
	byID := map[string]WorkspaceResponse{}
	for _, workspace := range workspaces {
		byID[workspace.WorkspaceID] = workspace
	}
	require.Len(t, byID, 2)
	confined, ordinary := byID["ws-1"], byID["ws-2"]
	require.True(t, confined.ReviewOnlyAccess)
	require.False(t, confined.CanConnect)
	require.True(t, confined.CanApprove)
	require.True(t, confined.SSOAuthenticated)
	require.False(t, ordinary.ReviewOnlyAccess)
	require.True(t, ordinary.CanConnect)

	// The team is never marked as confined, whatever the setting says.
	team, err := (appReadModel{db: f.srv.db}).workspaces(t.Context(), "user-1")
	require.NoError(t, err)
	for _, workspace := range team {
		require.False(t, workspace.ReviewOnlyAccess, workspace.WorkspaceID)
	}
}
