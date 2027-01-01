package analytics

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/ownpostidentity"
	"github.com/uptrace/bun"
)

type externalRun struct {
	RecentScanAt, StoryScanAt                            time.Time
	StoryCursor                                          string
	SocialAccountID, WorkspaceID, Generation, PageCursor string
	Automatic, FullScan                                  bool
	SinceAt, CycleAt, NextScanAt                         time.Time
	source                                               externalSource
	token                                                string
	now                                                  time.Time
}

func (s *Service) syncExternal(ctx context.Context, id string) error {
	var r externalRun
	r.now = s.now().UTC()
	err := s.db.NewRaw(`SELECT social_account_id,workspace_id,generation,page_cursor,recent_scan_at,story_scan_at,story_cursor,automatic,full_scan,since_at,cycle_at,next_scan_at
 FROM analytics_external_settings WHERE enabled AND social_account_id=? AND (retry_at IS NULL OR retry_at<=?)`, id, r.now).Scan(ctx, &r)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	src, reason, err := s.externalSource(ctx, collector(r.WorkspaceID), r.WorkspaceID, id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if reason != "" {
		return r.pause(ctx, s.db, reason, time.Hour)
	}
	if telegramChannel(src.account) {
		return nil
	}
	r.source = src
	r.token, err = s.analyticsAccessToken(ctx, src.adapter, id)
	if err != nil {
		return r.pause(ctx, s.db, "permission_required", time.Hour)
	}
	if err = r.recent(ctx, s); err != nil {
		if errors.Is(err, errExternalChanged) {
			return nil
		}
		return err
	}
	if !r.NextScanAt.After(r.now) {
		if err = r.discover(ctx, s); err != nil {
			if errors.Is(err, errExternalChanged) {
				return nil
			}
			return err
		}
	}
	err = r.measure(ctx, s)
	if errors.Is(err, errExternalChanged) {
		return nil
	}
	return err
}

func (r *externalRun) pause(ctx context.Context, db bun.IDB, status string, delay time.Duration) error {
	_, err := db.ExecContext(ctx, "UPDATE analytics_external_settings SET status=?,retry_at=? WHERE social_account_id=? AND generation=? AND enabled", status, r.now.Add(delay), r.SocialAccountID, r.Generation)
	return err
}

func (r *externalRun) reset() time.Time { return r.now.Truncate(24 * time.Hour).Add(24 * time.Hour) }

type externalCost struct{ history, recent, measurements int }

// Reserve before provider I/O. Each allowance resets at midnight UTC and
// survives opt-out, window changes and restarts. A full history allowance
// must never prevent measurement or the next check for new posts.
func (r *externalRun) reserve(ctx context.Context, db bun.IDB, cost externalCost) (bool, error) {
	pageLimit := 32
	if r.source.account.Platform == "x" {
		pageLimit = 4
	}
	day := r.now.Format(time.DateOnly)
	result, err := db.ExecContext(ctx, `UPDATE analytics_external_settings SET budget_day=?0::date,
 pages_used=CASE WHEN budget_day=?0::date THEN pages_used ELSE 0 END+?1,
 recent_reads=CASE WHEN budget_day=?0::date THEN recent_reads ELSE 0 END+?2,
 reads_used=CASE WHEN budget_day=?0::date THEN reads_used ELSE 0 END+?3
 WHERE social_account_id=?4 AND generation=?5 AND enabled AND (retry_at IS NULL OR retry_at<=?6)
 AND (?1=0 OR (CASE WHEN budget_day=?0::date THEN pages_used ELSE 0 END)+?1<=?7)
 AND (?2=0 OR (CASE WHEN budget_day=?0::date THEN recent_reads ELSE 0 END)+?2<=24)
 AND (?3=0 OR (CASE WHEN budget_day=?0::date THEN reads_used ELSE 0 END)+?3<=100)`,
		day, cost.history, cost.recent, cost.measurements, r.SocialAccountID, r.Generation, r.now, pageLimit)
	if err != nil {
		return false, err
	}
	n, err := result.RowsAffected()
	if err != nil || n != 0 {
		return n != 0, err
	}
	// A full listing budget only defers discovery. If measurements run out
	// first, wake up in time for the next page even before the UTC reset.
	reset := r.reset()
	switch {
	case cost.recent > 0:
		_, err = db.ExecContext(ctx, `UPDATE analytics_external_settings SET recent_scan_at=?,story_scan_at=CASE WHEN story_scan_at IS NOT NULL THEN ? END
    WHERE social_account_id=? AND generation=? AND enabled AND automatic AND (retry_at IS NULL OR retry_at<=?)`, reset, reset, r.SocialAccountID, r.Generation, r.now)
	case cost.history > 0:
		_, err = db.ExecContext(ctx, `UPDATE analytics_external_settings SET status='cost_limited',next_scan_at=?,retry_at=NULL
 WHERE social_account_id=? AND generation=? AND enabled AND (retry_at IS NULL OR retry_at<=?) AND next_scan_at=?`,
			reset, r.SocialAccountID, r.Generation, r.now, r.NextScanAt)
	default:
		_, err = db.ExecContext(ctx, `UPDATE analytics_external_settings SET status='cost_limited',retry_at=LEAST(next_scan_at,recent_scan_at,story_scan_at,?)
 WHERE social_account_id=? AND generation=? AND enabled AND (retry_at IS NULL OR retry_at<=?)`,
			reset, r.SocialAccountID, r.Generation, r.now)
	}
	return false, err
}

func (r *externalRun) lock(ctx context.Context, tx bun.Tx) error {
	var id string
	err := tx.NewRaw("SELECT social_account_id FROM analytics_external_settings WHERE social_account_id=? AND generation=? AND enabled FOR UPDATE", r.SocialAccountID, r.Generation).Scan(ctx, &id)
	if errors.Is(err, sql.ErrNoRows) {
		return errExternalChanged
	}
	return err
}

func (r *externalRun) discover(ctx context.Context, s *Service) error {
	var links []string
	if err := s.db.NewRaw("SELECT url FROM analytics_external_links WHERE social_account_id=? AND status='pending'", r.SocialAccountID).Scan(ctx, &links); err != nil {
		return err
	}
	// Refresh the metadata of previously selected YouTube videos before it
	// expires, without adding anything outside the requested window.
	if !r.Automatic && len(links) == 0 && r.source.account.Platform != "youtube" {
		return r.savePage(ctx, s, nil, platform.NativePostPage{}, r.checkpoint)
	}
	a := r.source.account
	req, cost := r.historyRequest(len(links) > 0)
	if ok, err := r.reserve(ctx, s.db, externalCost{history: cost}); err != nil || !ok {
		return err
	}
	page, err := r.listPage(ctx, req)
	if err := r.checkPage(ctx, s.db, page, req.Cursor, err); err != nil {
		return err
	}
	if !s.isAnalyticsEnabled(ctx, a.ID) || !s.isProviderOperationEnabled(ctx, a) {
		return errExternalChanged
	}
	return r.savePage(ctx, s, links, page, r.checkpoint)
}

func (r *externalRun) historyRequest(hasLinks bool) (platform.NativePostRequest, int) {
	a := r.source.account
	req := platform.NativePostRequest{
		AccountID: a.AccountID, AccountHandle: a.AccountUsername, InstanceURL: a.InstanceURL,
		Cursor: r.PageCursor, PageSize: platform.NativePostMaxPageSize, IncludeReposts: true,
	}
	// Cursor-based APIs bind the cursor to the original filters. A match
	// on an early page cannot change the filter for the remaining pages.
	r.FullScan = r.FullScan || (r.PageCursor == "" && hasLinks) || a.Platform == "youtube" || r.SinceAt.Unix() == 0
	if !r.FullScan {
		req.PublishedAfter = r.SinceAt
	}
	cost := 1
	if est, ok := r.source.adapter.(platform.NativePostReadEstimator); ok {
		cost = max(1, est.NativePostReadCost(req))
	}
	return req, cost
}

func (r *externalRun) listPage(ctx context.Context, req platform.NativePostRequest) (platform.NativePostPage, error) {
	if x, ok := r.source.adapter.(*externalXAdapter); ok {
		return x.listPage(ctx, r.token, req)
	}
	if r.source.managed != nil {
		return r.source.managed.ListExternalAnalyticsPosts(ctx, req)
	}
	return r.source.direct.ListNativePosts(ctx, r.token, req)
}

func (r *externalRun) savePage(ctx context.Context, s *Service, links []string, page platform.NativePostPage, checkpoint func(context.Context, bun.Tx, string) error) error {
	a := r.source.account
	times := make([]time.Time, 0, len(page.Items))
	for _, item := range page.Items {
		times = append(times, item.PublishedAt)
	}
	overlap, err := ownpostidentity.HasAnyUnresolvedOverlap(ctx, s.db, a, times, r.now)
	if err != nil {
		return err
	}
	if overlap {
		if err = r.pause(ctx, s.db, "pending", 15*time.Minute); err != nil {
			return err
		}
		return errExternalChanged
	}
	return s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if err := r.lock(ctx, tx); err != nil {
			return err
		}
		own, err := ownpostidentity.LoadPublishedIDs(ctx, tx, a)
		if err != nil {
			return err
		}
		if err := r.includePreviousDeliveries(ctx, tx, page, own); err != nil {
			return err
		}
		return r.storeItems(ctx, tx, own, links, page, checkpoint)
	})
}

