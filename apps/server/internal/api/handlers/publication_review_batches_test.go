package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/openpost/backend/internal/services/transactionalmail"
	"github.com/stretchr/testify/require"
)

type reviewSecondClientAuthenticator struct{}

func (reviewSecondClientAuthenticator) AuthenticateBearer(context.Context, string) (*middleware.Principal, error) {
	return &middleware.Principal{UserID: "client-2"}, nil
}

type discardNotificationEmail struct{}

func (discardNotificationEmail) DeliverNotificationEmail(context.Context, notifications.EmailMessage) error {
	return nil
}

func (discardNotificationEmail) DeliverWorkspaceInvitationEmail(context.Context, transactionalmail.WorkspaceInvitationMessage) error {
	return nil
}

type reviewInboxFixture struct {
	srv                         *mcpTestServer
	h                           *PublicationHandler
	editor, client, otherClient *echo.Echo
}

func newReviewInboxFixture(t *testing.T) *reviewInboxFixture {
	t.Helper()
	t.Setenv("OPENPOST_CLIENT_REVIEWS_ENABLED", "true")
	srv := newMCPTestServer(t)
	service := notifications.NewService(srv.db, notifications.Options{EmailDelivery: discardNotificationEmail{}, PublicURL: "https://app.example.test"})
	h := srv.handler.publicationHandler()
	h.auth = testAuthenticator{}
	h.SetNotificationService(service)
	route := func(handler *PublicationHandler) *echo.Echo {
		server := echo.New()
		handler.SetNotificationService(service)
		handler.RegisterRoutes(humaecho.NewV4WithGroup(server, server.Group("/api/v1"), huma.DefaultConfig("Test", "1")))
		return server
	}
	seedHandlerUsers(t, srv.db, "client-1", "client-2")
	_, err := srv.db.NewUpdate().Model((*models.User)(nil)).Set("display_name = ?", "Acme Client").Where("id = ?", "client-1").Exec(t.Context())
	require.NoError(t, err)
	_, err = srv.db.NewInsert().Model(&[]models.WorkspaceMember{
		{WorkspaceID: "ws-1", UserID: "client-1", Role: models.WorkspaceRoleApprover, Status: models.WorkspaceMemberStatusActive},
		{WorkspaceID: "ws-1", UserID: "client-2", Role: models.WorkspaceRoleApprover, Status: models.WorkspaceMemberStatusActive},
	}).Exec(t.Context())
	require.NoError(t, err)
	return &reviewInboxFixture{
		srv: srv, h: h, editor: route(h),
		client:      route(NewPublicationHandler(srv.db, reviewClientAuthenticator{}, nil)),
		otherClient: route(NewPublicationHandler(srv.db, reviewSecondClientAuthenticator{}, nil)),
	}
}

func (f *reviewInboxFixture) createPost(t *testing.T, text string) PublicationResponse {
	t.Helper()
	at := time.Now().UTC().Add(2 * time.Hour)
	post, err := f.h.publicationApplication().Create(t.Context(), "user-1", CreatePublicationBody{WorkspaceID: "ws-1", SourceText: text, SocialAccountIDs: []string{"account-1"}, ScheduledAt: &at})
	require.NoError(t, err)
	return post
}

func (f *reviewInboxFixture) revision(t *testing.T, postID string) int {
	t.Helper()
	post, err := f.h.publicationApplication().Get(t.Context(), "user-1", postID)
	require.NoError(t, err)
	return post.Revision
}

func (f *reviewInboxFixture) sendReview(t *testing.T, postID, reviewerID string) PublicationReviewResponse {
	t.Helper()
	response := publicationApplicationRequest(t.Context(), t, f.editor, http.MethodPost, "/api/v1/publications/"+postID+"/reviews", map[string]any{"expected_revision": f.revision(t, postID), "reviewer_id": reviewerID, "note": ""})
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	var review PublicationReviewResponse
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &review))
	return review
}

func (f *reviewInboxFixture) approveAll(t *testing.T, server *echo.Echo, reviews ...PublicationReviewResponse) PublicationReviewApprovalsBody {
	t.Helper()
	items := make([]map[string]any, 0, len(reviews))
	for _, review := range reviews {
		items = append(items, map[string]any{"publication_id": review.PublicationID, "review_id": review.ID, "expected_epoch": review.Epoch})
	}
	response := publicationApplicationRequest(t.Context(), t, server, http.MethodPost, "/api/v1/publication-reviews/approvals", map[string]any{"workspace_id": "ws-1", "items": items})
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	var body PublicationReviewApprovalsBody
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &body))
	return body
}

func (f *reviewInboxFixture) count(t *testing.T, model any, where string, args ...any) int {
	t.Helper()
	count, err := f.srv.db.NewSelect().Model(model).Where(where, args...).Count(t.Context())
	require.NoError(t, err)
	return int(count)
}

