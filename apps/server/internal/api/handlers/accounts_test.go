package handlers

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/diagnostics"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/tokenmanager"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func TestRefreshAccountMetadataSeparatesUnsupportedAndFailedProfiles(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name     string
		err      error
		status   int
		expected bool
	}{
		{"unsupported", platform.ErrAccountMetadataRefreshUnsupported, http.StatusNotImplemented, true},
		{"provider outage", &platform.HTTPError{StatusCode: http.StatusServiceUnavailable}, http.StatusBadGateway, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv := newAccountMetadataTestServer(t, &destinationAccountMetadataAdapter{refreshErr: tc.err})
			observed := diagnostics.WithResponseTracking(t.Context())
			response := srv.request(observed)
			require.Equal(t, tc.status, response.Code, response.Body.String())
			require.Equal(t, tc.expected, diagnostics.IsExpectedStatus(observed, response.Code))
		})
	}
}

func TestRefreshAccountMetadataDistinguishesMissingAdapterFromMissingTokenService(t *testing.T) {
	t.Parallel()
	srv := newAccountMetadataTestServer(t, nil)
	observed := diagnostics.WithResponseTracking(t.Context())
	response := srv.request(observed)
	require.Equal(t, http.StatusNotImplemented, response.Code)
	require.True(t, diagnostics.IsExpectedStatus(observed, response.Code))

	srv.handler.tokenSource = nil
	observed = diagnostics.WithResponseTracking(t.Context())
	response = srv.request(observed)
	require.Equal(t, http.StatusNotImplemented, response.Code)
	require.False(t, diagnostics.IsExpectedStatus(observed, response.Code))
}

func TestRefreshAccountMetadataForRevokedGrantRequiresReconnection(t *testing.T) {
	t.Parallel()
	adapter := &accountMetadataAdapter{}
	srv := newAccountMetadataTestServer(t, adapter)
	_, err := srv.db.NewInsert().Model(&models.OAuthGrant{ID: "grant-1", WorkspaceID: "ws-1", Provider: "x", RevokedAt: time.Now(), AccessTokenEnc: []byte("revoked")}).Exec(t.Context())
	require.NoError(t, err)
	srv.handler.tokenSource = tokenmanager.NewTokenManager(srv.db, nil)
	response := srv.request(t.Context())
	require.Equal(t, http.StatusConflict, response.Code, response.Body.String())
	require.Contains(t, response.Body.String(), "Reconnect")
	require.Empty(t, adapter.accessToken)
}

func TestRefreshAccountMetadataUsesDestinationAwareProviderCapability(t *testing.T) {
	t.Parallel()

	adapter := &destinationAccountMetadataAdapter{
		accountMetadataAdapter: accountMetadataAdapter{profile: &platform.UserProfile{ID: "authorization-owner"}},
		refreshedProfile:       &platform.UserProfile{ID: "provider-account-1", Username: "exact-destination"},
	}
	srv := newAccountMetadataTestServer(t, adapter)

	resp := srv.request(t.Context())
	require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
	require.Equal(t, "provider-account-1", adapter.request.AccountID)
	require.Equal(t, "oauth", adapter.request.CapabilityState["connection_type"])
	require.Empty(t, adapter.accessToken, "generic authorization-owner profile must not be fetched")
}

type accountMetadataTokenSource struct {
	err error
}

func (source accountMetadataTokenSource) GetValidAccessToken(context.Context, string) (string, error) {
	return "access-token", source.err
}

type accountMetadataAdapter struct {
	platform.Adapter
	profile     *platform.UserProfile
	accessToken string
}

func (adapter *accountMetadataAdapter) GetProfile(_ context.Context, accessToken string) (*platform.UserProfile, error) {
	adapter.accessToken = accessToken
	return adapter.profile, nil
}

func (adapter *accountMetadataAdapter) UploadMedia(context.Context, string, string, string, io.Reader) (string, error) {
	return "", nil
}

type destinationAccountMetadataAdapter struct {
	accountMetadataAdapter
	refreshedProfile *platform.UserProfile
	refreshErr       error
	request          platform.AccountMetadataRequest
}

func (adapter *destinationAccountMetadataAdapter) RefreshAccountMetadata(_ context.Context, _ string, input platform.AccountMetadataRequest) (*platform.UserProfile, error) {
	adapter.request = input
	return adapter.refreshedProfile, adapter.refreshErr
}

func newAccountMetadataTestServer(t *testing.T, adapter platform.Adapter) *accountsTestServer {
	t.Helper()
	db := testdb.New(t)
	_, err := db.NewInsert().Model(&models.Organization{ID: "org-1", Name: "Organization"}).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: "ws-1", OrganizationID: "org-1", Name: "Workspace"}).Exec(t.Context())
	require.NoError(t, err)
	seedHandlerUsers(t, db, "user-1")
	_, err = db.NewInsert().Model(&models.WorkspaceMember{
		WorkspaceID: "ws-1",
		UserID:      "user-1",
		Role:        models.WorkspaceRoleAdmin,
	}).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.SocialAccount{
		ID: "acc-1", WorkspaceID: "ws-1", Slug: "kept-slug", Platform: "x",
		AccountID: "provider-account-1", AccountUsername: "stored-name",
		AccountAvatarURL: "https://cdn.example/stored-avatar.jpg", OAuthGrantID: "grant-1",
		AccessTokenEnc: []byte("legacy-placeholder"), CapabilityState: `{"connection_type":"oauth"}`,
		IsActive: true,
	}).Exec(t.Context())
	require.NoError(t, err)

	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	handler := &OAuthHandler{
		db: db, auth: testAuthenticator{}, providers: platform.NewRegistry(map[string]platform.Adapter{"x": adapter}, nil),
		tokenSource: accountMetadataTokenSource{},
	}
	handler.UpdateAccount(api)
	handler.RefreshAccountMetadata(api)

	return &accountsTestServer{echo: e, db: db, handler: handler}
}

type accountsTestServer struct {
	echo    *echo.Echo
	db      *bun.DB
	handler *OAuthHandler
}

func (s *accountsTestServer) request(ctx context.Context) *httptest.ResponseRecorder {
	req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/api/v1/accounts/acc-1/refresh-metadata", nil)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer web-token")
	rec := httptest.NewRecorder()
	s.echo.ServeHTTP(rec, req)
	return rec
}

func TestAccountAliasPreservesProviderIdentity(t *testing.T) {
	t.Parallel()
	srv := newAccountMetadataTestServer(t, nil)
	for _, body := range []string{`{"slug":"team-x","alias":"Launch account"}`, `{"slug":"team-x"}`} {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPatch, "/api/v1/accounts/acc-1", strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer web-token")
		rec := httptest.NewRecorder()
		srv.echo.ServeHTTP(rec, req)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var response map[string]any
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &response))
		require.Equal(t, "Launch account", response["alias"])
		var stored models.SocialAccount
		require.NoError(t, srv.db.NewSelect().Model(&stored).Where("id = ?", "acc-1").Scan(t.Context()))
		require.Equal(t, "stored-name", stored.AccountUsername)
	}
}
