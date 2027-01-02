package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	servicecrypto "github.com/openpost/backend/internal/services/crypto"
	engagementservice "github.com/openpost/backend/internal/services/engagement"
	"github.com/openpost/backend/internal/services/lifecycle"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func TestViewerCannotModerateComments(t *testing.T) {
	t.Parallel()
	srv := newCommentsTestServer(t, map[string]platform.Adapter{"x": fakeCommentAdapter{}})
	_, err := srv.db.NewUpdate().Model((*models.WorkspaceMember)(nil)).
		Set("role = ?", models.WorkspaceRoleViewer).
		Where("workspace_id = ? AND user_id = ?", "ws-1", "user-1").
		Exec(context.Background())
	require.NoError(t, err)
	commentID, err := encodeCommentReference(commentReference{RenditionID: "rendition-1", ProviderCommentID: "provider-comment-1"})
	require.NoError(t, err)

	resp := srv.request(t, http.MethodPost, "/api/v1/comments/"+commentID+"/hide", nil)

	require.Equal(t, http.StatusForbidden, resp.Code, resp.Body.String())
	require.Contains(t, resp.Body.String(), `"code":"workspace_role_required"`)
}

func TestRESTCommentActionRejectsCredentialBoundToAnotherWorkspace(t *testing.T) {
	t.Parallel()
	srv := newCommentsTestServer(t, map[string]platform.Adapter{"x": fakeCommentAdapter{}})
	commentID, err := encodeCommentReference(commentReference{RenditionID: "rendition-1", ProviderCommentID: "provider-comment-1"})
	require.NoError(t, err)

	resp := srv.requestWithToken(t, http.MethodPost, "/api/v1/comments/"+commentID+"/hide", nil, "other-workspace-token")

	require.Equal(t, http.StatusForbidden, resp.Code, resp.Body.String())
}

func TestListRenditionCommentsEncodesProviderCommentIDs(t *testing.T) {
	t.Parallel()
	srv := newCommentsTestServer(t, map[string]platform.Adapter{
		"x": fakeCommentAdapter{comments: []platform.Comment{{
			ID:        "provider-comment-1",
			AuthorID:  "author-1",
			Text:      "Nice launch",
			CanReply:  true,
			CanHide:   true,
			CanDelete: true,
		}}},
	})

	resp := srv.request(t, http.MethodGet, "/api/v1/renditions/rendition-1/comments", nil)

	require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
	var out CommentListResponse
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &out))
	require.Len(t, out.Comments, 1)
	require.Equal(t, "provider-comment-1", out.Comments[0].ProviderCommentID)
	require.NotEqual(t, "provider-comment-1", out.Comments[0].ID)
	decoded, err := decodeCommentReference(out.Comments[0].ID)
	require.NoError(t, err)
	require.Equal(t, "rendition-1", decoded.RenditionID)
	require.Equal(t, "provider-comment-1", decoded.ProviderCommentID)
}

func TestReplyToCommentRecordsLifecycleEvent(t *testing.T) {
	t.Parallel()
	srv := newCommentsTestServer(t, map[string]platform.Adapter{"x": fakeCommentAdapter{}})
	commentID, err := encodeCommentReference(commentReference{RenditionID: "rendition-1", ProviderCommentID: "provider-comment-1"})
	require.NoError(t, err)

	resp := srv.request(t, http.MethodPost, "/api/v1/comments/"+commentID+"/reply", map[string]string{"body": "Thanks"})

	require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
	var queued struct {
		Message string `json:"message"`
		ID      string `json:"id"`
	}
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &queued))
	require.Equal(t, "comment reply queued", queued.Message)
	var job models.Job
	require.NoError(t, srv.db.NewSelect().Model(&job).Where("id = ?", queued.ID).Scan(t.Context()))
	require.Equal(t, engagementservice.JobTypeEngagementAct, job.Type)
	require.Equal(t, 1, job.MaxAttempts)
	require.NoError(t, srv.runQueuedCommentJob(t))
	events := srv.lifecycleEvents(t)
	require.Len(t, events, 1)
	require.Equal(t, lifecycle.EventCommentActionSucceeded, events[0].Type)
	require.Equal(t, lifecycle.StatusSucceeded, events[0].Status)
	require.Equal(t, "rendition-1", events[0].RenditionID)
	require.Contains(t, events[0].MetadataJSON, "reply")
}

