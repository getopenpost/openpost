package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/apitokens"
	"github.com/stretchr/testify/require"
)

// The post history stays with the team, and the refusal is a clean one: a
// review-only approver and a stranger get the standard access-denied problem.
func TestReviewOnlyClientIsRefusedPostHistoryCleanly(t *testing.T) {
	f := newReviewOnlyFixture(t, true)
	for _, postID := range []string{f.published.ID, f.sentToClient.ID, f.privateDraft.ID} {
		response := f.get(t, f.client, "/api/v1/publications/"+postID+"/events")
		require.Equal(t, http.StatusForbidden, response.Code, response.Body.String())
		require.Contains(t, response.Body.String(), problemWorkspaceAccessDenied)
	}
	// client-1 is no member of ws-3.
	_, err := f.srv.db.NewInsert().Model(&models.Workspace{ID: "ws-3", OrganizationID: "organization-1", Name: "Elsewhere"}).Exec(t.Context())
	require.NoError(t, err)
	_, err = f.srv.db.NewInsert().Model(&models.Publication{ID: "ws-3-draft", WorkspaceID: "ws-3", CreatedByID: "user-1", Title: "Elsewhere", Status: models.PublicationStatusDraft}).Exec(t.Context())
	require.NoError(t, err)
	stranger := f.get(t, f.client, "/api/v1/publications/ws-3-draft/events")
	require.Equal(t, http.StatusForbidden, stranger.Code, stranger.Body.String())
	require.Equal(t, http.StatusNotFound, f.get(t, f.client, "/api/v1/publications/missing/events").Code)
}

