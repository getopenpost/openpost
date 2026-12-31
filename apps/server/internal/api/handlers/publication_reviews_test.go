package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/google/uuid"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/posttext"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/stretchr/testify/require"
)

type reviewClientAuthenticator struct{}

func (reviewClientAuthenticator) AuthenticateBearer(context.Context, string) (*middleware.Principal, error) {
	return &middleware.Principal{UserID: "client-1"}, nil
}

func TestClientApprovalRejectsChangedInheritedMediaText(t *testing.T) {
	srv := newMCPTestServer(t)
	ctx := t.Context()
	h := srv.handler.publicationHandler()
	media := models.MediaAttachment{ID: "review-media", WorkspaceID: "ws-1", FilePath: "review.jpg", MimeType: "image/jpeg", Size: 100, Width: 640, Height: 480, AltText: "The approved screenshot", ProcessingStatus: "ready"}
	_, err := srv.db.NewInsert().Model(&media).Exec(ctx)
	require.NoError(t, err)
	at := time.Now().UTC().Add(time.Hour)
	post, err := h.publicationApplication().Create(ctx, "user-1", CreatePublicationBody{WorkspaceID: "ws-1", SourceText: "A screenshot of the release", SocialAccountIDs: []string{"account-1"}, Media: []PublicationMediaInput{{MediaID: media.ID, Role: "attachment"}}, ScheduledAt: &at})
	require.NoError(t, err)
	// Legacy and inherited media may intentionally leave relation alt text empty.
	_, err = srv.db.NewUpdate().Model((*models.RenditionSegmentMedia)(nil)).Set("alt_text = ''").Where("media_id = ?", media.ID).Exec(ctx)
	require.NoError(t, err)
	_, err = srv.db.NewUpdate().Model((*models.RenditionMedia)(nil)).Set("alt_text = ''").Where("media_id = ?", media.ID).Exec(ctx)
	require.NoError(t, err)
	hashes, err := publicationauth.ReviewFingerprints(ctx, srv.db, post.ID)
	require.NoError(t, err)
	seedHandlerUsers(t, srv.db, "client-1")
	_, err = srv.db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "ws-1", UserID: "client-1", Role: models.WorkspaceRoleApprover, Status: models.WorkspaceMemberStatusActive}).Exec(ctx)
	require.NoError(t, err)
	_, err = srv.db.NewInsert().Model(&models.PublicationReview{ID: "media-review", PublicationID: post.ID, WorkspaceID: "ws-1", ReviewerID: "client-1", Epoch: 1, Decision: "approved", FingerprintsJSON: hashes, SnapshotJSON: "{}", CreatedAt: time.Now()}).Exec(ctx)
	require.NoError(t, err)
	_, err = srv.db.NewUpdate().Model((*models.Publication)(nil)).Set("review_id = ?", "media-review").Set("review_epoch = 1").Set("review_state = 'approved'").Where("id = ?", post.ID).Exec(ctx)
	require.NoError(t, err)
	require.NoError(t, publicationauth.RequireReview(ctx, srv.db, post.ID))
	_, err = srv.db.NewUpdate().Model(&media).Set("alt_text = ?", "An unreviewed claim").WherePK().Exec(ctx)
	require.NoError(t, err)
	_, err = h.publicationApplication().Schedule(ctx, "user-1", post.ID, post.Revision, providerreadiness.ExecutionIntentProduction)
	require.ErrorIs(t, err, publicationauth.ErrReviewRequired)
	count, err := srv.db.NewSelect().Model((*models.Job)(nil)).Where("scope_id = ?", post.ID).Count(ctx)
	require.NoError(t, err)
	require.Zero(t, count)
}

