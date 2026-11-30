package workspaceteam

import (
	"context"
	"strings"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

// InvitationAdmitsRegistration reports whether a pending, unexpired workspace
// invitation for email lets that person sign up while public registration is
// closed. With a token, the invitation must be the one the token names; an
// empty token accepts any pending invitation for the address, for steps where
// the person has already proven they own it.
func InvitationAdmitsRegistration(ctx context.Context, db bun.IDB, email, token string, now time.Time) (bool, error) {
	email = strings.TrimSpace(email)
	if email == "" {
		return false, nil
	}
	query := db.NewSelect().Model((*models.WorkspaceInvitation)(nil)).
		Where("email = ?", email).
		Where("accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?", now)
	if token = strings.TrimSpace(token); token != "" {
		query = query.Where("token_hash = ?", HashInvitationToken(token))
	}
	return query.Exists(ctx)
}