// A media file reaches a post four ways: as a post asset, on a post segment,
// on a destination, and on a destination segment. Each one follows the post's
// review scope and none of them opens a private draft.
func TestReviewOnlyMediaScopeFollowsEveryAttachmentPath(t *testing.T) {
	f := newReviewOnlyFixture(t, true)
	db := f.srv.db
	ctx := t.Context()
	posts := map[string]struct {
		id      string
		visible bool
	}{
		"sent":      {f.sentToClient.ID, true},
		"published": {f.published.ID, true},
		"private":   {f.privateDraft.ID, false},
		"other":     {f.sentToOther.ID, false},
	}
	for name, post := range posts {
		var segment models.PublicationSegment
		require.NoError(t, db.NewSelect().Model(&segment).Where("publication_id = ?", post.id).Order("position").Limit(1).Scan(ctx), name)
		var rendition models.Rendition
		require.NoError(t, db.NewSelect().Model(&rendition).Where("publication_id = ?", post.id).Limit(1).Scan(ctx), name)
		var renditionSegment models.RenditionSegment
		require.NoError(t, db.NewSelect().Model(&renditionSegment).Where("rendition_id = ?", rendition.ID).Limit(1).Scan(ctx), name)

		attach := map[string]any{
			"segment-" + name:           &models.PublicationSegmentMedia{SegmentID: segment.ID, MediaID: "segment-" + name},
			"rendition-" + name:         &models.RenditionMedia{RenditionID: rendition.ID, MediaID: "rendition-" + name},
			"rendition-segment-" + name: &models.RenditionSegmentMedia{RenditionSegmentID: renditionSegment.ID, MediaID: "rendition-segment-" + name},
		}
		for mediaID, link := range attach {
			_, err := db.NewInsert().Model(&models.MediaAttachment{ID: mediaID, WorkspaceID: "ws-1", FilePath: mediaID + ".png", MimeType: "image/png", FileHash: mediaID}).Exec(ctx)
			require.NoError(t, err)
			_, err = db.NewInsert().Model(link).Exec(ctx)
			require.NoError(t, err)

			allowed, err := f.mediaHandler.userCanViewMedia(ctx, &models.MediaAttachment{ID: mediaID, WorkspaceID: "ws-1"}, "client-1")
			if post.visible {
				require.NoError(t, err, mediaID)
				require.True(t, allowed, mediaID)
				continue
			}
			require.ErrorIs(t, err, errMediaOutsideReviewScope, mediaID)
			require.False(t, allowed, mediaID)
			require.Equal(t, http.StatusNotFound, f.get(t, f.media, "/media/"+mediaID).Code, mediaID)
			require.Equal(t, http.StatusNotFound, f.get(t, f.media, "/media/"+mediaID+"/poster").Code, mediaID)
		}
	}

	// A file in another workspace's post is not opened by a same-named link here.
	_, err := db.NewInsert().Model(&models.MediaAttachment{ID: "media-elsewhere", WorkspaceID: "ws-2", FilePath: "elsewhere.png", MimeType: "image/png", FileHash: "media-elsewhere"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.PublicationAsset{PublicationID: f.published.ID, MediaID: "media-elsewhere"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewUpdate().Model((*models.Workspace)(nil)).Set("approver_review_only = ?", true).Where("id = ?", "ws-2").Exec(ctx)
	require.NoError(t, err)
	_, err = f.mediaHandler.userCanViewMedia(ctx, &models.MediaAttachment{ID: "media-elsewhere", WorkspaceID: "ws-2"}, "client-1")
	require.ErrorIs(t, err, errMediaOutsideReviewScope)
}

// Turning the setting on, or changing a member to the approver role, confines
// the very next request of a session that was already open.
func TestReviewOnlyConfinementAppliesToOpenSessionsImmediately(t *testing.T) {
	f := newReviewOnlyFixture(t, false)
	db := f.srv.db
	draft := "/api/v1/publications/" + f.privateDraft.ID
	require.Equal(t, http.StatusOK, f.get(t, f.client, draft).Code)

	_, err := db.NewUpdate().Model((*models.Workspace)(nil)).Set("approver_review_only = ?", true).Where("id = ?", "ws-1").Exec(t.Context())
	require.NoError(t, err)
	require.Equal(t, http.StatusNotFound, f.get(t, f.client, draft).Code)
	require.Equal(t, http.StatusForbidden, f.get(t, f.media, "/api/v1/media?workspace_id=ws-1").Code)

	setRole := func(role string) {
		_, err := db.NewUpdate().Model((*models.WorkspaceMember)(nil)).Set("role = ?", role).Where("workspace_id = ? AND user_id = ?", "ws-1", "client-1").Exec(t.Context())
		require.NoError(t, err)
	}
	setRole(models.WorkspaceRoleEditor)
	require.Equal(t, http.StatusOK, f.get(t, f.client, draft).Code)
	setRole(models.WorkspaceRoleViewer)
	require.Equal(t, http.StatusOK, f.get(t, f.client, draft).Code, "only the approver role is confined")
	setRole(models.WorkspaceRoleApprover)
	require.Equal(t, http.StatusNotFound, f.get(t, f.client, draft).Code)
}

type reviewOnlyAdminAuthenticator struct{}

func (reviewOnlyAdminAuthenticator) AuthenticateBearer(_ context.Context, token string) (*middleware.Principal, error) {
	principal := &middleware.Principal{UserID: "user-1", Email: "agent@example.com"}
	switch token {
	case "admin-session":
		principal.SessionID = "session-1"
	case "admin-cli-token":
		principal.Scope, principal.TokenID = apitokens.ScopeCLI, "token-1"
	}
	return principal, nil
}

// An admin's automation token may confine clients but not release them, the
// same rule that protects require_client_review: a leaked token must not be
// able to open every draft to the clients.
func TestOnlyABrowserSessionTurnsReviewOnlyClientAccessOff(t *testing.T) {
	f := newReviewOnlyFixture(t, false)
	server := echo.New()
	api := humaecho.NewV4WithGroup(server, server.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	NewWorkspaceHandler(f.srv.db, reviewOnlyAdminAuthenticator{}).UpdateWorkspaceSettings(api)
	enabled := func() bool {
		var workspace models.Workspace
		require.NoError(t, f.srv.db.NewSelect().Model(&workspace).Where("id = ?", "ws-1").Scan(t.Context()))
		return workspace.ApproverReviewOnly
	}
	patch := func(token string, body map[string]any) int {
		payload, err := json.Marshal(body)
		require.NoError(t, err)
		request := httptest.NewRequestWithContext(t.Context(), http.MethodPatch, "/api/v1/workspaces/ws-1/settings", bytes.NewReader(payload))
		request.Header.Set("Authorization", "Bearer "+token)
		request.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()
		server.ServeHTTP(response, request)
		return response.Code
	}

	require.Equal(t, http.StatusOK, patch("admin-cli-token", map[string]any{"approver_review_only": true}))
	require.True(t, enabled())
	require.Equal(t, http.StatusForbidden, patch("admin-cli-token", map[string]any{"approver_review_only": false}))
	require.True(t, enabled())
	// Repeating the current value, or changing something else, is not a release.
	require.Equal(t, http.StatusOK, patch("admin-cli-token", map[string]any{"approver_review_only": true, "name": "Renamed"}))
	require.True(t, enabled())
	require.Equal(t, http.StatusOK, patch("admin-session", map[string]any{"approver_review_only": false}))
	require.False(t, enabled())
}

// The review names who sent it, so the client's review page does not need the
// team list, which a review-only approver cannot read.
func TestReviewResponsesNameTheSender(t *testing.T) {
	f := newReviewOnlyFixture(t, true)
	_, err := f.srv.db.NewUpdate().Model((*models.User)(nil)).Set("display_name = ?", "Dana Editor").Where("id = ?", "user-1").Exec(t.Context())
	require.NoError(t, err)

	var inbox PublicationReviewInboxBody
	response := f.get(t, f.client, "/api/v1/publication-reviews?workspace_id=ws-1")
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &inbox))
	require.Len(t, inbox.Items, 1)
	require.Equal(t, "Dana Editor", inbox.Items[0].RequestedByName)
	require.NotContains(t, response.Body.String(), "agent@example.com", "the sender's email address is not disclosed")

	reviews, err := f.reviewsFor(t, f.sentToClient.ID)
	require.NoError(t, err)
	require.Len(t, reviews, 1)
	require.Equal(t, "Dana Editor", reviews[0].RequestedByName)

	approved := f.approveAll(t, f.client, reviews[0])
	require.Equal(t, "Dana Editor", approved.Results[0].Review.RequestedByName)
}

// A review-only approver cannot tell a post in a workspace they do not belong
// to, or one sent to another client, from a post that does not exist, and
// cannot approve either.
func TestReviewOnlyApproveAllDisclosesNothingAboutOtherPosts(t *testing.T) {
	f := newReviewOnlyFixture(t, true)
	var other models.PublicationReview
	require.NoError(t, f.srv.db.NewSelect().Model(&other).Where("publication_id = ?", f.sentToOther.ID).Scan(t.Context()))
	items := []map[string]any{
		{"publication_id": f.sentToOther.ID, "review_id": other.ID, "expected_epoch": other.Epoch},
		{"publication_id": f.sentToOther.ID + "x", "review_id": other.ID, "expected_epoch": other.Epoch + 7},
		{"publication_id": f.privateDraft.ID, "review_id": other.ID, "expected_epoch": 1},
		{"publication_id": "missing", "review_id": "missing", "expected_epoch": 1},
	}
	// The first two name the same post; send them separately.
	for _, item := range items {
		response := publicationApplicationRequest(t.Context(), t, f.client, http.MethodPost, "/api/v1/publication-reviews/approvals", map[string]any{"workspace_id": "ws-1", "items": []map[string]any{item}})
		require.Equal(t, http.StatusOK, response.Code, response.Body.String())
		var body PublicationReviewApprovalsBody
		require.NoError(t, json.Unmarshal(response.Body.Bytes(), &body))
		require.Equal(t, reviewApprovalUnavailable, body.Results[0].Outcome, item)
		require.Nil(t, body.Results[0].Review)
	}
	// Naming the right post under another workspace changes nothing either.
	response := publicationApplicationRequest(t.Context(), t, f.client, http.MethodPost, "/api/v1/publication-reviews/approvals", map[string]any{"workspace_id": "ws-2", "items": []map[string]any{{"publication_id": f.sentToClient.ID, "review_id": f.sentReview.ID, "expected_epoch": f.sentReview.Epoch}}})
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	require.Contains(t, response.Body.String(), `"outcome":"unavailable"`)
	var review models.PublicationReview
	require.NoError(t, f.srv.db.NewSelect().Model(&review).Where("id = ?", other.ID).Scan(t.Context()))
	require.Empty(t, review.Decision)
	require.NoError(t, f.srv.db.NewSelect().Model(&review).Where("id = ?", f.sentReview.ID).Scan(t.Context()))
	require.Empty(t, review.Decision)

	// The single decision refuses another client's review as well.
	decide := publicationApplicationRequest(t.Context(), t, f.client, http.MethodPut, "/api/v1/publications/"+f.sentToOther.ID+"/reviews/"+other.ID, map[string]any{"expected_epoch": other.Epoch, "decision": "approved", "feedback": ""})
	require.Contains(t, []int{http.StatusForbidden, http.StatusNotFound}, decide.Code, decide.Body.String())

	// Sending a post for review is the team's job.
	request := publicationApplicationRequest(t.Context(), t, f.client, http.MethodPost, "/api/v1/publication-reviews", map[string]any{"workspace_id": "ws-1", "reviewer_id": "client-1", "note": "", "publications": []map[string]any{{"id": f.privateDraft.ID, "expected_revision": 1}}})
	require.Equal(t, http.StatusForbidden, request.Code, request.Body.String())
}

// What a review-only approver reads on a visible post: their own reviews only,
// and nothing that identifies the team by email address.
func TestReviewOnlyVisiblePostKeepsOtherReviewsAndTeamEmailsPrivate(t *testing.T) {
	f := newReviewOnlyFixture(t, true)
	// The post sent to client-2 goes out; client-1 may now read it.
	_, err := f.srv.db.NewUpdate().Model((*models.PublicationReview)(nil)).Set("note = ?", "For client two only").Where("publication_id = ?", f.sentToOther.ID).Exec(t.Context())
	require.NoError(t, err)
	_, err = f.srv.db.NewUpdate().Model((*models.Publication)(nil)).Set("status = ?", models.PublicationStatusScheduled).Where("id = ?", f.sentToOther.ID).Exec(t.Context())
	require.NoError(t, err)

	post := f.get(t, f.client, "/api/v1/publications/"+f.sentToOther.ID)
	require.Equal(t, http.StatusOK, post.Code, post.Body.String())
	if os.Getenv("OPENPOST_SWEEP_BODIES") != "" {
		t.Log(post.Body.String())
	}
	reviews := f.get(t, f.client, "/api/v1/publications/"+f.sentToOther.ID+"/reviews")
	require.Equal(t, http.StatusOK, reviews.Code, reviews.Body.String())
	require.JSONEq(t, `[]`, reviews.Body.String())
	list := f.get(t, f.client, "/api/v1/publications?workspace_id=ws-1")
	for _, body := range []string{post.Body.String(), list.Body.String()} {
		require.NotContains(t, body, "For client two only")
		require.NotContains(t, body, "agent@example.com")
		require.NotContains(t, body, "client-2@example.test")
		require.NotContains(t, body, f.privateDraft.ID)
	}
}
