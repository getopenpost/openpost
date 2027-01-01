package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/accountfeatures"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/mastodonapps"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// Fakes for accountfeatures provider support

type fakeMessagingProvider struct {
	platform.Adapter
	support platform.MessagingSupport
}

func (f fakeMessagingProvider) MessagingSupport() platform.MessagingSupport { return f.support }
func (fakeMessagingProvider) FetchMessages(_ context.Context, _ string, _ platform.FetchMessagesRequest) (platform.FetchMessagesResult, error) {
	return platform.FetchMessagesResult{}, nil
}
func (fakeMessagingProvider) SendMessage(_ context.Context, _ string, _ platform.SendMessageRequest) (platform.SendMessageResult, error) {
	return platform.SendMessageResult{}, nil
}

type accountFeaturesTestServer struct {
	echo    *echo.Echo
	db      *bun.DB
	service *accountfeatures.Service
}

func newAccountFeaturesTestServer(t *testing.T, providers map[string]platform.Adapter) *accountFeaturesTestServer {
	t.Helper()
	db := testdb.New(t)
	ctx := context.Background()
	_, err := db.NewInsert().Model(&models.User{ID: "user-1", Email: "user@example.com"}).Exec(ctx)
	require.NoError(t, err)
	seedFKWorkspace(t, db, "ws-1", "org-1", "user-1")
	_, err = db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "ws-1", UserID: "user-1", Role: models.WorkspaceRoleEditor, Status: models.WorkspaceMemberStatusActive}).Exec(ctx)
	require.NoError(t, err)
	seedFKWorkspace(t, db, "ws-2", "org-1", "user-1")
	_, err = db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "ws-2", UserID: "user-1", Role: models.WorkspaceRoleEditor, Status: models.WorkspaceMemberStatusActive}).Exec(ctx)
	require.NoError(t, err)

	if providers == nil {
		providers = map[string]platform.Adapter{}
	}
	svc := accountfeatures.NewService(db, platform.NewRegistry(providers, nil), nil)
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	handler := NewAccountFeaturesHandler(svc, testAuthenticator{})
	handler.ReadFeatures(api)
	handler.SaveFeatures(api)

	// Also wire OAuth shim server for legacy tests
	oauthHandler := &OAuthHandler{db: db, auth: testAuthenticator{}}
	oauthHandler.SetAccountFeaturesService(svc)
	// need providers for oauth handler as well
	oauthHandler.providers = platform.NewRegistry(providers, nil)
	oauthHandler.accountFeatures = svc
	oauthHandler.ListAccounts(api)
	oauthHandler.UpdateAccount(api)

	return &accountFeaturesTestServer{echo: e, db: db, service: svc}
}

func (s *accountFeaturesTestServer) request(t *testing.T, method, path string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		require.NoError(t, json.NewEncoder(&buf).Encode(body))
	}
	req := httptest.NewRequestWithContext(t.Context(), method, path, &buf)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer web-token")
	rec := httptest.NewRecorder()
	s.echo.ServeHTTP(rec, req)
	return rec
}

func seedAccount(t *testing.T, db *bun.DB, id, workspaceID, grantedScopes string) {
	t.Helper()
	_, err := db.NewInsert().Model(&models.SocialAccount{
		ID: id, WorkspaceID: workspaceID, Slug: id, Platform: "x", AccountID: "remote-" + id,
		AccessTokenEnc: []byte("tok"), GrantedScopes: grantedScopes, IsActive: true,
	}).Exec(t.Context())
	require.NoError(t, err)
}

type countingPlanPolicy struct{ calls atomic.Int32 }

func (p *countingPlanPolicy) Allowed(context.Context, string, string) (bool, string) {
	p.calls.Add(1)
	return true, ""
}

type countingQueryHook struct{ queries atomic.Int32 }

func (h *countingQueryHook) BeforeQuery(ctx context.Context, _ *bun.QueryEvent) context.Context {
	h.queries.Add(1)
	return ctx
}

func (*countingQueryHook) AfterQuery(context.Context, *bun.QueryEvent) {}

