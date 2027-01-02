package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/tokenmanager"
	"github.com/openpost/backend/internal/services/youtubeprofile"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

type authorizationRevokingAdapter struct {
	providerAvailabilityAdapter
	token string
	err   error
}

func (a *authorizationRevokingAdapter) RevokeAuthorization(_ context.Context, token string) error {
	a.token = token
	return a.err
}

func TestAccountIsRemovedWhenTheNetworkDoesNotAnswer(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	ctx := t.Context()
	_, err := db.NewInsert().Model(&models.Organization{ID: "organization-1", Name: "OAuth"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: "workspace-1", OrganizationID: "organization-1", Name: "OAuth"}).Exec(ctx)
	require.NoError(t, err)
	seedHandlerUsers(t, db, "user-1")
	_, err = db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "workspace-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin}).Exec(ctx)
	require.NoError(t, err)
	encryptor := crypto.NewTokenEncryptor("test-key")
	encrypted, err := encryptor.Encrypt("provider-access")
	require.NoError(t, err)
	grant := models.OAuthGrant{
		ID: "grant-1", WorkspaceID: "workspace-1", Provider: "pinterest", ProviderProjectID: "pin-app",
		ProviderSubject: "openpost", AccessTokenEnc: encrypted, TokenVersion: 1, ExecutionMode: "oauth2",
		AuthorizationEvidence: `{"source":"test"}`, ValidationStatus: "valid", ValidatedAt: time.Now().UTC(),
		CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC(),
	}
	_, err = db.NewInsert().Model(&grant).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.SocialAccount{
		ID: "account-1", WorkspaceID: "workspace-1", Platform: "pinterest", AccountID: "openpost",
		OAuthGrantID: grant.ID, AccessTokenEnc: []byte{}, RefreshTokenEnc: []byte{}, IsActive: true,
	}).Exec(ctx)
	require.NoError(t, err)

	adapter := &authorizationRevokingAdapter{err: errors.New("provider unavailable")}
	handler := NewOAuthHandler(db, encryptor, platform.NewRegistry(map[string]platform.Adapter{"pinterest": adapter}, nil), testAuthenticator{}, false, "https://app.openpost.test")
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	handler.RevokeAccountGrant(api)

	response := oauthSelectionRequest(t, e, http.MethodDelete, "/api/v1/accounts/account-1/grant", nil, true)
	require.Equal(t, http.StatusNoContent, response.Code, response.Body.String())
	require.Equal(t, "provider-access", adapter.token, "the network is still asked first")
	require.NoError(t, db.NewSelect().Model(&grant).Where("id = ?", grant.ID).Scan(ctx))
	require.False(t, grant.RevokedAt.IsZero())
	require.Empty(t, grant.AccessTokenEnc, "nothing that still opens the account stays behind")
	var account models.SocialAccount
	require.NoError(t, db.NewSelect().Model(&account).Where("id = ?", "account-1").Scan(ctx))
	require.False(t, account.IsActive)
}