type commentsTestServer struct {
	echo      *echo.Echo
	db        *bun.DB
	providers map[string]platform.Adapter
}

type alwaysEnabledCommentsGate struct{}

func (alwaysEnabledCommentsGate) IsEffectiveEnabled(context.Context, string, string) (bool, error) {
	return true, nil
}

func newCommentsTestServer(t *testing.T, providers map[string]platform.Adapter) *commentsTestServer {
	t.Helper()

	db := testdb.New(t)
	ctx := context.Background()
	_, err := db.NewInsert().Model(&models.Organization{ID: "organization-1", Name: "Comments"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: "ws-1", OrganizationID: "organization-1", Name: "Comments"}).Exec(ctx)
	require.NoError(t, err)
	seedHandlerUsers(t, db, "user-1")
	_, err = db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "ws-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin}).Exec(ctx)
	require.NoError(t, err)
	encryptor := servicecrypto.NewTokenEncryptor("test-comment-key")
	token, err := encryptor.Encrypt("token")
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.SocialAccount{ID: "account-1", WorkspaceID: "ws-1", Slug: "x", Platform: "x", AccountID: "acct-1", AccessTokenEnc: token, IsActive: true}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Publication{ID: "publication-1", WorkspaceID: "ws-1", CreatedByID: "user-1", Title: "Launch", ContentProfile: models.ContentProfileShortText, SourceText: "Launch", SourceContent: "Launch", Status: models.PublicationStatusPublished}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Rendition{ID: "rendition-1", PublicationID: "publication-1", SocialAccountID: "account-1", Platform: "x", Profile: models.ContentProfileShortText, Body: "Launch", Status: models.RenditionStatusPublished, ExternalID: "external-1"}).Exec(ctx)
	require.NoError(t, err)

	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	handler := NewCommentHandler(db, testAuthenticator{}, platform.NewRegistry(providers, nil), encryptor)
	handler.SetFeatureGate(alwaysEnabledCommentsGate{})
	handler.RegisterRoutes(api)
	return &commentsTestServer{echo: e, db: db, providers: providers}
}

func (s *commentsTestServer) request(t *testing.T, method, path string, body any) *httptest.ResponseRecorder {
	return s.requestWithToken(t, method, path, body, "web-token")
}

func (s *commentsTestServer) requestWithToken(t *testing.T, method, path string, body any, token string) *httptest.ResponseRecorder {
	t.Helper()
	var payload bytes.Buffer
	if body != nil {
		require.NoError(t, json.NewEncoder(&payload).Encode(body))
	}
	req := httptest.NewRequestWithContext(t.Context(), method, path, &payload)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()
	s.echo.ServeHTTP(rec, req)
	return rec
}

func (s *commentsTestServer) lifecycleEvents(t *testing.T) []models.PublicationLifecycleEvent {
	t.Helper()
	var events []models.PublicationLifecycleEvent
	require.NoError(t, s.db.NewSelect().Model(&events).Order("created_at ASC").Scan(context.Background()))
	return events
}

func (s *commentsTestServer) runQueuedCommentJob(t *testing.T) error {
	t.Helper()
	var job models.Job
	require.NoError(t, s.db.NewSelect().Model(&job).
		Where("type = ?", engagementservice.JobTypeEngagementAct).
		Order("created_at DESC").Limit(1).Scan(t.Context()))
	service := engagementservice.NewService(s.db, commentsTokenSource{}, nil)
	service.SetFeatureGate(alwaysEnabledCommentsGate{})
	service.Adapters = platform.NewRegistry(s.providers, nil)
	job.Status, job.Attempts, job.LockedAt = "processing", 1, time.Now().UTC()
	_, err := s.db.NewUpdate().Model(&job).Column("status", "attempts", "locked_at").WherePK().Exec(t.Context())
	require.NoError(t, err)
	ctx := providerwrite.WithJobExecution(t.Context(), job.ID, job.Attempts, job.LockedAt)
	return service.HandleJob(ctx, job.Type, job.Payload)
}

