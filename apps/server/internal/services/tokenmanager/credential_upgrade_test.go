package tokenmanager

import (
	"context"
	"fmt"
	"net/http"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// upgradingAdapter stands in for the X adapter's OAuth1 to OAuth2 exchange.
type upgradingAdapter struct {
	blockingRefreshAdapter
	upgradeErr error
	upgrades   atomic.Int32
}

func (a *upgradingAdapter) NeedsCredentialUpgrade(accessToken string) bool {
	return accessToken == "oauth1-token|oauth1-secret"
}

func (a *upgradingAdapter) UpgradeCredential(_ context.Context, accessToken string) (*platform.TokenResult, error) {
	a.upgrades.Add(1)
	if accessToken != "oauth1-token|oauth1-secret" {
		return nil, fmt.Errorf("unexpected credential")
	}
	if a.upgradeErr != nil {
		return nil, a.upgradeErr
	}
	return &platform.TokenResult{
		AccessToken: "oauth2-access", RefreshToken: "oauth2-refresh", ExpiresIn: 7200, TokenType: "bearer",
		Extra: map[string]string{"scope": "tweet.read tweet.write users.read media.write like.write offline.access"},
	}, nil
}

func seedOAuth1XGrant(t *testing.T, db *bun.DB, encryptor *crypto.TokenEncryptor) {
	t.Helper()
	access, err := encryptor.Encrypt("oauth1-token|oauth1-secret")
	require.NoError(t, err)
	now := time.Now().UTC()
	_, err = db.NewInsert().Model(&models.OAuthGrant{
		ID: "grant-x", WorkspaceID: "workspace-1", Provider: "x", ProviderProjectID: "consumer-key", ProviderSubject: "42",
		AccessTokenEnc: access, RefreshTokenEnc: []byte{}, TokenType: "OAuth1", TokenVersion: 1, ExecutionMode: "oauth1",
		AuthorizationEvidence: `{"source":"test"}`, ConsentedByID: "user-1", ConsentedAt: now, ValidatedAt: now,
		ValidationStatus: "valid", CreatedAt: now, UpdatedAt: now,
	}).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.SocialAccount{
		ID: "account-x", WorkspaceID: "workspace-1", Platform: "x", AccountID: "42", OAuthGrantID: "grant-x",
		AccessTokenEnc: []byte{}, IsActive: true,
	}).Exec(t.Context())
	require.NoError(t, err)
}

func newUpgradeTest(t *testing.T, upgradeErr error) (*TokenManager, *upgradingAdapter, *bun.DB, *crypto.TokenEncryptor) {
	t.Helper()
	db := newGrantTestDB(t)
	encryptor := crypto.NewTokenEncryptor("x-upgrade-secret")
	seedOAuth1XGrant(t, db, encryptor)
	adapter := &upgradingAdapter{upgradeErr: upgradeErr}
	manager := NewTokenManager(db, encryptor)
	platformtest.Add(&manager.Adapters, "x", adapter)
	return manager, adapter, db, encryptor
}

func loadXGrant(t *testing.T, db *bun.DB) models.OAuthGrant {
	t.Helper()
	var grant models.OAuthGrant
	require.NoError(t, db.NewSelect().Model(&grant).Where("id = ?", "grant-x").Scan(t.Context()))
	return grant
}

func TestOAuth1GrantUpgradesToOAuth2OnNextUse(t *testing.T) {
	manager, adapter, db, encryptor := newUpgradeTest(t, nil)

	token, err := manager.GetValidAccessToken(t.Context(), "account-x")
	require.NoError(t, err)
	require.Equal(t, "oauth2-access", token)

	grant := loadXGrant(t, db)
	require.Equal(t, "bearer", grant.TokenType)
	require.EqualValues(t, 2, grant.TokenVersion)
	require.Empty(t, grant.RefreshLeaseOwner)
	refresh, err := encryptor.Decrypt(grant.RefreshTokenEnc)
	require.NoError(t, err)
	require.Equal(t, "oauth2-refresh", refresh)
	require.WithinDuration(t, time.Now().Add(2*time.Hour), grant.AccessTokenExpiresAt, time.Minute)

	token, err = manager.GetValidAccessToken(t.Context(), "account-x")
	require.NoError(t, err)
	require.Equal(t, "oauth2-access", token)
	require.EqualValues(t, 1, adapter.upgrades.Load(), "an upgraded grant is not exchanged again")
}

// A rejected exchange, for example OAuth 2.0 credentials from another X app,
// must not break an account whose OAuth 1.0a credential still works.
func TestOAuth1GrantUpgradeInvalidGrantKeepsWorkingCredential(t *testing.T) {
	manager, _, db, _ := newUpgradeTest(t, fmt.Errorf("%w: invalid_grant", platform.ErrXReconnectRequired))

	token, err := manager.GetValidAccessToken(t.Context(), "account-x")
	require.NoError(t, err)
	require.Equal(t, "oauth1-token|oauth1-secret", token)

	grant := loadXGrant(t, db)
	require.Equal(t, "OAuth1", grant.TokenType)
	require.NotEqual(t, "refresh_failed", grant.ValidationStatus)
	require.Equal(t, transientRefreshError, grant.LastRefreshError)
	var account models.SocialAccount
	require.NoError(t, db.NewSelect().Model(&account).Where("id = ?", "account-x").Scan(t.Context()))
	require.Empty(t, account.ErrorMessage)
}

func TestOAuth1GrantUpgradeRateLimitKeepsOAuth1AndBacksOff(t *testing.T) {
	manager, adapter, db, encryptor := newUpgradeTest(t, &platform.HTTPError{StatusCode: http.StatusTooManyRequests})

	token, err := manager.GetValidAccessToken(t.Context(), "account-x")
	require.NoError(t, err)
	require.Equal(t, "oauth1-token|oauth1-secret", token)

	grant := loadXGrant(t, db)
	require.Equal(t, "OAuth1", grant.TokenType)
	require.Equal(t, transientRefreshError, grant.LastRefreshError)
	require.Empty(t, grant.RefreshLeaseOwner)
	access, err := encryptor.Decrypt(grant.AccessTokenEnc)
	require.NoError(t, err)
	require.Equal(t, "oauth1-token|oauth1-secret", access)

	token, err = manager.GetValidAccessToken(t.Context(), "account-x")
	require.NoError(t, err)
	require.Equal(t, "oauth1-token|oauth1-secret", token)
	require.EqualValues(t, 1, adapter.upgrades.Load(), "a transient failure backs off before the next exchange")
}
