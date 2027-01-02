// Package accountaccess ends the ways into a person's account. It is the one
// place that knows all of them, and the only writer of a password after the
// account exists, so a new password and the end of old access cannot come apart.
//
// Work a person already handed over, such as scheduled posts, goes on. It
// belongs to the workspace and is checked by role and plan when it runs.
package accountaccess

import (
	"context"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/credentialguard"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/uptrace/bun"
)

// Keep names what stays. The zero value ends everything, which is what a
// person who may have lost their account needs.
type Keep struct {
	// SessionID is the browser the person is making the change in.
	SessionID string
	// Apps keeps connected apps and API tokens that are already in use.
	Apps bool
}

// Ended counts what still worked until it was ended.
type Ended struct {
	Sessions int `json:"sessions" doc:"Browsers and phones that were signed out"`
	Tokens   int `json:"tokens" doc:"API tokens that were ended"`
	Apps     int `json:"apps" doc:"Connected apps that were ended"`
}

// unfinished is access someone asked for and nobody has picked up yet. It ends
// even when apps stay, because it rests on a sign-in that is ending.
var unfinished = []string{
	"DELETE FROM auth_challenges WHERE user_id = ?0 AND type IN ('login_mfa', 'passkey_login')",
	"DELETE FROM email_verification_challenges WHERE user_id = ?0",
	"UPDATE email_change_challenges SET canceled_at = ?1 WHERE user_id = ?0 AND consumed_at IS NULL AND canceled_at IS NULL",
	"UPDATE password_reset_tokens SET used_at = ?1 WHERE user_id = ?0 AND used_at IS NULL",
	"DELETE FROM oidc_auth_requests WHERE user_id = ?0",
	"DELETE FROM cli_auth_sessions WHERE user_id = ?0 AND status = 'approved'",
	"DELETE FROM mcp_oauth_codes WHERE user_id = ?0",
	"UPDATE user_impersonation_grants SET expires_at = ?1 WHERE admin_user_id = ?0 AND used_at IS NULL AND expires_at > ?1",
}

// begun is what the person had started in a browser, such as connecting a
// network. It ends only when no browser stays signed in. A row in use is
// skipped: that connection is being saved and belongs to the workspace.
var begun = []string{
	"DELETE FROM auth_challenges WHERE id IN (SELECT id FROM auth_challenges WHERE user_id = ?0 FOR UPDATE SKIP LOCKED)",
	"DELETE FROM oauth_account_selections WHERE id IN (SELECT id FROM oauth_account_selections WHERE user_id = ?0 FOR UPDATE SKIP LOCKED)",
	"DELETE FROM x_oauth_request_tokens WHERE request_token IN (SELECT request_token FROM x_oauth_request_tokens WHERE user_id = ?0 FOR UPDATE SKIP LOCKED)",
	"DELETE FROM x_messaging_auth_requests WHERE state IN (SELECT state FROM x_messaging_auth_requests WHERE user_id = ?0 FOR UPDATE SKIP LOCKED)",
	"DELETE FROM bot_connection_nonces WHERE id IN (SELECT id FROM bot_connection_nonces WHERE created_by_user_id = ?0 AND consumed_at IS NULL FOR UPDATE SKIP LOCKED)",
}

// End closes every way into the account except what keep names.
func End(ctx context.Context, tx bun.Tx, userID string, now time.Time, keep Keep) (Ended, error) {
	var ended Ended
	if _, err := credentialguard.LockUserMutation(ctx, tx, userID); err != nil {
		return ended, err
	}
	var err error
	if ended.Sessions, err = revoke(ctx, tx, "user_sessions", userID, now, keep.SessionID); err != nil {
		return ended, err
	}
	statements := unfinished
	if keep.SessionID == "" {
		statements = append(statements[:len(statements):len(statements)], begun...)
	}
	for _, statement := range statements {
		if _, err := tx.ExecContext(ctx, statement, userID, now); err != nil {
			return ended, err
		}
	}
	if ended.Apps, err = externalapps.EndUserInstallations(ctx, tx, userID, now, keep.Apps); err != nil || keep.Apps {
		return ended, err
	}
	ended.Tokens, err = revoke(ctx, tx, "api_tokens", userID, now, "")
	return ended, err
}

// revoke ends the person's rows except one and counts those that still worked.
func revoke(ctx context.Context, tx bun.Tx, table, userID string, now time.Time, exceptID string) (int, error) {
	var working int
	err := tx.NewRaw(`WITH ended AS (UPDATE ? SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND id <> ? RETURNING expires_at)
SELECT count(*) FROM ended WHERE expires_at IS NULL OR expires_at > ?`,
		bun.Ident(table), now, userID, exceptID, now).Scan(ctx, &working)
	return working, err
}

// SetPassword stores a new password and ends what keep does not name.
func SetPassword(ctx context.Context, tx bun.Tx, userID, newHash string, keep Keep, now time.Time) (Ended, error) {
	ended, err := End(ctx, tx, userID, now, keep)
	if err != nil {
		return ended, err
	}
	_, err = tx.NewUpdate().Model((*models.User)(nil)).Set("password_hash = ?", newHash).Where("id = ?", userID).Exec(ctx)
	return ended, err
}

// InUse counts the API tokens and connected apps that can act for the person.
func InUse(ctx context.Context, db bun.IDB, userID string) (tokens, apps int, err error) {
	now := time.Now().UTC()
	tokenCount, err := db.NewSelect().Model((*models.APIToken)(nil)).
		Where("user_id = ? AND installation_id = '' AND revoked_at IS NULL", userID).
		Where("expires_at IS NULL OR expires_at > ?", now).Count(ctx)
	if err != nil {
		return 0, 0, err
	}
	apps, err = externalapps.CountWorking(ctx, db, userID, now)
	return int(tokenCount), apps, err
}
