package mcpoauth

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/apitokens"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func TestCreateAndExchangeCodeWithClientMetadata(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	db := newMCPOAuthTestDB(t)
	seedMCPOAuthUser(ctx, t, db)
	seedMCPOAuthWorkspace(ctx, t, db, "ws-1", "user-1")
	redirectURI := "https://chatgpt.com/connector/oauth/callback/openpost"
	client := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		require.Equal(t, "/client.json", r.URL.Path)
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprintf(w, `{
			"client_name":"ChatGPT OpenPost",
			"redirect_uris":["%s"],
			"token_endpoint_auth_method":"none",
			"grant_types":["authorization_code"],
			"response_types":["code"],
			"scope":"mcp:read"
		}`, redirectURI)
	}))
	t.Cleanup(client.Close)

	verifier := strings.Repeat("a", 43)
	service := NewService(db, apitokens.NewService(db))
	service.SetHTTPClient(client.Client())
	created, err := service.CreateAuthorizationCode(ctx, AuthorizationRequest{
		Actor:               workspaceaccess.ActorFacts{UserID: "user-1"},
		UserID:              "user-1",
		WorkspaceID:         "ws-1",
		ResponseType:        "code",
		ClientID:            client.URL + "/client.json",
		RedirectURI:         redirectURI,
		Scope:               "mcp:read",
		State:               "state-1",
		CodeChallenge:       pkceChallenge(verifier),
		CodeChallengeMethod: CodeChallengeMethodS256,
		Resource:            "https://app.openpost.test/mcp",
		ExpectedResource:    "https://app.openpost.test/mcp",
	})
	require.NoError(t, err)
	require.NotEmpty(t, created.Code)

	redirect, err := url.Parse(created.RedirectURL.String())
	require.NoError(t, err)
	require.Equal(t, redirectURI, redirect.Scheme+"://"+redirect.Host+redirect.Path)
	require.Equal(t, "state-1", redirect.Query().Get("state"))
	require.Equal(t, "https://app.openpost.test", redirect.Query().Get("iss"))
	require.NotEmpty(t, redirect.Query().Get("code"))

	var storedCode models.MCPOAuthCode
	require.NoError(t, db.NewSelect().Model(&storedCode).Scan(ctx))
	require.Equal(t, "ChatGPT OpenPost", storedCode.ClientName)
	require.Equal(t, "ws-1", storedCode.WorkspaceID)
	require.NotEqual(t, created.Code, storedCode.CodeHash)
	require.Len(t, storedCode.CodeHash, 64)

	exchanged, err := service.ExchangeCode(ctx, TokenRequest{
		GrantType:    "authorization_code",
		Code:         created.Code,
		RedirectURI:  redirectURI,
		ClientID:     client.URL + "/client.json",
		CodeVerifier: verifier,
		Resource:     "https://app.openpost.test/mcp",
	})
	require.NoError(t, err)
	require.True(t, strings.HasPrefix(exchanged.AccessToken, "op_cli_"))
	require.Equal(t, "mcp:read", exchanged.Scope)
	require.Equal(t, "https://app.openpost.test/mcp", exchanged.Resource)

	principal, err := apitokens.NewService(db).ValidateToken(ctx, exchanged.AccessToken)
	require.NoError(t, err)
	require.Equal(t, "mcp:read", principal.Scope)
	require.Equal(t, "https://app.openpost.test/mcp", principal.Audience)
	require.Equal(t, "ws-1", principal.WorkspaceID)
	require.Equal(t, "ChatGPT OpenPost", principal.TokenName)
	require.Equal(t, client.URL+"/client.json", principal.ClientID)

	_, err = service.ExchangeCode(ctx, TokenRequest{
		GrantType:    "authorization_code",
		Code:         created.Code,
		RedirectURI:  redirectURI,
		ClientID:     client.URL + "/client.json",
		CodeVerifier: verifier,
		Resource:     "https://app.openpost.test/mcp",
	})
	require.ErrorIs(t, err, ErrInvalidGrant)
}

