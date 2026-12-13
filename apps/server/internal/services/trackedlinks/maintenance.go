package trackedlinks

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"time"

	"github.com/openpost/backend/internal/models"
)

// Sweep checks one due claim per pass. DNS and HTTPS never run in a redirect
// or a database transaction. A transient lookup failure gets a day of retries.
func (s *Service) Sweep(ctx context.Context) error {
	if err := Rollup(ctx, s.db); err != nil || s.cfg.CNAME == "" {
		return err
	}
	now := s.now().UTC()
	var claim models.TrackedLinkDomain
	err := s.db.NewSelect().Model(&claim).Where("status='active' AND (checked_at IS NULL OR checked_at < ?) AND verified_at < ?", now.Add(-time.Hour), now.Add(-12*time.Hour)).OrderExpr("checked_at NULLS FIRST").Limit(1).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	checkCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	checkErr := s.checkClaim(checkCtx, claim)
	if ctx.Err() != nil {
		return ctx.Err()
	}
	q := s.db.NewUpdate().Model(&claim).Set("checked_at=?", now).WherePK().Where("challenge=? AND status='active' AND verified_at=?", claim.Challenge, claim.VerifiedAt)
	if checkErr == nil {
		q = q.Set("verified_at=?", now)
	} else {
		slog.Warn("Link domain verification failed", "domain_id", claim.ID)
		if claim.VerifiedAt != nil && now.Sub(*claim.VerifiedAt) >= 36*time.Hour {
			q = q.Set("status='pending'")
		}
	}
	_, err = q.Exec(ctx)
	return err
}
