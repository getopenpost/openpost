// Package credentialguard serializes changes to how a person gets into their
// account on the owning user row. Ending access takes the row FOR UPDATE with
// LockUserMutation. Storing new access holds it FOR KEY SHARE and then checks
// that the login it rests on is still there, so one of the two always sees the
// other. Lock the user before any code, approval or challenge row.
package credentialguard

import (
	"context"
	"database/sql"
	"errors"
	"strings"

	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

const firstUserBootstrapLockID = int64(0x4f50454e504f5354)

// ErrAccessEnded means the login, sign-in or approval a request rests on ended
// before the request could store new access.
var ErrAccessEnded = errors.New("the access this request rests on has ended")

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

// HoldUser keeps anyone from ending the person's access until tx finishes.
// Several requests can hold the same person at once.
func HoldUser(ctx context.Context, tx bun.Tx, userID string) (*models.User, error) {
	var user models.User
	err := tx.NewSelect().Model(&user).
		Column("id", "email", "password_hash").
		Where("id = ?", strings.TrimSpace(userID)).
		For("KEY SHARE").
		Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrAccessEnded
	}
	return &user, err
}

// HoldLogin holds the person and requires the session that made the request to
// still be active. Only the trusted proxy signs people in without a session,
// and it vouches for each request anew.
func HoldLogin(ctx context.Context, tx bun.Tx, userID, sessionID string) error {
	if _, err := HoldUser(ctx, tx, userID); err != nil {
		return err
	}
	if sessionID == "" {
		return nil
	}
	active, err := SessionActive(ctx, tx, userID, sessionID)
	if err == nil && !active {
		return ErrAccessEnded
	}
	return err
}

// HoldPassword holds the person and requires the password to be the one their
// sign-in began with. An account without a password has an empty hash.
func HoldPassword(ctx context.Context, tx bun.Tx, userID, passwordHash string) error {
	user, err := HoldUser(ctx, tx, userID)
	if err == nil && user.PasswordHash != passwordHash {
		return ErrAccessEnded
	}
	return err
}

// SessionActive reports whether the session is the person's and still open.
func SessionActive(ctx context.Context, db bun.IDB, userID, sessionID string) (bool, error) {
	return db.NewSelect().Model((*models.UserSession)(nil)).
		Where("id = ? AND user_id = ?", sessionID, userID).
		Where("revoked_at IS NULL AND expires_at > clock_timestamp()").
		Exists(ctx)
}