func TestDisconnectDestinationAndRevokeSharedGrantHaveDistinctImpact(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	db := testdb.New(t)
	_, err := db.NewInsert().Model(&models.Organization{ID: "organization-1", Name: "OAuth"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: "workspace-1", OrganizationID: "organization-1", Name: "OAuth"}).Exec(ctx)
	require.NoError(t, err)
	seedHandlerUsers(t, db, "user-1")
	_, err = db.NewInsert().Model(&models.WorkspaceMember{
		WorkspaceID: "workspace-1",
		UserID:      "user-1",
		Role:        models.WorkspaceRoleAdmin,
	}).Exec(ctx)
	require.NoError(t, err)
	grant := &models.OAuthGrant{
		ID:                    "grant-1",
		WorkspaceID:           "workspace-1",
		Provider:              "linkedin",
		ProviderProjectID:     "project-1",
		ProviderSubject:       "member-1",
		AccessTokenEnc:        []byte("encrypted-access"),
		RefreshTokenEnc:       []byte("encrypted-refresh"),
		AccessTokenExpiresAt:  time.Now().UTC().Add(time.Hour),
		RefreshTokenExpiresAt: time.Now().UTC().Add(24 * time.Hour),
		TokenVersion:          4,
		ExecutionMode:         "oauth2",
		AuthorizationEvidence: `{"source":"test"}`,
		ValidationStatus:      "valid",
		CreatedAt:             time.Now().UTC(),
		UpdatedAt:             time.Now().UTC(),
	}
	_, err = db.NewInsert().Model(grant).Exec(ctx)
	require.NoError(t, err)
	loneGrant := *grant
	loneGrant.ID = "grant-lone"
	loneGrant.ProviderSubject = "member-lone"
	loneGrant.AccessTokenEnc = []byte("encrypted-lone-access")
	loneGrant.RefreshTokenEnc = []byte("encrypted-lone-refresh")
	_, err = db.NewInsert().Model(&loneGrant).Exec(ctx)
	require.NoError(t, err)
	accounts := []models.SocialAccount{
		{ID: "account-person", WorkspaceID: "workspace-1", Platform: "linkedin", AccountID: "urn:li:person:member-1", OAuthGrantID: grant.ID, AccessTokenEnc: []byte{}, IsActive: true},
		{ID: "account-page", WorkspaceID: "workspace-1", Platform: "linkedin", AccountID: "urn:li:organization:42", OAuthGrantID: grant.ID, AccessTokenEnc: []byte{}, IsActive: true},
		{ID: "account-lone", WorkspaceID: "workspace-1", Platform: "linkedin", AccountID: "urn:li:organization:99", OAuthGrantID: loneGrant.ID, AccessTokenEnc: []byte{}, IsActive: true},
	}
	_, err = db.NewInsert().Model(&accounts).Exec(ctx)
	require.NoError(t, err)
	require.NoError(t, tokenmanager.ScheduleGrantRefreshJob(ctx, db, grant.ID, grant.AccessTokenExpiresAt))

	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	handler := NewOAuthHandler(db, crypto.NewTokenEncryptor("test-key"), nil, testAuthenticator{}, false, "https://app.openpost.test")
	handler.ListAccounts(api)
	handler.DisconnectAccount(api)
	handler.RevokeAccountGrant(api)

	list := oauthSelectionRequest(t, e, http.MethodGet, "/api/v1/accounts?workspace_id=workspace-1", nil, true)
	require.Equal(t, http.StatusOK, list.Code, list.Body.String())
	var listed []AccountResponse
	require.NoError(t, json.Unmarshal(list.Body.Bytes(), &listed))
	require.Len(t, listed, 3)
	listedByID := make(map[string]AccountResponse, len(listed))
	for _, account := range listed {
		listedByID[account.ID] = account
	}
	for _, accountID := range []string{"account-person", "account-page"} {
		require.Equal(t, 2, listedByID[accountID].GrantDestinationCount)
		require.True(t, listedByID[accountID].SharedGrant)
	}
	require.Equal(t, 1, listedByID["account-lone"].GrantDestinationCount)
	require.False(t, listedByID["account-lone"].SharedGrant)

	disconnect := oauthSelectionRequest(t, e, http.MethodDelete, "/api/v1/accounts/account-person", nil, true)
	require.Equal(t, http.StatusNoContent, disconnect.Code, disconnect.Body.String())
	var person, page models.SocialAccount
	require.NoError(t, db.NewSelect().Model(&person).Where("id = ?", "account-person").Scan(ctx))
	require.NoError(t, db.NewSelect().Model(&page).Where("id = ?", "account-page").Scan(ctx))
	require.False(t, person.IsActive)
	require.True(t, page.IsActive, "disconnecting one destination must not affect a sibling")
	require.NoError(t, db.NewSelect().Model(grant).Where("id = ?", grant.ID).Scan(ctx))
	require.True(t, grant.RevokedAt.IsZero())
	require.NotEmpty(t, grant.AccessTokenEnc)

	disconnectLast := oauthSelectionRequest(t, e, http.MethodDelete, "/api/v1/accounts/account-page", nil, true)
	require.Equal(t, http.StatusConflict, disconnectLast.Code, disconnectLast.Body.String())
	require.Contains(t, disconnectLast.Body.String(), "last destination")
	require.NoError(t, db.NewSelect().Model(&page).Where("id = ?", "account-page").Scan(ctx))
	require.True(t, page.IsActive, "the last destination must remain active until its grant is revoked")
	require.NoError(t, db.NewSelect().Model(grant).Where("id = ?", grant.ID).Scan(ctx))
	require.True(t, grant.RevokedAt.IsZero())
	require.NotEmpty(t, grant.AccessTokenEnc, "a refused disconnect must not orphan or clear the live grant")

	revoke := oauthSelectionRequest(t, e, http.MethodDelete, "/api/v1/accounts/account-page/grant", nil, true)
	require.Equal(t, http.StatusNoContent, revoke.Code, revoke.Body.String())
	require.NoError(t, db.NewSelect().Model(&person).Where("id = ?", "account-person").Scan(ctx))
	require.NoError(t, db.NewSelect().Model(&page).Where("id = ?", "account-page").Scan(ctx))
	require.False(t, person.IsActive)
	require.False(t, page.IsActive)
	require.NoError(t, db.NewSelect().Model(grant).Where("id = ?", grant.ID).Scan(ctx))
	require.False(t, grant.RevokedAt.IsZero())
	require.Equal(t, "user-1", grant.RevokedByID)
	require.Equal(t, "user_revoked", grant.RevocationReason)
	require.Equal(t, "revoked", grant.ValidationStatus)
	require.EqualValues(t, 5, grant.TokenVersion)
	require.Empty(t, grant.AccessTokenEnc)
	require.Empty(t, grant.RefreshTokenEnc)

	pending, err := db.NewSelect().Model((*models.Job)(nil)).
		Where("type = ? AND status = ?", "refresh_token", "pending").
		Count(ctx)
	require.NoError(t, err)
	require.Zero(t, pending)
}

