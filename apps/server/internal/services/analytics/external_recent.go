package analytics

import (
	"context"
	"errors"
	"time"

	"github.com/openpost/backend/internal/platform"
	"github.com/uptrace/bun"
)

type activeStoryReader interface {
	CanReadActiveStories(string) bool
	ListActiveStories(context.Context, string, platform.NativePostRequest) (platform.NativePostPage, error)
}

const recentInterval = 3 * time.Hour

// Peek at the first page independently of the exhaustive scan. That scan
// still walks every continuation, including posts beyond this first page.
func (r *externalRun) recent(ctx context.Context, s *Service) error {
	if !r.Automatic || r.source.account.Platform == "x" {
		return nil
	}
	if !r.RecentScanAt.IsZero() && !r.RecentScanAt.After(r.now) && (r.PageCursor != "" || r.NextScanAt.After(r.now)) {
		if err := r.readRecent(ctx, s, nil); err != nil {
			return err
		}
	}
	reader, ok := r.source.direct.(activeStoryReader)
	if ok && reader.CanReadActiveStories(r.source.account.GrantedScopes) && !r.StoryScanAt.After(r.now) {
		return r.readRecent(ctx, s, reader)
	}
	if !r.StoryScanAt.IsZero() && !r.StoryScanAt.After(r.now) {
		_, err := s.db.ExecContext(ctx, "UPDATE analytics_external_settings SET story_scan_at=NULL,story_cursor='' WHERE social_account_id=? AND generation=?", r.SocialAccountID, r.Generation)
		return err
	}
	return nil
}

func (r *externalRun) readRecent(ctx context.Context, s *Service, stories activeStoryReader) error {
	a := r.source.account
	req := platform.NativePostRequest{AccountID: a.AccountID, AccountHandle: a.AccountUsername, InstanceURL: a.InstanceURL, PageSize: platform.NativePostMaxPageSize, IncludeReposts: true, PublishedAfter: r.SinceAt}
	cost := 1
	if floor := r.now.Add(-24 * time.Hour); floor.After(req.PublishedAfter) {
		req.PublishedAfter = floor
	}
	if stories != nil {
		req.Cursor = r.StoryCursor
	} else if est, ok := r.source.adapter.(platform.NativePostReadEstimator); ok {
		cost = max(1, est.NativePostReadCost(req))
	}
	if ok, err := r.reserve(ctx, s.db, externalCost{recent: cost}); err != nil || !ok {
		return err
	}
	var err error
	var page platform.NativePostPage
	if stories != nil {
		page, err = stories.ListActiveStories(ctx, r.token, req)
		// A Story-specific grant failure must not stop ordinary feed history.
		var failure *platform.NativePostError
		if errors.As(err, &failure) && failure.Status != platform.NativePostRateLimited {
			_, err = s.db.ExecContext(ctx, "UPDATE analytics_external_settings SET story_cursor='',story_scan_at=? WHERE social_account_id=? AND generation=?", r.now.Add(recentInterval), a.ID, r.Generation)
			return err
		}
	} else {
		page, err = r.listPage(ctx, req)
	}
	if err := r.checkPage(ctx, s.db, page, req.Cursor, err); err != nil {
		return err
	}
	if !s.isAnalyticsEnabled(ctx, a.ID) || !s.isProviderOperationEnabled(ctx, a) {
		return errExternalChanged
	}
	return r.savePage(ctx, s, nil, page, func(ctx context.Context, tx bun.Tx, cursor string) error {
		next := r.now.Add(recentInterval)
		if stories != nil {
			if cursor != "" {
				next = r.now.Add(sweepInterval)
			}
			_, err := tx.ExecContext(ctx, "UPDATE analytics_external_settings SET story_scan_at=?,story_cursor=? WHERE social_account_id=? AND generation=? AND story_cursor=?", next, cursor, a.ID, r.Generation, r.StoryCursor)
			return err
		}
		_, err := tx.ExecContext(ctx, "UPDATE analytics_external_settings SET recent_scan_at=? WHERE social_account_id=? AND generation=?", next, a.ID, r.Generation)
		return err
	})
}