type commentsTokenSource struct{}

func (commentsTokenSource) GetValidAccessToken(context.Context, string) (string, error) {
	return "token", nil
}

// namingCommentAdapter lists comments with only the id of who wrote them.
type namingCommentAdapter struct {
	fakeCommentAdapter
	people  map[string]platform.PersonProfile
	readErr error
}

func (f namingCommentAdapter) ReadPeople(context.Context, string, []string) (map[string]platform.PersonProfile, error) {
	return f.people, f.readErr
}

func TestListRenditionCommentsNamesPeople(t *testing.T) {
	t.Parallel()
	adapter := namingCommentAdapter{
		fakeCommentAdapter: fakeCommentAdapter{comments: []platform.Comment{
			{ID: "1", AuthorID: "ana", Text: "Hi"}, {ID: "2", AuthorID: "rui", Text: "Hello"}, {ID: "3", AuthorHandle: "@kiln", Text: "Hey"},
		}},
		people:  map[string]platform.PersonProfile{"ana": {Name: "Ana Ribeiro", AvatarURL: "https://media.example/ana.jpg"}},
		readErr: &platform.HTTPError{StatusCode: http.StatusBadGateway},
	}
	srv := newCommentsTestServer(t, map[string]platform.Adapter{"x": adapter})

	resp := srv.request(t, http.MethodGet, "/api/v1/renditions/rendition-1/comments", nil)
	require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
	var out CommentListResponse
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &out))
	require.Len(t, out.Comments, 3, "a failed name keeps the comments")
	require.Equal(t, "Ana Ribeiro", out.Comments[0].AuthorName)
	require.Equal(t, "https://media.example/ana.jpg", out.Comments[0].AuthorAvatarURL)
	require.Empty(t, out.Comments[1].AuthorName)
	require.Equal(t, "@kiln", out.Comments[2].AuthorName)
}

type fakeCommentAdapter struct {
	comments []platform.Comment
	listErr  error
	hideErr  error
}

func (f fakeCommentAdapter) GenerateAuthURL(string) (string, map[string]string) { return "", nil }
func (f fakeCommentAdapter) ExchangeCode(context.Context, string, map[string]string) (*platform.TokenResult, error) {
	return nil, nil
}
func (f fakeCommentAdapter) RefreshCapability() platform.RefreshCapability {
	return platform.RefreshCapability{}
}
func (f fakeCommentAdapter) RefreshToken(context.Context, platform.RefreshTokenInput) (*platform.TokenResult, error) {
	return nil, nil
}
func (f fakeCommentAdapter) GetProfile(context.Context, string) (*platform.UserProfile, error) {
	return nil, nil
}
func (f fakeCommentAdapter) UploadMedia(context.Context, string, string, string, io.Reader) (string, error) {
	return "", nil
}
func (f fakeCommentAdapter) Publish(context.Context, string, string, *platform.PublishRequest) (platform.PublishResult, error) {
	return platform.PublishResult{}, nil
}
func (f fakeCommentAdapter) ListComments(context.Context, string, string, string) ([]platform.Comment, error) {
	return f.comments, f.listErr
}
func (f fakeCommentAdapter) EngagementSupport() platform.EngagementSupport {
	return platform.EngagementSupport{Enabled: true, CanReply: true, CanHide: true, CanDelete: true}
}
func (f fakeCommentAdapter) ReplyToComment(context.Context, string, string, string, string) (string, error) {
	return "reply-1", nil
}
func (f fakeCommentAdapter) HideComment(context.Context, string, string, string) error {
	return f.hideErr
}
func (f fakeCommentAdapter) DeleteComment(context.Context, string, string, string) error {
	return nil
}

type failingCommentTokenSource struct{ calls int }

func (f *failingCommentTokenSource) GetValidAccessToken(context.Context, string) (string, error) {
	f.calls++
	return "", http.ErrNoCookie
}