func TestYouTubeRevocationCommitsBeforeRetryableCleanup(t *testing.T) {
	t.Parallel()
	for _, failure := range []string{"retention", "queue"} {
		t.Run(failure, func(t *testing.T) {
			db := newAnalyticsHandlerTestDB(t, "revoke-ws")
			ctx := t.Context()
			now := time.Now().UTC()
			seedHandlerUsers(t, db, "user-1")
			_, err := db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "revoke-ws", UserID: "user-1", Role: models.WorkspaceRoleAdmin}).Exec(ctx)
			require.NoError(t, err)
			encryptor := crypto.NewTokenEncryptor("test-key")
			token, err := encryptor.Encrypt("provider-access")
			require.NoError(t, err)
			grant := &models.OAuthGrant{ID: "revoke-youtube", WorkspaceID: "revoke-ws", Provider: "youtube", ProviderSubject: "channel", AccessTokenEnc: token, ValidationStatus: "valid", TokenVersion: 1}
			_, err = db.NewInsert().Model(grant).Exec(ctx)
			require.NoError(t, err)
			account := &models.SocialAccount{ID: "revoke-channel", WorkspaceID: "revoke-ws", Platform: "youtube", Slug: "channel", AccountID: "channel", AccountUsername: "Channel", OAuthGrantID: grant.ID, AccessTokenEnc: []byte{}, IsActive: true, ProfileFetchedAt: now}
			_, err = db.NewInsert().Model(account).Exec(ctx)
			require.NoError(t, err)
			_, err = db.NewInsert().Model(&models.AnalyticsAccountSnapshot{ID: "revoke-snapshot", WorkspaceID: "revoke-ws", SocialAccountID: account.ID, Platform: "youtube", MetricsJSON: `{"views":10}`, CapturedAt: now}).Exec(ctx)
			require.NoError(t, err)
			if failure == "queue" {
				failRowsWith(t, db, "jobs", "BEFORE INSERT", "", "temporary job receipt failure")
			} else {
				failRowsWith(t, db, "analytics_account_snapshots", "BEFORE DELETE", "", "temporary cleanup failure")
			}
			adapter := &authorizationRevokingAdapter{}
			handler := NewOAuthHandler(db, encryptor, platform.NewRegistry(map[string]platform.Adapter{"youtube": adapter}, nil), testAuthenticator{}, false, "https://app.openpost.test")
			e := echo.New()
			api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
			handler.RevokeAccountGrant(api)
			response := oauthSelectionRequest(t, e, http.MethodDelete, "/api/v1/accounts/revoke-channel/grant", nil, true)
			require.Equal(t, http.StatusNoContent, response.Code, response.Body.String())
			require.Equal(t, "provider-access", adapter.token)
			require.NoError(t, db.NewSelect().Model(grant).WherePK().Scan(ctx))
			require.Equal(t, "revoked", grant.ValidationStatus)
			require.Empty(t, grant.AccessTokenEnc)
			require.NoError(t, db.NewSelect().Model(account).WherePK().Scan(ctx))
			require.False(t, account.IsActive)
			count, err := db.NewSelect().Model((*models.Job)(nil)).Where("type = ? AND status = ?", jobregistry.TypeYouTubeProfileSweep, "pending").Count(ctx)
			require.NoError(t, err)
			if failure == "queue" {
				require.Zero(t, count)
				var remaining int64
				remaining, err = db.NewSelect().Model((*models.AnalyticsAccountSnapshot)(nil)).Where("id = ?", "revoke-snapshot").Count(ctx)
				require.NoError(t, err)
				require.Zero(t, remaining, "queue failure cannot prevent inline cleanup")
			} else {
				require.Positive(t, count, "cleanup must remain durable after a transient retention error")
			}
			_, err = db.ExecContext(ctx, "DROP FUNCTION IF EXISTS fail_jobs, fail_analytics_account_snapshots CASCADE")
			require.NoError(t, err)
			require.NoError(t, youtubeprofile.NewService(db, nil, nil).HandleJob(ctx, jobregistry.TypeYouTubeProfileSweep, "{}"))
			require.NoError(t, db.NewSelect().Model(account).WherePK().Scan(ctx))
			require.Empty(t, account.AccountUsername)
			count, err = db.NewSelect().Model((*models.AnalyticsAccountSnapshot)(nil)).Where("id = ?", "revoke-snapshot").Count(ctx)
			require.NoError(t, err)
			require.Zero(t, count, "the durable cleanup can finish after the original request returns")
		})
	}
}