func TestRefusedPublishNamesWhatStopsThePost(t *testing.T) {
	srv := newMCPTestServer(t)
	h := srv.handler.publicationHandler()
	h.auth = testAuthenticator{}
	apiServer := echo.New()
	h.RegisterRoutes(humaecho.NewV4WithGroup(apiServer, apiServer.Group("/api/v1"), huma.DefaultConfig("Test", "1")))
	post, err := h.publicationApplication().Create(t.Context(), "user-1", CreatePublicationBody{
		WorkspaceID: "ws-1", SourceText: strings.Repeat("too long ", 100), SocialAccountIDs: []string{"account-1"},
	})
	require.NoError(t, err)

	response := publicationApplicationRequest(t.Context(), t, apiServer, http.MethodPost, "/api/v1/publications/"+post.ID+"/publish-now", map[string]any{"expected_revision": post.Revision})
	require.Equal(t, http.StatusBadRequest, response.Code, response.Body.String())
	var problem struct {
		Issues []struct {
			Severity        string `json:"severity"`
			Code            string `json:"code"`
			SocialAccountID string `json:"social_account_id"`
		} `json:"issues"`
	}
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &problem))
	var stops []string
	for _, issue := range problem.Issues {
		if issue.Severity == "error" {
			stops = append(stops, issue.SocialAccountID+" "+issue.Code)
		}
	}
	require.Equal(t, []string{"account-1 dynamic_text_limit"}, stops)
}

func TestCheckMeasuresTheTextThatGoesOut(t *testing.T) {
	srv := newMCPTestServer(t)
	h := srv.handler.publicationHandler()
	check := func(t *testing.T, handle string) []string {
		t.Helper()
		filler := strings.Repeat("a", 270)
		mentions := map[string]any{"version": 1, "spans": []map[string]any{{
			"start": 271, "end": 277, "text": "@guest",
			"target": map[string]any{"provider": "workspace", "kind": "profile", "id": "guest", "profiles": []map[string]any{{"provider": "x", "text": handle}}},
		}}}
		post, err := h.publicationApplication().Create(t.Context(), "user-1", CreatePublicationBody{
			WorkspaceID: "ws-1", SourceText: filler + " @guest", SocialAccountIDs: []string{"account-1"},
			Segments: []PublicationSegmentInput{{Body: filler + " @guest", Settings: map[string]any{"mentions": mentions}}},
		})
		require.NoError(t, err)
		issues, err := h.publicationApplication().Validate(t.Context(), "user-1", post.ID)
		require.NoError(t, err)
		var stops []string
		for _, issue := range issues {
			if issue.Severity == "error" {
				stops = append(stops, issue.Code)
			}
		}
		return stops
	}
	require.Empty(t, check(t, "@guest_x"))
	require.Equal(t, []string{"dynamic_text_limit"}, check(t, "@guest_with_a_long_handle"), "277 characters are written, 296 go out")
}