// Listing account features must cost the same number of database queries and
// plan checks for one account as for many, while each account keeps its own
// stored choice.
func TestAccountFeatureReadCostDoesNotGrowWithAccounts(t *testing.T) {
	t.Parallel()
	srv := newAccountFeaturesTestServer(t, nil)
	policy := &countingPlanPolicy{}
	srv.service.SetPlanPolicy(policy)
	hook := &countingQueryHook{}
	srv.db.AddQueryHook(hook)
	ids := []string{"acct-1", "acct-2", "acct-3", "acct-4", "acct-5", "acct-6"}
	for _, id := range ids {
		seedAccount(t, srv.db, id, "ws-1", "")
	}
	_, err := srv.db.NewInsert().Model(&models.AccountFeature{
		SocialAccountID: "acct-4", WorkspaceID: "ws-1", Feature: accountfeatures.FeatureAnalytics,
		Enabled: true, Source: "user", DecidedByUserID: "user-1",
	}).Exec(t.Context())
	require.NoError(t, err)

	read := func(accounts []string) []FeatureStateResponse {
		hook.queries.Store(0)
		policy.calls.Store(0)
		path := "/api/v1/account-features?workspace_id=ws-1&account_ids=" + strings.Join(accounts, ",")
		response := srv.request(t, http.MethodGet, path, nil)
		require.Equal(t, http.StatusOK, response.Code, response.Body.String())
		var features []FeatureStateResponse
		require.NoError(t, json.Unmarshal(response.Body.Bytes(), &features))
		require.Len(t, features, len(accounts)*len(accountfeatures.ValidFeatures))
		return features
	}
	read(ids[:1])
	queriesForOne, plansForOne := hook.queries.Load(), policy.calls.Load()
	features := read(ids)
	require.Equal(t, queriesForOne, hook.queries.Load(), "database queries grew with the number of accounts")
	require.Equal(t, plansForOne, policy.calls.Load(), "plan checks grew with the number of accounts")
	for _, feature := range features {
		stored := feature.SocialAccountID == "acct-4" && feature.Feature == accountfeatures.FeatureAnalytics
		require.Equal(t, stored, feature.StoredExists, "%s %s", feature.SocialAccountID, feature.Feature)
		require.Equal(t, stored, feature.StoredEnabled, "%s %s", feature.SocialAccountID, feature.Feature)
	}
	// A directory of independently connected servers must also take one
	// registration query, regardless of the account or feature count.
	enc := crypto.NewTokenEncryptor("test-secret-key")
	srv.service.Adapters = platform.NewRegistry(nil, mastodonapps.NewService(srv.db, enc, mastodonapps.Options{}))
	secret, err := enc.Encrypt("secret")
	require.NoError(t, err)
	for _, id := range ids {
		host := id + ".example"
		server := "https://" + host
		_, err := srv.db.NewUpdate().Model((*models.SocialAccount)(nil)).
			Set("platform = 'mastodon'").Set("instance_url = ?", server).Where("id = ?", id).Exec(t.Context())
		require.NoError(t, err)
		_, err = srv.db.NewInsert().Model(&models.MastodonInstance{
			ID: id, Host: host, InstanceURL: server, Provider: "mastodon", ClientID: id, ClientSecretEnc: secret,
		}).Exec(t.Context())
		require.NoError(t, err)
	}
	read(ids[:1])
	queriesForOne = hook.queries.Load()
	features = read(ids)
	require.Equal(t, queriesForOne, hook.queries.Load(), "server lookups grew with the number of accounts")
	for _, feature := range features {
		if feature.Feature == accountfeatures.FeatureGrow {
			require.True(t, feature.Supported, feature.SocialAccountID)
		}
	}
}