type fakeZernioCommentFeatures struct {
	platform.ConnectionFeatures
	fakeCommentAdapter
	enabled bool
}

func (f fakeZernioCommentFeatures) UsesProviderToken() bool { return false }
func (f fakeZernioCommentFeatures) EngagementSupport() platform.EngagementSupport {
	return platform.EngagementSupport{Enabled: f.enabled, CanReply: f.enabled, CanHide: f.enabled, CanDelete: f.enabled}
}
func (f fakeZernioCommentFeatures) ListComments(ctx context.Context, token, accountID, postID string) ([]platform.Comment, error) {
	return f.fakeCommentAdapter.ListComments(ctx, token, accountID, postID)
}
func (f fakeZernioCommentFeatures) ReplyToComment(ctx context.Context, token, accountID, commentID, body string) (string, error) {
	return f.fakeCommentAdapter.ReplyToComment(ctx, token, accountID, commentID, body)
}
func (f fakeZernioCommentFeatures) HideComment(ctx context.Context, token, accountID, commentID string) error {
	return f.fakeCommentAdapter.HideComment(ctx, token, accountID, commentID)
}
func (f fakeZernioCommentFeatures) DeleteComment(ctx context.Context, token, accountID, commentID string) error {
	return f.fakeCommentAdapter.DeleteComment(ctx, token, accountID, commentID)
}