// Posts stored before selections had to be trimmed can hold a label such as
// "@Launch crew " with its space. They still save and pass the check.
func TestStoredMentionWithTrailingSpaceStaysEditable(t *testing.T) {
	srv := newMCPTestServer(t)
	application := srv.handler.publicationHandler().publicationApplication()
	_, err := srv.db.NewInsert().Model(&models.SocialAccount{ID: "discord-1", WorkspaceID: "ws-1", Platform: "discord", AccountID: "100", Slug: "discord", AccessTokenEnc: []byte("token"), IsActive: true}).Exec(t.Context())
	require.NoError(t, err)
	const body = "Hey @Launch crew !"
	segment := func(id, text string) []PublicationSegmentInput {
		return []PublicationSegmentInput{{ID: id, Body: body, Settings: map[string]any{"mentions": map[string]any{"version": 1, "spans": []map[string]any{{
			"start": 4, "end": 4 + len(text), "text": text, "target": map[string]any{"provider": "discord", "kind": "role", "id": "555"},
		}}}}}}
	}
	create := func(text string) (PublicationResponse, error) {
		return application.Create(t.Context(), "user-1", CreatePublicationBody{WorkspaceID: "ws-1", SourceText: body, SocialAccountIDs: []string{"discord-1"}, Segments: segment("", text)})
	}
	_, err = create("@Launch crew ")
	require.ErrorContains(t, err, "cannot start or end with a space")

	post, err := create("@Launch crew")
	require.NoError(t, err)
	update := func(segments []PublicationSegmentInput) error {
		err := application.Update(t.Context(), "user-1", post.ID, PublicationUpdateBody{ExpectedRevision: post.Revision, Segments: segments})
		if err == nil {
			post.Revision++
		}
		return err
	}
	sourceID := post.Segments[0].ID
	require.ErrorContains(t, update(segment(sourceID, "@Launch crew ")), "cannot start or end with a space")

	// Store the label the way an earlier release accepted it.
	_, err = srv.db.NewUpdate().Model((*models.PublicationSegment)(nil)).
		Set("settings_json = ?", mustJSON(segment(sourceID, "@Launch crew ")[0].Settings)).Where("id = ?", sourceID).Exec(t.Context())
	require.NoError(t, err)
	for name, segments := range map[string][]PublicationSegmentInput{
		"mentions sent back": segment(sourceID, "@Launch crew "),
		"text only":          {{ID: sourceID, Body: body}},
	} {
		require.NoError(t, update(segments), name)
		var stored models.PublicationSegment
		require.NoError(t, srv.db.NewSelect().Model(&stored).Where("id = ?", sourceID).Scan(t.Context()))
		mentions, err := posttext.Read(decodeStoredSettings(stored.SettingsJSON))
		require.NoError(t, err)
		require.Equal(t, "@Launch crew ", mentions.Spans[0].Text, name)
		_, err = application.Validate(t.Context(), "user-1", post.ID)
		require.NoError(t, err, name)
	}
}

func TestCheckRefusesWhatDeliveryWouldRefuse(t *testing.T) {
	srv := newMCPTestServer(t)
	h := srv.handler.publicationHandler()
	accounts := []models.SocialAccount{
		{ID: "slack-1", WorkspaceID: "ws-1", Platform: "slack", AccountID: "C1", Slug: "slack", AccessTokenEnc: []byte("token"), IsActive: true},
		{ID: "pinterest-1", WorkspaceID: "ws-1", Platform: "pinterest", AccountID: "P1", Slug: "pinterest", AccessTokenEnc: []byte("token"), IsActive: true},
	}
	_, err := srv.db.NewInsert().Model(&accounts).Exec(t.Context())
	require.NoError(t, err)
	files := []models.MediaAttachment{
		{ID: "kept", WorkspaceID: "ws-1", MimeType: "image/png", FileHash: "a"},
		{ID: "trashed", WorkspaceID: "ws-1", MimeType: "image/png", FileHash: "b"},
		{ID: "unfinished", WorkspaceID: "ws-1", MimeType: "video/mp4", FileHash: "pending:unfinished"},
	}
	_, err = srv.db.NewInsert().Model(&files).Exec(t.Context())
	require.NoError(t, err)
	stops := func(t *testing.T, input CreatePublicationBody) []string {
		t.Helper()
		input.WorkspaceID = "ws-1"
		post, err := h.publicationApplication().Create(t.Context(), "user-1", input)
		require.NoError(t, err)
		_, err = srv.db.NewUpdate().Model((*models.MediaAttachment)(nil)).Set("trashed_at = now()").Where("id = 'trashed'").Exec(t.Context())
		require.NoError(t, err)
		defer func() {
			_, err := srv.db.NewUpdate().Model((*models.MediaAttachment)(nil)).Set("trashed_at = NULL").Where("id = 'trashed'").Exec(t.Context())
			require.NoError(t, err)
		}()
		issues, err := h.publicationApplication().Validate(t.Context(), "user-1", post.ID)
		require.NoError(t, err)
		var found []string
		for _, issue := range issues {
			if issue.Severity == "error" && (issue.Code == "media_unavailable" || issue.Code == "thread_unsupported") {
				found = append(found, issue.Field+": "+issue.Message)
			}
		}
		return found
	}
	withFile := func(id string) CreatePublicationBody {
		return CreatePublicationBody{SourceText: "Look", SocialAccountIDs: []string{"account-1"}, Media: []PublicationMediaInput{{MediaID: id}}}
	}
	require.Empty(t, stops(t, withFile("kept")))
	require.Equal(t, []string{"media: The image for this post is in Trash. Restore it in the Media Library before publishing."}, stops(t, withFile("trashed")))
	require.Equal(t, []string{"media: The video for this post has not finished uploading. Wait for it or upload it again."}, stops(t, withFile("unfinished")))

	covered := withFile("kept")
	covered.SocialAccountIDs = nil
	covered.Renditions = []RenditionInput{{SocialAccountID: "pinterest-1", Settings: map[string]any{"cover_media_id": "trashed"}}}
	require.Equal(t, []string{"cover_media_id: The image for this post is in Trash. Restore it in the Media Library before publishing."}, stops(t, covered))

	thread := CreatePublicationBody{SourceText: "One", Segments: []PublicationSegmentInput{{Body: "One"}, {Body: "Two"}}, SocialAccountIDs: []string{"slack-1"}}
	require.Empty(t, stops(t, thread), "a thread is joined into one message unless the author split it")
	thread.SocialAccountIDs = nil
	thread.Renditions = []RenditionInput{{SocialAccountID: "slack-1", Segments: []RenditionSegmentInput{{Body: "One"}, {Body: "Two"}}}}
	require.Equal(t, []string{"segments: This network takes one post at a time. Join the thread into one post or remove the others."}, stops(t, thread))
}