func outcomesByReview(body PublicationReviewApprovalsBody) map[string]string {
	outcomes := map[string]string{}
	for _, result := range body.Results {
		outcomes[result.ReviewID] = result.Outcome
	}
	return outcomes
}

func TestReviewApproveAllLeavesAPostEditedAfterSendingBlocked(t *testing.T) {
	f := newReviewInboxFixture(t)
	kept := f.createPost(t, "Kept as sent")
	edited := f.createPost(t, "Edited after sending")
	keptReview := f.sendReview(t, kept.ID, "client-1")
	editedReview := f.sendReview(t, edited.ID, "client-1")
	changed := "An unreviewed claim"
	require.NoError(t, f.h.publicationApplication().Update(t.Context(), "user-1", edited.ID, PublicationUpdateBody{ExpectedRevision: f.revision(t, edited.ID), SourceText: &changed}))

	body := f.approveAll(t, f.client, keptReview, editedReview)

	require.Len(t, body.Results, 2)
	require.Equal(t, map[string]string{keptReview.ID: "approved", editedReview.ID: "changed"}, outcomesByReview(body))
	require.NoError(t, publicationauth.RequireReview(t.Context(), f.srv.db, kept.ID))
	require.ErrorIs(t, publicationauth.RequireReview(t.Context(), f.srv.db, edited.ID), publicationauth.ErrReviewRequired)
	require.Equal(t, 0, f.count(t, (*models.PublicationReview)(nil), "id = ? AND decision <> ''", editedReview.ID))
}

func TestReviewInboxListsOnlyTheCallersCurrentPendingReviews(t *testing.T) {
	f := newReviewInboxFixture(t)
	mine := f.sendReview(t, f.createPost(t, "Mine").ID, "client-1")
	f.sendReview(t, f.createPost(t, "Another client's").ID, "client-2")
	decided := f.sendReview(t, f.createPost(t, "Already decided").ID, "client-1")
	require.Len(t, f.approveAll(t, f.client, decided).Results, 1)
	resent := f.createPost(t, "Edited and sent again")
	superseded := f.sendReview(t, resent.ID, "client-1")
	text := "Second version"
	require.NoError(t, f.h.publicationApplication().Update(t.Context(), "user-1", resent.ID, PublicationUpdateBody{ExpectedRevision: f.revision(t, resent.ID), SourceText: &text}))
	current := f.sendReview(t, resent.ID, "client-1")
	require.NotEqual(t, superseded.ID, current.ID)

	response := publicationApplicationRequest(t.Context(), t, f.client, http.MethodGet, "/api/v1/publication-reviews?workspace_id=ws-1", nil)
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	var body PublicationReviewInboxBody
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &body))

	require.Len(t, body.Items, 2)
	require.Equal(t, []string{mine.ID, current.ID}, []string{body.Items[0].ID, body.Items[1].ID})
	require.True(t, body.Items[1].Current)
	require.Equal(t, "Second version", body.Items[1].Snapshot.SourceText)
	require.False(t, body.HasMore)

	editorList := publicationApplicationRequest(t.Context(), t, f.editor, http.MethodGet, "/api/v1/publication-reviews?workspace_id=ws-2", nil)
	require.Equal(t, http.StatusForbidden, editorList.Code, "user-1 is an editor in ws-2, which cannot approve")
}

func TestReviewApproveAllByARemovedClientChangesNothing(t *testing.T) {
	f := newReviewInboxFixture(t)
	first := f.sendReview(t, f.createPost(t, "First").ID, "client-1")
	second := f.sendReview(t, f.createPost(t, "Second").ID, "client-1")
	foreign := f.sendReview(t, f.createPost(t, "Not theirs").ID, "client-2")
	_, err := f.srv.db.NewUpdate().Model((*models.WorkspaceMember)(nil)).Set("status = ?", models.WorkspaceMemberStatusInactive).Where("workspace_id = ? AND user_id = ?", "ws-1", "client-1").Exec(t.Context())
	require.NoError(t, err)

	body := f.approveAll(t, f.client, first, second, foreign)

	require.Len(t, body.Results, 3)
	require.Equal(t, map[string]string{first.ID: "unavailable", second.ID: "unavailable", foreign.ID: "unavailable"}, outcomesByReview(body))
	for _, result := range body.Results {
		require.Nil(t, result.Review)
	}
	require.Equal(t, 0, f.count(t, (*models.PublicationReview)(nil), "decision <> ''"))
	require.Equal(t, 0, f.count(t, (*models.Publication)(nil), "review_state <> 'pending' AND review_id <> ''"))
	require.Equal(t, 0, f.count(t, (*models.UserNotification)(nil), "user_id = ?", "user-1"))
}