func TestYouTubeEngagementRequiresCommentPermission(t *testing.T) {
	t.Parallel()
	srv := newAccountFeaturesTestServer(t, map[string]platform.Adapter{
		"youtube": platform.NewYouTubeAdapter("client", "secret", "https://example.com/callback"),
	})
	oldScopes := "https://www.googleapis.com/auth/youtube https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/youtube.upload"
	seedAccount(t, srv.db, "youtube-account", "ws-1", oldScopes)
	_, err := srv.db.NewUpdate().Model((*models.SocialAccount)(nil)).Set("platform = ?", "youtube").Where("id = ?", "youtube-account").Exec(t.Context())
	require.NoError(t, err)
	readEngagement := func() FeatureStateResponse {
		response := srv.request(t, http.MethodGet, "/api/v1/account-features?workspace_id=ws-1&account_ids=youtube-account", nil)
		require.Equal(t, http.StatusOK, response.Code, response.Body.String())
		var features []FeatureStateResponse
		require.NoError(t, json.Unmarshal(response.Body.Bytes(), &features))
		for _, feature := range features {
			if feature.Feature == accountfeatures.FeatureEngagement {
				return feature
			}
		}
		t.Fatal("missing engagement feature")
		return FeatureStateResponse{}
	}
	feature := readEngagement()
	require.Equal(t, accountfeatures.AvailabilityMissingScope, feature.Availability)
	require.Equal(t, []string{"https://www.googleapis.com/auth/youtube.force-ssl"}, feature.MissingScopes)
	require.False(t, feature.EffectiveEnabled)
	_, err = srv.db.NewUpdate().Model((*models.SocialAccount)(nil)).Set("granted_scopes = ?", oldScopes+" https://www.googleapis.com/auth/youtube.force-ssl").Where("id = ?", "youtube-account").Exec(t.Context())
	require.NoError(t, err)
	feature = readEngagement()
	require.Equal(t, accountfeatures.AvailabilityAvailable, feature.Availability)
	require.Empty(t, feature.MissingScopes)
}

func TestAccountFeaturesAuthViewerAndCrossWorkspace(t *testing.T) {
	t.Parallel()
	providers := map[string]platform.Adapter{
		"x": fakeMessagingProvider{support: platform.MessagingSupport{Enabled: true}},
	}
	// Create server where user-1 is viewer in ws-1
	db := testdb.New(t)
	ctx := t.Context()
	_, err := db.NewInsert().Model(&models.User{ID: "user-1", Email: "user@example.com"}).Exec(ctx)
	require.NoError(t, err)
	seedFKWorkspace(t, db, "ws-1", "org-1", "user-1")
	_, err = db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "ws-1", UserID: "user-1", Role: models.WorkspaceRoleViewer, Status: models.WorkspaceMemberStatusActive}).Exec(ctx)
	require.NoError(t, err)
	seedFKWorkspace(t, db, "ws-2", "org-1", "user-1")
	_, err = db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "ws-2", UserID: "user-1", Role: models.WorkspaceRoleEditor, Status: models.WorkspaceMemberStatusActive}).Exec(ctx)
	require.NoError(t, err)
	svc := accountfeatures.NewService(db, platform.NewRegistry(providers, nil), nil)
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	handler := NewAccountFeaturesHandler(svc, testAuthenticator{})
	handler.ReadFeatures(api)
	handler.SaveFeatures(api)
	// Also need OAuth shim for cross-workspace later? Not needed
	seedAccount(t, db, "acc-1", "ws-1", "")
	seedAccount(t, db, "acc-cross", "ws-2", "")

	// Viewer can read (ws-1 viewer)
	req := httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/v1/account-features?workspace_id=ws-1&account_ids=acc-1", nil)
	req.Header.Set("Authorization", "Bearer web-token")
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code)

	// Viewer cannot write (needs edit)
	req = httptest.NewRequestWithContext(ctx, http.MethodPost, "/api/v1/account-features", bytes.NewBufferString(`{"workspace_id":"ws-1","choices":[{"account_id":"acc-1","feature":"messaging","enabled":true}]}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer web-token")
	rec = httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	require.Equal(t, http.StatusForbidden, rec.Code)

	// Cross-workspace rejection: account belongs to ws-2 but workspace_id ws-1, using editor server for ws-2? Use original srv for cross check with editor
	srv2 := newAccountFeaturesTestServer(t, providers)
	seedAccount(t, srv2.db, "acc-cross2", "ws-2", "")
	req = httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1/account-features?workspace_id=ws-1&account_ids=acc-cross2", nil)
	req.Header.Set("Authorization", "Bearer web-token")
	rec = httptest.NewRecorder()
	srv2.echo.ServeHTTP(rec, req)
	require.Equal(t, http.StatusNotFound, rec.Code)
}
