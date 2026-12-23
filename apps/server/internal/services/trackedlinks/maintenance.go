package trackedlinks

import (
	"context"
	"errors"
	"log/slog"
	"sync"
	"time"

	"github.com/openpost/backend/internal/models"
)

// Sweep counts clicks, then checks a bounded batch of due domain claims and
// site icons. DNS and HTTPS never run in a redirect
// or a database transaction. A transient lookup failure gets a day of retries.
func (s *Service) Sweep(ctx context.Context) error {
	if err := Rollup(ctx, s.db); err != nil {
		return err
	}
	return errors.Join(s.recheckDomains(ctx), s.refreshSiteIcons(ctx))
}

func (s *Service) recheckDomains(ctx context.Context) error {
	if s.cfg.CNAME == "" {
		return nil
	}
	now := s.now().UTC()
	// Bound simultaneous DNS and HTTPS work independently of the workspace quota.
	const batchSize = 10
	var claims []models.TrackedLinkDomain
	err := s.db.NewSelect().Model(&claims).
		Where("status='active' AND (checked_at IS NULL OR checked_at < ?) AND verified_at < ?", now.Add(-time.Hour), now.Add(-12*time.Hour)).
		OrderExpr("checked_at NULLS FIRST, id").Limit(batchSize).Scan(ctx)
	if err != nil {
		return err
	}
	var group sync.WaitGroup
	failures := make([]error, len(claims))
	for i := range claims {
		group.Go(func() {
			failures[i] = s.recheckDomain(ctx, claims[i], now)
		})
	}
	group.Wait()
	return errors.Join(failures...)
}

func (s *Service) recheckDomain(ctx context.Context, claim models.TrackedLinkDomain, now time.Time) error {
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
	_, err := q.Exec(ctx)
	return err
}
