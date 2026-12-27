package dataretention

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

// purgeYouTubeExternalAnalytics applies the cache limit to posts made outside
// OpenPost. Listing a post again does not renew statistics fetched earlier, so
// the two expire separately. Normal expiry keeps the tracking choice.
// Retiring a connection fences its in-flight reads and removes queued links.
func purgeYouTubeExternalAnalytics(ctx context.Context, db bun.IDB, now time.Time, workspaceID, accountID string) error {
	if accountID != "" {
		if err := retireYouTubeExternal(ctx, db, workspaceID, accountID); err != nil {
			return err
		}
	}
	cutoff := now.Add(-YouTubeCacheAge)
	for _, entry := range []struct{ table, age string }{
		{"analytics_external_snapshots", "captured_at"},
		{"analytics_external_posts", "last_seen_at"},
	} {
		q := db.NewDelete().Table(entry.table).Where("platform = ?", "youtube")
		if workspaceID != "" {
			q = q.Where("workspace_id = ?", workspaceID)
		}
		if accountID != "" {
			q = q.Where("social_account_id = ?", accountID)
		} else {
			q = q.Where("? <= ?", bun.Ident(entry.age), cutoff)
		}
		if _, err := q.Exec(ctx); err != nil {
			return fmt.Errorf("purge YouTube external analytics: %w", err)
		}
	}

	if accountID != "" {
		return nil
	}
	accounts := db.NewSelect().Model((*models.SocialAccount)(nil)).Column("id").Where("platform = ?", "youtube")
	cursors := db.NewUpdate().Table("analytics_external_settings").
		Set("generation = ?", uuid.NewString()).Set("page_cursor = ''").Set("full_scan = false").
		Where("social_account_id IN (?)", accounts).Where("page_cursor <> ''")
	statistics := db.NewUpdate().Table("analytics_external_posts").
		Set("metrics_json = '{}'").Set("metric_metadata_json = '{}'").Set("last_success_at = NULL").
		Set("status = ?", "pending").Set("error_code = ''").
		Where("platform = ?", "youtube").Where("last_success_at <= ?", cutoff)
	if workspaceID != "" {
		cursors = cursors.Where("workspace_id = ?", workspaceID)
		statistics = statistics.Where("workspace_id = ?", workspaceID)
	}
	cursors = cursors.Where("cycle_at <= ?", cutoff)
	if _, err := statistics.Exec(ctx); err != nil {
		return fmt.Errorf("clear expired YouTube external statistics: %w", err)
	}
	if _, err := cursors.Exec(ctx); err != nil {
		return fmt.Errorf("clear YouTube external analytics cursors: %w", err)
	}
	return nil
}

func retireYouTubeExternal(ctx context.Context, db bun.IDB, workspaceID, accountID string) error {
	_, err := db.ExecContext(ctx, `WITH retired AS (
 UPDATE analytics_external_settings SET generation=?,enabled=false,automatic=false,history_days=0,page_cursor='',full_scan=false,status='off'
 WHERE social_account_id=? AND (?='' OR workspace_id=?) AND social_account_id IN (SELECT id FROM social_accounts WHERE platform='youtube')
 RETURNING social_account_id
 ) DELETE FROM analytics_external_links WHERE social_account_id IN (SELECT social_account_id FROM retired)`, uuid.NewString(), accountID, workspaceID, workspaceID)
	if err != nil {
		return fmt.Errorf("remove YouTube tracking links: %w", err)
	}
	return nil
}