func TestWorkspaceClientReviewRequirementBlocksUnsubmittedPosts(t *testing.T) {
	t.Setenv("OPENPOST_CLIENT_REVIEWS_ENABLED", "true")
	srv := newMCPTestServer(t)
	ctx := t.Context()
	h := srv.handler.publicationHandler()
	h.auth = testAuthenticator{}
	apiServer := echo.New()
	api := humaecho.NewV4WithGroup(apiServer, apiServer.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	h.RegisterRoutes(api)
	at := time.Now().UTC().Add(2 * time.Hour)
	post, err := h.publicationApplication().Create(ctx, "user-1", CreatePublicationBody{WorkspaceID: "ws-1", SourceText: "An automation's draft", SocialAccountIDs: []string{"account-1"}, ScheduledAt: &at})
	require.NoError(t, err)
	require.NoError(t, publicationauth.RequireUnreviewedRepost(ctx, srv.db, post.ID), "per-post review stays opt-in by default")

	_, err = srv.db.NewUpdate().Model((*models.Workspace)(nil)).Set("require_client_review = ?", true).Where("id = ?", "ws-1").Exec(ctx)
	require.NoError(t, err)
	_, err = h.publicationApplication().Schedule(ctx, "user-1", post.ID, post.Revision, providerreadiness.ExecutionIntentProduction)
	require.ErrorIs(t, err, publicationauth.ErrReviewRequired)
	response := publicationApplicationRequest(ctx, t, apiServer, http.MethodPost, "/api/v1/publications/"+post.ID+"/publish-now", map[string]any{"expected_revision": post.Revision})
	require.Equal(t, http.StatusConflict, response.Code, response.Body.String())
	require.Contains(t, response.Body.String(), "requires client review for every post")
	count, err := srv.db.NewSelect().Model((*models.Job)(nil)).Where("scope_id = ?", post.ID).Count(ctx)
	require.NoError(t, err)
	require.Zero(t, count, "an unsubmitted post must not queue delivery")
	require.ErrorIs(t, publicationauth.RequireReview(ctx, srv.db, post.ID), publicationauth.ErrReviewRequired, "the provider-write gate also refuses it")
	require.Error(t, publicationauth.RequireUnreviewedRepost(ctx, srv.db, post.ID), "reposts are placements outside any approval")

	seedHandlerUsers(t, srv.db, "client-1")
	_, err = srv.db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "ws-1", UserID: "client-1", Role: models.WorkspaceRoleApprover, Status: models.WorkspaceMemberStatusActive}).Exec(ctx)
	require.NoError(t, err)
	draft, err := h.publicationApplication().Get(ctx, "user-1", post.ID)
	require.NoError(t, err)
	response = publicationApplicationRequest(ctx, t, apiServer, http.MethodPost, "/api/v1/publications/"+post.ID+"/reviews", map[string]any{"expected_revision": draft.Revision, "reviewer_id": "client-1", "note": "Ready for approval"})
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	var review PublicationReviewResponse
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &review))
	clientServer := echo.New()
	clientAPI := humaecho.NewV4WithGroup(clientServer, clientServer.Group("/api/v1"), huma.DefaultConfig("Client", "1"))
	NewPublicationHandler(srv.db, reviewClientAuthenticator{}, nil).RegisterRoutes(clientAPI)
	response = publicationApplicationRequest(ctx, t, clientServer, http.MethodPut, "/api/v1/publications/"+post.ID+"/reviews/"+review.ID, map[string]any{"expected_epoch": 1, "decision": "approved", "feedback": ""})
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	approved, err := h.publicationApplication().Get(ctx, "user-1", post.ID)
	require.NoError(t, err)
	queued, err := h.publicationApplication().Schedule(ctx, "user-1", post.ID, approved.Revision, providerreadiness.ExecutionIntentProduction)
	require.NoError(t, err, "the approved version can be scheduled")
	require.NotEmpty(t, queued.JobID)
}