func TestCreateAuthorizationCodeRejectsRedirectOutsideClientMetadata(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	db := newMCPOAuthTestDB(t)
	seedMCPOAuthUser(ctx, t, db)
	client := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"redirect_uris":["https://chatgpt.com/connector/oauth/callback/openpost"],"token_endpoint_auth_method":"none"}`))
	}))
	t.Cleanup(client.Close)

	service := NewService(db, apitokens.NewService(db))
	service.SetHTTPClient(client.Client())
	_, err := service.CreateAuthorizationCode(ctx, AuthorizationRequest{
		UserID:              "user-1",
		ResponseType:        "code",
		ClientID:            client.URL,
		RedirectURI:         "https://evil.example/callback",
		CodeChallenge:       pkceChallenge(strings.Repeat("b", 43)),
		CodeChallengeMethod: CodeChallengeMethodS256,
		ExpectedResource:    "https://app.openpost.test/mcp",
	})
	require.ErrorIs(t, err, ErrInvalidClient)
}

func TestExchangeCodeRejectsWrongVerifierAndResource(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	db := newMCPOAuthTestDB(t)
	seedMCPOAuthUser(ctx, t, db)
	verifier := strings.Repeat("c", 43)
	service := NewService(db, apitokens.NewService(db))
	created, err := service.CreateAuthorizationCode(ctx, AuthorizationRequest{
		UserID:              "user-1",
		ResponseType:        "code",
		ClientID:            "chatgpt",
		RedirectURI:         "https://chatgpt.com/connector/oauth/callback/openpost",
		CodeChallenge:       pkceChallenge(verifier),
		CodeChallengeMethod: CodeChallengeMethodS256,
		ExpectedResource:    "https://app.openpost.test/mcp",
	})
	require.NoError(t, err)

	_, err = service.ExchangeCode(ctx, TokenRequest{
		GrantType:    "authorization_code",
		Code:         created.Code,
		RedirectURI:  "https://chatgpt.com/connector/oauth/callback/openpost",
		ClientID:     "chatgpt",
		CodeVerifier: strings.Repeat("d", 43),
	})
	require.ErrorIs(t, err, ErrInvalidGrant)

	_, err = service.ExchangeCode(ctx, TokenRequest{
		GrantType:    "authorization_code",
		Code:         created.Code,
		RedirectURI:  "https://chatgpt.com/connector/oauth/callback/openpost",
		ClientID:     "chatgpt",
		CodeVerifier: verifier,
		Resource:     "https://other.example/mcp",
	})
	require.ErrorIs(t, err, ErrUnsupportedResource)
}

func newMCPOAuthTestDB(t *testing.T) *bun.DB {
	t.Helper()

	return testdb.New(t)
}

func seedMCPOAuthWorkspace(ctx context.Context, t *testing.T, db *bun.DB, workspaceID, userID string) {
	t.Helper()
	_, err := db.NewInsert().Model(&models.Workspace{
		ID:   workspaceID,
		Name: "Workspace",
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.WorkspaceMember{
		WorkspaceID: workspaceID,
		UserID:      userID,
		Role:        models.WorkspaceRoleAdmin,
	}).Exec(ctx)
	require.NoError(t, err)
}

func seedMCPOAuthUser(ctx context.Context, t *testing.T, db *bun.DB) {
	t.Helper()
	_, err := db.NewInsert().Model(&models.User{
		ID:           "user-1",
		Email:        "user@example.com",
		PasswordHash: "hash",
		CreatedAt:    time.Now().UTC(),
	}).Exec(ctx)
	require.NoError(t, err)
}

func pkceChallenge(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func TestExchangeRechecksApprovalAndSpendsRefusedCode(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, scope, change string
		allowed             bool
	}{
		{"member removed", "mcp:read", "DELETE FROM workspace_members WHERE user_id='user-1'", false},
		{"viewer at exchange", "mcp:full", "UPDATE workspace_members SET role='viewer'", true},
		{"viewer at approval", "mcp:full", "", true},
		{"provider disabled", "mcp:full", "UPDATE identity_providers SET is_active=false", false},
		{"reader retained", "mcp:read", "UPDATE workspace_members SET role='viewer'", true},
		{"policy changed", "mcp:read", "UPDATE organization_sso_policies SET api_token_mode='deny'", false},
		{"provider no longer allowed", "mcp:read", "UPDATE organization_sso_policies SET provider_ids='[]'", false},
		{"expiry elapsed", "mcp:read", "UPDATE mcp_oauth_codes SET token_expires_at=now()-interval '1 minute'", false},
		{"token lifetime limited", "mcp:read", "UPDATE organization_sso_policies SET max_token_lifetime_seconds=300", false},
		{"live approval", "mcp:full", "", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, db := t.Context(), newMCPOAuthTestDB(t)
			seedMCPOAuthUser(ctx, t, db)
			now := time.Now().UTC()
			for _, row := range []any{
				&models.Organization{ID: "org", Name: "Studio", CreatedByID: "user-1"},
				&models.Workspace{ID: "ws-1", Name: "Studio", OrganizationID: "org"},
				&models.WorkspaceMember{WorkspaceID: "ws-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive},
				&models.IdentityProvider{ID: "provider", OrganizationID: "org", Source: "database", Issuer: "https://idp.example.test", Name: "Company", ClientID: "client", Scopes: "openid email", EmailClaim: "email", NameClaim: "name", IsActive: true},
				&models.OrganizationSSOPolicy{OrganizationID: "org", Mode: models.OrganizationSSOModeRequired, ProviderIDs: `["provider"]`, AssuranceMaxAgeSeconds: 3600, APITokenMode: models.OrganizationSSOTokensScoped, MaxTokenLifetimeSeconds: 3600, UpdatedByUserID: "user-1"},
				&models.UserSession{ID: "session", UserID: "user-1", ExpiresAt: now.Add(time.Hour)},
				&models.SessionIdentityAssurance{SessionID: "session", ProviderID: "provider", UserID: "user-1", AuthTime: now, ExpiresAt: now.Add(time.Hour), AMR: `["mfa"]`},
			} {
				_, err := db.NewInsert().Model(row).Exec(ctx)
				require.NoError(t, err)
			}
			if tc.name == "viewer at approval" {
				_, err := db.ExecContext(ctx, "UPDATE workspace_members SET role='viewer'")
				require.NoError(t, err)
			}
			service := NewService(db, apitokens.NewService(db))
			verifier := strings.Repeat("c", 43)
			req := TokenRequest{GrantType: "authorization_code", ClientID: "chatgpt", RedirectURI: "https://chatgpt.com/connector/oauth/callback/openpost", CodeVerifier: verifier, Resource: "https://app.openpost.test/mcp"}
			created, err := service.CreateAuthorizationCode(ctx, AuthorizationRequest{
				Actor: workspaceaccess.ActorFacts{UserID: "user-1", SessionID: "session"}, UserID: "user-1", WorkspaceID: "ws-1", Scope: tc.scope, ResponseType: "code",
				ClientID: req.ClientID, RedirectURI: req.RedirectURI, ExpectedResource: req.Resource,
				CodeChallenge: pkceChallenge(verifier), CodeChallengeMethod: CodeChallengeMethodS256,
				OrganizationID: "org", IdentityProviderID: "provider", AssuredAt: now, TokenExpiresAt: now.Add(30 * time.Minute),
			})
			require.NoError(t, err)
			req.Code = created.Code
			if tc.change != "" {
				result, err := db.ExecContext(ctx, tc.change)
				require.NoError(t, err)
				count, err := result.RowsAffected()
				require.NoError(t, err)
				require.EqualValues(t, 1, count)
			}
			result, err := service.ExchangeCode(ctx, req)
			if tc.allowed {
				require.NoError(t, err)
				require.NotEmpty(t, result.AccessToken)
			} else {
				require.ErrorIs(t, err, ErrInvalidGrant)
				require.Nil(t, result)
			}
			var code models.MCPOAuthCode
			require.NoError(t, db.NewSelect().Model(&code).Scan(ctx))
			require.False(t, code.ConsumedAt.IsZero())
			_, err = service.ExchangeCode(ctx, req)
			require.ErrorIs(t, err, ErrInvalidGrant)
			count, err := db.NewSelect().Model((*models.APIToken)(nil)).Count(ctx)
			require.NoError(t, err)
			if tc.allowed {
				require.EqualValues(t, 1, count)
			} else {
				require.Zero(t, count)
			}
		})
	}
}

func TestExchangeRollsBackOnTokenStorageError(t *testing.T) {
	t.Parallel()
	ctx, db := t.Context(), newMCPOAuthTestDB(t)
	seedMCPOAuthUser(ctx, t, db)
	s := NewService(db, apitokens.NewService(db))
	verifier := strings.Repeat("x", 43)
	req := TokenRequest{GrantType: "authorization_code", ClientID: "chatgpt", RedirectURI: "https://chatgpt.com/connector/oauth/callback/openpost", CodeVerifier: verifier, Resource: "https://app.openpost.test/mcp"}
	created, err := s.CreateAuthorizationCode(ctx, AuthorizationRequest{UserID: "user-1", ResponseType: "code", ClientID: req.ClientID, RedirectURI: req.RedirectURI, ExpectedResource: req.Resource, CodeChallenge: pkceChallenge(verifier), CodeChallengeMethod: CodeChallengeMethodS256})
	require.NoError(t, err)
	req.Code = created.Code
	_, err = db.ExecContext(ctx, "ALTER TABLE api_tokens ADD CONSTRAINT unavailable CHECK (false)")
	require.NoError(t, err)
	_, err = s.ExchangeCode(ctx, req)
	require.Error(t, err)
	_, err = db.ExecContext(ctx, "ALTER TABLE api_tokens DROP CONSTRAINT unavailable")
	require.NoError(t, err)
	result, err := s.ExchangeCode(ctx, req)
	require.NoError(t, err)
	require.NotEmpty(t, result.AccessToken)
}