func TestReviewApproveAllNotifiesEachAuthorOnce(t *testing.T) {
	f := newReviewInboxFixture(t)
	first := f.sendReview(t, f.createPost(t, "First").ID, "client-1")
	second := f.sendReview(t, f.createPost(t, "Second").ID, "client-1")

	body := f.approveAll(t, f.client, first, second)

	require.Len(t, body.Results, 2)
	require.Equal(t, map[string]string{first.ID: "approved", second.ID: "approved"}, outcomesByReview(body))
	var authored []models.UserNotification
	require.NoError(t, f.srv.db.NewSelect().Model(&authored).Where("user_id = ?", "user-1").Scan(t.Context()))
	require.Len(t, authored, 1)
	require.Equal(t, "Acme Client approved 2 posts", authored[0].Title)
	require.Equal(t, 1, f.count(t, (*models.Job)(nil), "type = ? AND payload::jsonb->>'user_id' = ?", notifications.JobTypeEmailDelivery, "user-1"))
	replay := f.approveAll(t, f.client, first, second)
	require.Equal(t, map[string]string{first.ID: "already_decided", second.ID: "already_decided"}, outcomesByReview(replay))
	require.Equal(t, 1, f.count(t, (*models.UserNotification)(nil), "user_id = ?", "user-1"))
}

func requestReviewBatch(t *testing.T, f *reviewInboxFixture, publications []map[string]any) (int, []byte) {
	t.Helper()
	response := publicationApplicationRequest(t.Context(), t, f.editor, http.MethodPost, "/api/v1/publication-reviews", map[string]any{"workspace_id": "ws-1", "reviewer_id": "client-1", "note": "This week's posts", "publications": publications})
	return response.Code, response.Body.Bytes()
}

func TestBatchReviewRequestSendsOneNotificationAndReplays(t *testing.T) {
	f := newReviewInboxFixture(t)
	posts := []PublicationResponse{f.createPost(t, "One"), f.createPost(t, "Two"), f.createPost(t, "Three")}
	items := make([]map[string]any, 0, len(posts))
	for _, post := range posts {
		items = append(items, map[string]any{"id": post.ID, "expected_revision": post.Revision})
	}

	status, raw := requestReviewBatch(t, f, items)
	require.Equal(t, http.StatusOK, status, string(raw))
	var body PublicationReviewBatchBody
	require.NoError(t, json.Unmarshal(raw, &body))

	require.Len(t, body.Reviews, 3)
	for index, review := range body.Reviews {
		require.Equal(t, posts[index].ID, review.PublicationID)
		require.True(t, review.Current)
	}
	require.Equal(t, 3, f.count(t, (*models.PublicationReview)(nil), "workspace_id = ?", "ws-1"))
	var received []models.UserNotification
	require.NoError(t, f.srv.db.NewSelect().Model(&received).Where("user_id = ?", "client-1").Scan(t.Context()))
	require.Len(t, received, 1)
	require.Equal(t, "3 posts ready for your review", received[0].Title)
	require.Equal(t, "/review?workspace_id=ws-1", received[0].Href)
	require.Equal(t, 1, f.count(t, (*models.Job)(nil), "type = ? AND payload::jsonb->>'user_id' = ?", notifications.JobTypeEmailDelivery, "client-1"))

	status, raw = requestReviewBatch(t, f, items)
	require.Equal(t, http.StatusOK, status, string(raw))
	var replay PublicationReviewBatchBody
	require.NoError(t, json.Unmarshal(raw, &replay))
	require.Len(t, replay.Reviews, 3)
	for index := range replay.Reviews {
		require.Equal(t, body.Reviews[index].ID, replay.Reviews[index].ID)
	}
	require.Equal(t, 3, f.count(t, (*models.PublicationReview)(nil), "workspace_id = ?", "ws-1"))
	require.Equal(t, 1, f.count(t, (*models.UserNotification)(nil), "user_id = ?", "client-1"))
}

func TestBatchReviewRequestWithOneStaleRevisionCreatesNothing(t *testing.T) {
	f := newReviewInboxFixture(t)
	fresh := f.createPost(t, "Fresh")
	stale := f.createPost(t, "Stale")

	status, raw := requestReviewBatch(t, f, []map[string]any{{"id": fresh.ID, "expected_revision": fresh.Revision}, {"id": stale.ID, "expected_revision": stale.Revision + 5}})

	require.Equal(t, http.StatusConflict, status, string(raw))
	require.Contains(t, string(raw), stale.ID)
	require.Equal(t, 0, f.count(t, (*models.PublicationReview)(nil), "workspace_id = ?", "ws-1"))
	require.Equal(t, 0, f.count(t, (*models.Publication)(nil), "review_id <> ''"))
	require.Equal(t, 0, f.count(t, (*models.UserNotification)(nil), "user_id = ?", "client-1"))
}

func TestSingleReviewRequestLinksTheReviewerToTheInbox(t *testing.T) {
	f := newReviewInboxFixture(t)
	f.sendReview(t, f.createPost(t, "Single").ID, "client-1")
	var received []models.UserNotification
	require.NoError(t, f.srv.db.NewSelect().Model(&received).Where("user_id = ?", "client-1").Scan(t.Context()))
	require.Len(t, received, 1)
	require.Equal(t, "/review?workspace_id=ws-1", received[0].Href)
}