func TestReviewEndpointsDoNotRevealStatusOutsideTheWorkspace(t *testing.T) {
	t.Setenv("OPENPOST_CLIENT_REVIEWS_ENABLED", "true")
	srv := newMCPTestServer(t)
	ctx := t.Context()
	h := srv.handler.publicationHandler()
	at := time.Now().UTC().Add(2 * time.Hour)
	post, err := h.publicationApplication().Create(ctx, "user-1", CreatePublicationBody{WorkspaceID: "ws-1", SourceText: "Private launch notes", SocialAccountIDs: []string{"account-1"}, ScheduledAt: &at})
	require.NoError(t, err)
	// A removed client keeps an account and may remember the publication ID.
	seedHandlerUsers(t, srv.db, "client-1")
	_, err = srv.db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "ws-1", UserID: "client-1", Role: models.WorkspaceRoleApprover, Status: models.WorkspaceMemberStatusInactive}).Exec(ctx)
	require.NoError(t, err)
	outsider := echo.New()
	outsiderAPI := humaecho.NewV4WithGroup(outsider, outsider.Group("/api/v1"), huma.DefaultConfig("Outsider", "1"))
	NewPublicationHandler(srv.db, reviewClientAuthenticator{}, nil).RegisterRoutes(outsiderAPI)

	for _, status := range []string{models.PublicationStatusDraft, models.PublicationStatusPublished, models.PublicationStatusFailed} {
		_, err = srv.db.NewUpdate().Model((*models.Publication)(nil)).Set("status = ?", status).Where("id = ?", post.ID).Exec(ctx)
		require.NoError(t, err)
		request := publicationApplicationRequest(ctx, t, outsider, http.MethodPost, "/api/v1/publications/"+post.ID+"/reviews", map[string]any{"expected_revision": 1, "reviewer_id": "client-1", "note": ""})
		require.Equal(t, http.StatusForbidden, request.Code, "%s: %s", status, request.Body.String())
		require.NotContains(t, request.Body.String(), "editable")
		decide := publicationApplicationRequest(ctx, t, outsider, http.MethodPut, "/api/v1/publications/"+post.ID+"/reviews/"+uuid.NewString(), map[string]any{"expected_epoch": 1, "decision": "approved", "feedback": ""})
		require.Equal(t, http.StatusForbidden, decide.Code, "%s: %s", status, decide.Body.String())
		require.NotContains(t, decide.Body.String(), "editable")
	}
}