// Check the whole page in one query, including links queued for manual tracking.
func (r *externalRun) includePreviousDeliveries(ctx context.Context, tx bun.Tx, page platform.NativePostPage, own map[string]struct{}) error {
	if len(page.Items) == 0 {
		return nil
	}
	ids := make([]string, 0, len(page.Items))
	for _, item := range page.Items {
		ids = append(ids, strings.TrimSpace(item.ProviderPostID))
	}
	var delivered []string
	err := tx.NewRaw(`SELECT e.provider_post_id FROM (
		SELECT ? AS workspace_id, ? AS platform, ? AS social_account_id,
			unnest(ARRAY[?]::text[]) AS provider_post_id
	) e WHERE NOT (`+notDeliveredByOpenPost+`)`, r.WorkspaceID, r.source.account.Platform, r.SocialAccountID, bun.List(ids)).Scan(ctx, &delivered)
	if err != nil {
		return err
	}
	for _, id := range delivered {
		own[id] = struct{}{}
	}
	return nil
}

func (r *externalRun) storeItems(ctx context.Context, tx bun.Tx, own map[string]struct{}, links []string, page platform.NativePostPage, checkpoint func(context.Context, bun.Tx, string) error) error {
	a := r.source.account
	matched := map[string]bool{}
	for _, raw := range page.Items {
		item, err := platform.NormalizeNativePostItem(raw)
		if err != nil || item.PublishedAt.After(r.now) {
			continue
		}
		managed := ownpostidentity.MatchesPublished(a.Platform, item.ProviderPostID, item.IdentityAliases, own)
		keep := r.Automatic && item.PublishedAt.After(r.SinceAt)
		linked, err := r.matchLinks(ctx, tx, item, links, matched, managed)
		if err != nil {
			return err
		}
		if managed {
			continue
		}
		if err = r.persistItem(ctx, tx, item, keep || linked); err != nil {
			return err
		}
	}
	if !r.Automatic && len(links) == len(matched) && (a.Platform != "youtube" || len(links) > 0) {
		page.NextCursor = ""
	}
	return checkpoint(ctx, tx, page.NextCursor)
}

