package tokenmanager

import (
	"context"
	"log"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
)

// credentialUpgradeBackoff spaces retries after a transient upgrade failure,
// while the old credential keeps working.
const credentialUpgradeBackoff = 15 * time.Minute

// credentialUpgrader exchanges a stored credential for a newer protocol
// without user consent, such as X OAuth 1.0a to OAuth 2.0.
type credentialUpgrader interface {
	NeedsCredentialUpgrade(accessToken string) bool
	UpgradeCredential(ctx context.Context, accessToken string) (*platform.TokenResult, error)
}

// upgradeGrantCredential upgrades a grant under the same per-grant refresh
// lease as token refresh, so two workers never exchange one credential. It
// reports handled=false when the provider has nothing to upgrade.
// Every failure keeps the current credential and retries after a backoff. A
// rejected exchange often means the OAuth 2.0 client belongs to another X app,
// and the OAuth 1.0a credential still works, so the account is never broken by
// a failed upgrade. A dead OAuth 1.0a credential is caught by the normal
// unauthorized path when it is used.
func (tm *TokenManager) upgradeGrantCredential(ctx context.Context, account *models.SocialAccount, grant *models.OAuthGrant) (string, bool, error) {
	provider, err := tm.providerForAccount(ctx, account)
	if err != nil {
		return "", false, nil
	}
	upgrader, ok := provider.(credentialUpgrader)
	if !ok {
		return "", false, nil
	}
	current, err := tm.crypto.Decrypt(grant.AccessTokenEnc)
	if err != nil || !upgrader.NeedsCredentialUpgrade(current) {
		return "", false, nil
	}
	if grant.LastRefreshError == transientRefreshError && time.Since(grant.LastRefreshFinishedAt) < credentialUpgradeBackoff {
		return current, true, nil
	}

	leased, owner, acquired, err := tm.acquireRefreshLease(ctx, grant.ID, grant.TokenVersion)
	if err != nil {
		return "", true, err
	}
	if !acquired {
		token, retry, err := tm.waitForGrantRefresh(ctx, grant.ID, grant.TokenVersion)
		if retry && err == nil {
			// The other attempt ended without a new credential.
			return current, true, nil
		}
		return token, true, err
	}

	tokenResp, err := upgrader.UpgradeCredential(ctx, current)
	if err != nil {
		log.Printf("[TokenManager] Credential upgrade deferred for grant %s (%s): %v", leased.ID, account.Platform, err)
		tm.releaseTransientRefreshLease(ctx, leased.ID, leased.WorkspaceID, owner)
		return current, true, nil
	}
	token, err := tm.persistRefreshedGrant(ctx, account, leased, owner, tokenResp)
	return token, true, err
}