func TestZernioAccountCommentsWorkViaRESTAndMCPWithoutOAuthToken(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	ctx := t.Context()
	now := time.Now().UTC()
	_, err := db.NewInsert().Model(&models.Organization{ID: "org-z", Name: "Zernio"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: "ws-z", OrganizationID: "org-z", Name: "Zernio"}).Exec(ctx)
	require.NoError(t, err)
	seedHandlerUsers(t, db, "user-1")
	_, err = db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "ws-z", UserID: "user-1", Role: models.WorkspaceRoleAdmin}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, "INSERT INTO publishing_connections (id, workspace_id, backend, backend_user_id, backend_workspace_id) VALUES ('pc-z','ws-z','zernio','u','w')")
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.SocialAccount{
		ID: "fb-zernio", WorkspaceID: "ws-z", Slug: "fb-z", Platform: "facebook", AccountID: "page-1",
		AccessTokenEnc: []byte{}, PublishingConnectionID: "pc-z", PublishingBackend: models.PublishingBackendZernio,
		BackendAccountID: "z-fb-1", IsActive: true, CapabilityCheckedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.SocialAccount{
		ID: "pin-zernio", WorkspaceID: "ws-z", Slug: "pin-z", Platform: "pinterest", AccountID: "pin-1",
		AccessTokenEnc: []byte{}, PublishingConnectionID: "pc-z", PublishingBackend: models.PublishingBackendZernio,
		BackendAccountID: "z-pin-1", IsActive: true, CapabilityCheckedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Publication{
		ID: "pub-z", WorkspaceID: "ws-z", CreatedByID: "user-1", Title: "Launch",
		ContentProfile: models.ContentProfileShortText, SourceText: "Launch", SourceContent: "Launch",
		Status: models.PublicationStatusPublished,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Rendition{
		ID: "rend-fb", PublicationID: "pub-z", SocialAccountID: "fb-zernio", Platform: "facebook",
		Profile: models.ContentProfileShortText, Body: "Launch", Status: models.RenditionStatusPublished, ExternalID: "post-fb-1",
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Rendition{
		ID: "rend-pin", PublicationID: "pub-z", SocialAccountID: "pin-zernio", Platform: "pinterest",
		Profile: models.ContentProfileShortText, Body: "Launch", Status: models.RenditionStatusPublished, ExternalID: "post-pin-1",
	}).Exec(ctx)
	require.NoError(t, err)

	tokens := &failingCommentTokenSource{}
	zernioComments := []platform.Comment{{ID: "z-fb-1:post-fb-1:c1", AuthorName: "Ahmed", Text: "Hello!", CanReply: true}}
	resolver := platform.FeatureResolver(func(account models.SocialAccount) platform.ConnectionFeatures {
		if account.ID == "fb-zernio" {
			return fakeZernioCommentFeatures{fakeCommentAdapter: fakeCommentAdapter{comments: zernioComments}, enabled: true}
		}
		return fakeZernioCommentFeatures{enabled: false}
	})
	nativeProviders := map[string]platform.Adapter{"facebook": fakeCommentAdapter{}, "pinterest": fakeCommentAdapter{}}

	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	commentHandler := NewCommentHandler(db, testAuthenticator{}, platform.NewRegistry(nativeProviders, nil), nil)
	commentHandler.SetTokenSource(tokens)
	commentHandler.SetConnectionFeatures(resolver)
	commentHandler.SetFeatureGate(alwaysEnabledCommentsGate{})
	commentHandler.RegisterRoutes(api)

	// REST list comments on Zernio Facebook succeeds without reading OAuth tokens.
	req := httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/v1/renditions/rend-fb/comments", nil)
	req.Header.Set("Authorization", "Bearer web-token")
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var listOut CommentListResponse
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &listOut))
	require.Len(t, listOut.Comments, 1)
	require.Equal(t, "Hello!", listOut.Comments[0].Text)
	require.Zero(t, tokens.calls)

	// REST reply queues cleanly for Zernio Facebook.
	var replyBody bytes.Buffer
	require.NoError(t, json.NewEncoder(&replyBody).Encode(map[string]string{"body": "Thanks!"}))
	req = httptest.NewRequestWithContext(ctx, http.MethodPost, "/api/v1/comments/"+listOut.Comments[0].ID+"/reply", &replyBody)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer web-token")
	rec = httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Zero(t, tokens.calls)

	// REST list comments on unsupported Zernio Pinterest returns 501 without falling back to native adapter or tokens.
	req = httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/v1/renditions/rend-pin/comments", nil)
	req.Header.Set("Authorization", "Bearer web-token")
	rec = httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	require.Equal(t, http.StatusNotImplemented, rec.Code, rec.Body.String())
	require.Zero(t, tokens.calls)

	// MCP list_variant_comments and reply_comment work identically for Zernio Facebook.
	mcp := NewMCPHandler(db, testAuthenticator{})
	mcp.SetAdapters(platform.NewRegistry(nativeProviders, nil))
	mcp.SetTokenSource(tokens)
	mcp.SetConnectionFeatures(resolver)
	mcp.SetFeatureGate(alwaysEnabledCommentsGate{})

	mcpRes, rpcErr := mcp.listRenditionComments(ctx, "user-1", map[string]any{"variant_id": "rend-fb"})
	require.Nil(t, rpcErr)
	structured := mcpRes.(map[string]any)["structuredContent"].(map[string]any)
	mcpComments := structured["comments"].([]CommentResponse)
	require.Len(t, mcpComments, 1)
	require.Equal(t, "Hello!", mcpComments[0].Text)
	require.Zero(t, tokens.calls)

	_, rpcErr = mcp.moderateComment(ctx, "user-1", mcpToolReplyComment, map[string]any{
		"comment_id": mcpComments[0].ID,
		"body":       "Reply from MCP",
	})
	require.Nil(t, rpcErr)
	require.Zero(t, tokens.calls)

	_, rpcErr = mcp.listRenditionComments(ctx, "user-1", map[string]any{"variant_id": "rend-pin"})
	require.NotNil(t, rpcErr)
	require.Contains(t, rpcErr.Message, "comments are not supported")
	require.Zero(t, tokens.calls)
}