func (r *externalRun) checkpoint(ctx context.Context, tx bun.Tx, cursor string) error {
	overlap := 6 * time.Hour
	if r.source.account.Platform == "instagram" {
		overlap = 24 * time.Hour
	}
	status, next := "partial", r.now.Add(10*time.Minute)
	complete := cursor == ""
	cycle := r.CycleAt
	if r.PageCursor == "" {
		cycle = r.now
	}
	if complete {
		status, next = "complete", r.now.Add(24*time.Hour)
		if _, err := tx.ExecContext(ctx, "UPDATE analytics_external_links SET status='not_found' WHERE social_account_id=? AND status='pending' AND NOT needs_rescan", r.SocialAccountID); err != nil {
			return err
		}
		res, err := tx.ExecContext(ctx, "UPDATE analytics_external_links SET needs_rescan=false WHERE social_account_id=? AND status='pending' AND needs_rescan", r.SocialAccountID)
		if err != nil {
			return err
		}
		pending, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if pending > 0 {
			status, next = "pending", r.now.Add(sweepInterval)
		}
	}
	var nextRecent *time.Time
	if r.source.account.Platform != "x" {
		due := r.now.Add(recentInterval)
		nextRecent = &due
	}
	result, err := tx.ExecContext(ctx, `UPDATE analytics_external_settings SET status=?,page_cursor=?,full_scan=?,cycle_at=?,next_scan_at=?,retry_at=NULL,
 recent_scan_at=CASE WHEN automatic AND (? OR recent_scan_at IS NULL) THEN ? ELSE recent_scan_at END,
 last_scan_at=CASE WHEN ? THEN ? ELSE last_scan_at END,
 since_at=CASE WHEN ? THEN GREATEST(since_at,?::timestamptz) ELSE since_at END
 WHERE social_account_id=? AND enabled AND generation=? AND page_cursor=? AND next_scan_at=?`,
		status, cursor, r.FullScan && !complete, cycle, next, r.PageCursor == "", nextRecent, complete, r.now, complete, cycle.Add(-overlap), r.SocialAccountID, r.Generation, r.PageCursor, r.NextScanAt)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if n == 0 {
		return errExternalChanged
	}
	return err
}

