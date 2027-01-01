// Package credentialguard serializes account credential and primary identity
// mutations on the owning user row.
package credentialguard

import (
	"context"
	"strings"

	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

const firstUserBootstrapLockID = int64(0x4f50454e504f5354)

// LockFirstUserBootstrap serializes the one-time administrator decision across
// processes with a transaction advisory lock.
func LockFirstUserBootstrap(ctx context.Context, tx bun.Tx) error {
	_, err := tx.ExecContext(ctx, "SELECT pg_advisory_xact_lock(?)", firstUserBootstrapLockID)
	return err
}

// LockUserMutation obtains a row-level write lock and returns the credential
// fields needed to evaluate fallback sign-in methods. Every mutation that can
// remove or replace a primary sign-in identity must call this inside its
// transaction before inspecting account credentials. The lock is FOR UPDATE
// because email is a key column that callers may change.
func LockUserMutation(ctx context.Context, tx bun.Tx, userID string) (*models.User, error) {
	var user models.User
	if err := tx.NewSelect().Model(&user).
		Column("id", "email", "email_verified_at", "password_hash").
		Where("id = ?", strings.TrimSpace(userID)).
		For("UPDATE").
		Scan(ctx); err != nil {
		return nil, err
	}
	return &user, nil
}