func TestListRenditionCommentsHandlesTruncatedThreads(t *testing.T) {
	t.Parallel()
	collected := []platform.Comment{
		{ID: "provider-comment-1", AuthorName: "Ada", Text: "First", CanReply: true},
		{ID: "provider-comment-2", AuthorName: "Lin", Text: "Second", CanReply: true},
	}

	t.Run("partial truncated results succeed via REST and MCP", func(t *testing.T) {
		t.Parallel()
		providers := map[string]platform.Adapter{
			"x": fakeCommentAdapter{
				comments: collected,
				listErr:  platform.ErrCommentThreadTruncated,
			},
		}
		srv := newCommentsTestServer(t, providers)

		resp := srv.request(t, http.MethodGet, "/api/v1/renditions/rendition-1/comments", nil)
		require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
		var out CommentListResponse
		require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &out))
		require.Len(t, out.Comments, 2)
		require.Equal(t, "provider-comment-1", out.Comments[0].ProviderCommentID)
		require.Equal(t, "provider-comment-2", out.Comments[1].ProviderCommentID)

		mcp := NewMCPHandler(srv.db, testAuthenticator{})
		mcp.SetAdapters(platform.NewRegistry(providers, nil))
		mcp.SetTokenSource(commentsTokenSource{})
		mcp.SetFeatureGate(alwaysEnabledCommentsGate{})

		mcpRes, rpcErr := mcp.listRenditionComments(t.Context(), "user-1", map[string]any{"variant_id": "rendition-1"})
		require.Nil(t, rpcErr)
		resMap := mcpRes.(map[string]any)
		content := resMap["content"].([]mcpContent)
		require.Len(t, content, 1)
		require.Contains(t, content[0].Text, "Found 2 comments for Launch.")
		require.Contains(t, content[0].Text, "truncated")
		structured := resMap["structuredContent"].(map[string]any)
		mcpComments := structured["comments"].([]CommentResponse)
		require.Len(t, mcpComments, 2)
		require.Equal(t, "provider-comment-1", mcpComments[0].ProviderCommentID)
		require.Equal(t, "provider-comment-2", mcpComments[1].ProviderCommentID)
	})

	t.Run("empty truncated results still fail via REST and MCP", func(t *testing.T) {
		t.Parallel()
		providers := map[string]platform.Adapter{
			"x": fakeCommentAdapter{
				comments: nil,
				listErr:  platform.ErrCommentThreadTruncated,
			},
		}
		srv := newCommentsTestServer(t, providers)

		resp := srv.request(t, http.MethodGet, "/api/v1/renditions/rendition-1/comments", nil)
		require.Equal(t, http.StatusBadGateway, resp.Code, resp.Body.String())

		mcp := NewMCPHandler(srv.db, testAuthenticator{})
		mcp.SetAdapters(platform.NewRegistry(providers, nil))
		mcp.SetTokenSource(commentsTokenSource{})
		mcp.SetFeatureGate(alwaysEnabledCommentsGate{})

		mcpRes, rpcErr := mcp.listRenditionComments(t.Context(), "user-1", map[string]any{"variant_id": "rendition-1"})
		require.Nil(t, mcpRes)
		require.NotNil(t, rpcErr)
		require.Equal(t, -32603, rpcErr.Code)
		require.Equal(t, "failed to list provider comments", rpcErr.Message)
	})

	t.Run("non-truncation errors still fail even with partial comments", func(t *testing.T) {
		t.Parallel()
		providers := map[string]platform.Adapter{
			"x": fakeCommentAdapter{
				comments: collected,
				listErr:  errors.New("upstream 500"),
			},
		}
		srv := newCommentsTestServer(t, providers)

		resp := srv.request(t, http.MethodGet, "/api/v1/renditions/rendition-1/comments", nil)
		require.Equal(t, http.StatusBadGateway, resp.Code, resp.Body.String())

		mcp := NewMCPHandler(srv.db, testAuthenticator{})
		mcp.SetAdapters(platform.NewRegistry(providers, nil))
		mcp.SetTokenSource(commentsTokenSource{})
		mcp.SetFeatureGate(alwaysEnabledCommentsGate{})

		mcpRes, rpcErr := mcp.listRenditionComments(t.Context(), "user-1", map[string]any{"variant_id": "rendition-1"})
		require.Nil(t, mcpRes)
		require.NotNil(t, rpcErr)
		require.Equal(t, -32603, rpcErr.Code)
		require.Equal(t, "failed to list provider comments", rpcErr.Message)
	})
}
