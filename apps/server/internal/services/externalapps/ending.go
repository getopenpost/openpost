package externalapps

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/credentialguard"
	"github.com/uptrace/bun"
)

// endInstallations is the only way an app's access to a person's workspaces
// ends. Nothing comes back to the same installation: connecting the app again
// makes a new one.
func endInstallations(ctx context.Context, tx bun.Tx, now time.Time, installationIDs ...string) error {
	if len(installationIDs) == 0 {
		return nil
	}
	for _, statement := range []string{
		"UPDATE external_app_installations SET revoked_at = ?0 WHERE id IN (?1) AND revoked_at IS NULL",
		"UPDATE api_tokens SET revoked_at = ?0 WHERE installation_id IN (?1) AND revoked_at IS NULL",
		"UPDATE external_refresh_tokens SET revoked_at = ?0 WHERE installation_id IN (?1) AND revoked_at IS NULL",
		"DELETE FROM external_oauth_codes WHERE installation_id IN (?1)",
	} {
		if _, err := tx.ExecContext(ctx, statement, now, bun.List(installationIDs)); err != nil {
			return err
		}
	}
	return endWebhookSubscriptions(ctx, tx, now, "", installationIDs...)
}

// workingTokens selects the refresh tokens an installation can still use. An app
// that never collected its access, or let it run out, has none and cannot act.
func workingTokens(db bun.IDB, now time.Time) *bun.SelectQuery {
	return db.NewSelect().TableExpr("external_refresh_tokens AS token").ColumnExpr("1").
		Where("token.installation_id = external_app_installation.id AND token.used_at IS NULL").
		Where("token.revoked_at IS NULL AND token.expires_at > ?", now)
}

// CountWorking returns how many of a person's connected apps can still act.
func CountWorking(ctx context.Context, db bun.IDB, userID string, now time.Time) (int, error) {
	count, err := db.NewSelect().Model((*models.ExternalAppInstallation)(nil)).
		Where("sponsor_user_id = ? AND revoked_at IS NULL", userID).
		Where("EXISTS (?)", workingTokens(db, now)).Count(ctx)
	return int(count), err
}

// EndUserInstallations ends the apps a person connected and returns how many
// still worked. With uncollected it ends only those that have not picked up
// their access yet. The caller holds the person with credentialguard.LockUserMutation.
func EndUserInstallations(ctx context.Context, tx bun.Tx, userID string, now time.Time, uncollected bool) (int, error) {
	query := tx.NewSelect().Model((*models.ExternalAppInstallation)(nil)).Column("id").
		ColumnExpr("EXISTS (?) AS works", workingTokens(tx, now)).
		Where("sponsor_user_id = ? AND revoked_at IS NULL", userID)
	if uncollected {
		query = query.Where("EXISTS (?)", tx.NewSelect().Model((*models.ExternalOAuthCode)(nil)).ColumnExpr("1").
			Where("installation_id = external_app_installation.id AND consumed_at IS NULL"))
	}
	var ids []string
	var works []bool
	if err := query.Scan(ctx, &ids, &works); err != nil {
		return 0, err
	}
	working := len(slices.DeleteFunc(works, func(works bool) bool { return !works }))
	return working, endInstallations(ctx, tx, now, ids...)
}

// holdSponsor holds the person an installation acts for, before any of the
// installation's own rows are locked.
func holdSponsor(ctx context.Context, tx bun.Tx, installationID string) error {
	var userID string
	err := tx.NewSelect().Model((*models.ExternalAppInstallation)(nil)).Column("sponsor_user_id").
		Where("id = ?", installationID).Scan(ctx, &userID)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrInvalidGrant
	}
	if err != nil {
		return err
	}
	_, err = credentialguard.HoldUser(ctx, tx, userID)
	if errors.Is(err, credentialguard.ErrAccessEnded) {
		return ErrInvalidGrant
	}
	return err
}