func (r *externalRun) checkPage(ctx context.Context, db bun.IDB, page platform.NativePostPage, cursor string, err error) error {
	if err != nil {
		status, _, retry := classifyAnalyticsError(err)
		var native *platform.NativePostError
		if errors.As(err, &native) {
			status = platform.AnalyticsStatus(native.Status)
			retry = native.RetryAfter
		}
		if err = r.pause(ctx, db, string(status), max(time.Hour, retry)); err != nil {
			return err
		}
		return errExternalChanged
	}
	if (page.NextCursor != "" && page.NextCursor == cursor) || len(page.NextCursor) > 4096 || page.Coverage == platform.NativePostPartial && page.NextCursor == "" {
		if err = r.pause(ctx, db, "failed", time.Hour); err != nil {
			return err
		}
		return errExternalChanged
	}
	return nil
}

func (r *externalRun) matchLinks(ctx context.Context, tx bun.Tx, item platform.NativePostItem, links []string, matched map[string]bool, managed bool) (bool, error) {
	a := r.source.account
	keep := false
	for _, link := range links {
		if matched[link] || !platform.ExternalPostURLMatches(a.Platform, link, item) {
			continue
		}
		status := "tracked"
		if managed {
			status = "already_tracked"
		}
		if _, err := tx.ExecContext(ctx, "UPDATE analytics_external_links SET status=? WHERE social_account_id=? AND url=?", status, a.ID, link); err != nil {
			return false, err
		}
		matched[link] = true
		keep = true
	}
	return keep, nil
}

func (r *externalRun) persistItem(ctx context.Context, tx bun.Tx, item platform.NativePostItem, selected bool) error {
	a := r.source.account
	excerpt := []rune(item.Text)
	snippet := string(excerpt[:min(500, len(excerpt))])
	if !selected {
		if a.Platform != "youtube" {
			return nil
		}
		_, err := tx.ExecContext(ctx, "UPDATE analytics_external_posts SET last_seen_at=?,title=?,excerpt=?,external_url=? WHERE social_account_id=? AND provider_post_id=?", r.now, item.Title, snippet, item.ExternalURL, a.ID, item.ProviderPostID)
		return err
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO analytics_external_posts
    (id,workspace_id,social_account_id,platform,provider_post_id,title,excerpt,external_url,published_at,last_seen_at,next_sync_at,is_story)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(social_account_id,provider_post_id) DO UPDATE SET
    last_seen_at=excluded.last_seen_at,title=excluded.title,excerpt=excluded.excerpt,external_url=excluded.external_url`,
		uuid.NewString(), a.WorkspaceID, a.ID, a.Platform, item.ProviderPostID, item.Title, snippet, item.ExternalURL, item.PublishedAt, r.now, r.now, item.IsStory)
	return err
}
