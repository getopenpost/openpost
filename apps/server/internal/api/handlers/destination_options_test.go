package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

type destinationOptionsTestAdapter struct {
	platform.Adapter
	input       platform.DestinationOptionsInput
	searchInput platform.PublishingOptionsInput
	token       string
}

func (a *destinationOptionsTestAdapter) ListDestinationOptions(_ context.Context, accessToken string, input platform.DestinationOptionsInput) (map[string][]platform.DestinationOption, error) {
	a.token = accessToken
	a.input = input
	return map[string][]platform.DestinationOption{
		"youtube_playlists": {{Value: "playlist-1", Label: "Product videos"}},
	}, nil
}

func (a *destinationOptionsTestAdapter) SearchPublishingOptions(_ context.Context, accessToken string, input platform.PublishingOptionsInput) (platform.PublishingOptionsPage, error) {
	a.token = accessToken
	a.searchInput = input
	return platform.PublishingOptionsPage{
		Options:    []platform.DestinationOption{{Value: "playlist-2", Label: "Lisbon launches"}},
		NextCursor: "next-page",
	}, nil
}

type destinationOptionsTokenSource struct {
	accountID string
}

func (s *destinationOptionsTokenSource) GetValidAccessToken(_ context.Context, accountID string) (string, error) {
	s.accountID = accountID
	return "valid-access-token", nil
}

func TestThreadsLocationOptionsRequireLocationTaggingScope(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	ctx := context.Background()
	seedFKWorkspace(t, db, "ws-1", "", "user-1")
	_, err := db.NewInsert().Model(&models.WorkspaceMember{
		WorkspaceID: "ws-1",
		UserID:      "user-1",
		Role:        models.WorkspaceRoleAdmin,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.SocialAccount{
		ID:             "threads-1",
		WorkspaceID:    "ws-1",
		Slug:           "threads-main",
		Platform:       "threads",
		AccountID:      "threads-user-1",
		AccessTokenEnc: []byte("encrypted"),
		GrantedScopes:  "threads_basic threads_content_publish",
		IsActive:       true,
	}).Exec(ctx)
	require.NoError(t, err)

	adapter := &destinationOptionsTestAdapter{}
	tokenSource := &destinationOptionsTokenSource{}
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	NewDestinationOptionsHandler(db, testAuthenticator{}, platform.NewRegistry(map[string]platform.Adapter{
		"threads": adapter,
	}, nil), tokenSource).RegisterRoutes(api)

	emptyReq := httptest.NewRequestWithContext(
		t.Context(),
		http.MethodGet,
		"/api/v1/accounts/threads-1/publishing-options/threads_locations?search=",
		nil,
	)
	emptyReq.Header.Set("Authorization", "Bearer web-token")
	emptyRec := httptest.NewRecorder()
	e.ServeHTTP(emptyRec, emptyReq)
	require.Equal(t, http.StatusOK, emptyRec.Code, emptyRec.Body.String())
	var emptyOutput struct {
		Options []platform.DestinationOption `json:"options"`
	}
	require.NoError(t, json.Unmarshal(emptyRec.Body.Bytes(), &emptyOutput))
	require.Empty(t, emptyOutput.Options)
	require.Empty(t, tokenSource.accountID)

	req := httptest.NewRequestWithContext(
		t.Context(),
		http.MethodGet,
		"/api/v1/accounts/threads-1/publishing-options/threads_locations?search=Lisbon",
		nil,
	)
	req.Header.Set("Authorization", "Bearer web-token")
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)

	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), "Reconnect this Threads account")
	require.Empty(t, tokenSource.accountID)
	require.Empty(t, adapter.token)
}

type connectionBoardsProvider struct{ calls int }

func (p *connectionBoardsProvider) ListDestinationOptions(context.Context, string, platform.DestinationOptionsInput) (map[string][]platform.DestinationOption, error) {
	p.calls++
	return map[string][]platform.DestinationOption{"pinterest_boards": {
		{Value: "111", Label: "Quick Saves"}, {Value: "222", Label: "Recipes"},
	}}, nil
}

func TestZernioPinterestBoardsUseTheConnection(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	ctx := context.Background()
	seedFKWorkspace(t, db, "ws-1", "", "user-1")
	_, err := db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "ws-1", UserID: "user-1", Role: models.WorkspaceRoleViewer}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, "INSERT INTO publishing_connections (id, workspace_id, backend, backend_user_id, backend_workspace_id) VALUES ('pc-1','ws-1','zernio','u','w')")
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.SocialAccount{
		ID: "pin-1", WorkspaceID: "ws-1", Slug: "pin", Platform: "pinterest", AccountID: "pinterest-user", AccessTokenEnc: []byte{},
		PublishingConnectionID: "pc-1", PublishingBackend: models.PublishingBackendZernio, BackendAccountID: "zernio-account", IsActive: true,
	}).Exec(ctx)
	require.NoError(t, err)

	direct := &destinationOptionsTestAdapter{}
	tokens := &destinationOptionsTokenSource{}
	boards := &connectionBoardsProvider{}
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	handler := NewDestinationOptionsHandler(db, testAuthenticator{}, platform.NewRegistry(map[string]platform.Adapter{"pinterest": direct}, nil), tokens)
	handler.ConnectionOptions = func(_ context.Context, account models.SocialAccount) (platform.DestinationOptionsProvider, error) {
		require.Equal(t, "pin-1", account.ID)
		return boards, nil
	}
	handler.RegisterRoutes(api)

	req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1/accounts/pin-1/publishing-options/pinterest_boards?search=rec", nil)
	req.Header.Set("Authorization", "Bearer web-token")
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var output struct {
		Options []platform.DestinationOption `json:"options"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &output))
	require.Equal(t, []platform.DestinationOption{{Value: "222", Label: "Recipes"}}, output.Options)
	require.Equal(t, 1, boards.calls)
	require.Empty(t, tokens.accountID, "a Zernio account has no direct OAuth token")
	require.Empty(t, direct.token)

	req = httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1/accounts/pin-1/destination-options", nil)
	req.Header.Set("Authorization", "Bearer web-token")
	rec = httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var broad struct {
		Options map[string][]platform.DestinationOption `json:"options"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &broad))
	require.Len(t, broad.Options["pinterest_boards"], 2)
	require.Equal(t, 2, boards.calls)
	require.Empty(t, tokens.accountID)
	require.Empty(t, direct.token)
}