// The confirmation dialog promises that removing a connection deletes its
// saved credentials. X direct messages keep a second set per account.
func TestRemovingXAccountsEndsTheirDirectMessageCredentials(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	ctx := t.Context()
	seedHandlerUsers(t, db, "user-1")
	for _, row := range []any{
		&models.Organization{ID: "organization-1", Name: "OAuth"},
		&models.Workspace{ID: "workspace-1", OrganizationID: "organization-1", Name: "OAuth"},
		&models.WorkspaceMember{WorkspaceID: "workspace-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin},
	} {
		_, err := db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}
	for _, id := range []string{"shared", "other"} {
		_, err := db.NewInsert().Model(&models.OAuthGrant{ID: id, WorkspaceID: "workspace-1", Provider: "x", ProviderProjectID: "x-app", ProviderSubject: id, AccessTokenEnc: []byte("token"), TokenVersion: 1, ValidationStatus: "valid", AuthorizationEvidence: "{}"}).Exec(ctx)
		require.NoError(t, err)
	}
	for id, grantID := range map[string]string{"one": "shared", "two": "shared", "three": "shared", "other": "other", "legacy": ""} {
		account := &models.SocialAccount{ID: id, WorkspaceID: "workspace-1", Platform: "x", AccountID: "remote-" + id, Slug: id, OAuthGrantID: grantID, AccessTokenEnc: []byte("token"), IsActive: true}
		_, err := db.NewInsert().Model(account).Exec(ctx)
		require.NoError(t, err)
		for _, statement := range []string{
			`INSERT INTO x_messaging_grants(social_account_id, workspace_id, remote_user_id, client_id, access_token_encrypted, refresh_token_encrypted, scopes, expires_at) VALUES (?0, 'workspace-1', ?0, 'client', 'access', 'refresh', 'dm.read', CURRENT_TIMESTAMP)`,
			`INSERT INTO x_messaging_auth_requests(state, user_id, workspace_id, social_account_id, client_id, verifier_encrypted, expires_at) VALUES (?0, 'user-1', 'workspace-1', ?0, 'client', 'verifier', CURRENT_TIMESTAMP + interval '10 minutes')`,
			`INSERT INTO x_messaging_subscriptions(id, social_account_id, workspace_id, remote_user_id, remote_subscription_id, event_type, event_limit, state, expires_at) VALUES (?0, ?0, 'workspace-1', ?0, ?0, 'dm.sent', 5, 'active', CURRENT_TIMESTAMP + interval '10 minutes')`,
			`INSERT INTO x_messaging_receipts(event_uuid, subscription_id, social_account_id, payload_encrypted) VALUES (?0, ?0, ?0, 'message')`,
		} {
			_, err = db.ExecContext(ctx, statement, id)
			require.NoError(t, err)
		}
	}
	handler := NewOAuthHandler(db, crypto.NewTokenEncryptor("test-key"), nil, testAuthenticator{}, false, "https://app.openpost.test")
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	handler.DisconnectAccount(api)
	handler.RevokeAccountGrant(api)
	remaining := func(want ...string) {
		t.Helper()
		for table, query := range map[string]string{
			"grants":        "SELECT social_account_id FROM x_messaging_grants",
			"auth requests": "SELECT social_account_id FROM x_messaging_auth_requests",
			"payloads":      "SELECT social_account_id FROM x_messaging_receipts WHERE octet_length(payload_encrypted) > 0 AND NOT processed",
			"accounts":      "SELECT id FROM social_accounts WHERE is_active",
		} {
			var ids []string
			require.NoError(t, db.NewRaw(query).Scan(ctx, &ids))
			require.ElementsMatch(t, want, ids, table)
		}
	}
	remove := func(path string, status int) {
		t.Helper()
		response := oauthSelectionRequest(t, e, http.MethodDelete, "/api/v1/accounts/"+path, nil, true)
		require.Equal(t, status, response.Code, response.Body.String())
	}

	remove("one", http.StatusNoContent)
	remaining("two", "three", "other", "legacy")

	// The credentials and the account's state change together or not at all.
	failRowsWith(t, db, "x_messaging_grants", "BEFORE DELETE", "", "temporary failure")
	remove("two/grant", http.StatusInternalServerError)
	remaining("two", "three", "other", "legacy")
	var shared models.OAuthGrant
	require.NoError(t, db.NewSelect().Model(&shared).Where("id = ?", "shared").Scan(ctx))
	require.True(t, shared.RevokedAt.IsZero())
	_, err := db.ExecContext(ctx, "DROP FUNCTION fail_x_messaging_grants CASCADE")
	require.NoError(t, err)

	remove("two/grant", http.StatusNoContent)
	remaining("other", "legacy")
	remove("legacy/grant", http.StatusNoContent)
	remaining("other")
}
