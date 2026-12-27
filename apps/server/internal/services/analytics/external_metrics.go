package analytics

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/platform"
	"github.com/uptrace/bun"
)

type dueExternalPost struct {
	ID, ProviderPostID string
	PublishedAt        time.Time
}

func (r *externalRun) readMetrics(ctx context.Context, p dueExternalPost) (platform.AnalyticsValues, map[string]platform.AnalyticsMetricMetadata, error) {
	a := r.source.account
	req := platform.ContentAnalyticsRequest{AccountID: a.AccountID, ExternalIDs: []string{p.ProviderPostID}, PublishedAt: p.PublishedAt,
		ReportingPeriodStart: p.PublishedAt, ReportingPeriodEnd: r.now, GrantedScopes: strings.Fields(a.GrantedScopes)}
	// Pinterest limits one report to 90 days even when the Pin is older.
	if a.Platform == "pinterest" && r.now.Sub(p.PublishedAt) > 90*24*time.Hour {
		req.ReportingPeriodStart = r.now.AddDate(0, 0, -89)
	}
	return fetchContentMeasurements(ctx, r.source.adapter, r.token, req, a.Platform)
}

func (r *externalRun) measure(ctx context.Context, s *Service) error {
	var posts []dueExternalPost
	if err := s.db.NewRaw(`SELECT id,provider_post_id,published_at FROM analytics_external_posts e
 WHERE social_account_id=? AND next_sync_at<=? AND `+notDeliveredByOpenPost+`
 ORDER BY next_sync_at,published_at DESC,id LIMIT 8`, r.SocialAccountID, r.now).Scan(ctx, &posts); err != nil {
		return err
	}
	if len(posts) > 0 {
		_, err := s.db.ExecContext(ctx, "UPDATE analytics_external_settings SET status=CASE WHEN page_cursor='' THEN 'complete' ELSE 'partial' END, retry_at=NULL WHERE social_account_id=? AND generation=? AND enabled AND retry_at<=? AND next_scan_at>?", r.SocialAccountID, r.Generation, r.now, r.now)
		if err != nil {
			return err
		}
	}
	for _, p := range posts {
		if err := r.reserve(ctx, s.db, 0, 1); err != nil {
			return err
		}
		values, meta, readErr := r.readMetrics(ctx, p)
		if !s.isAnalyticsEnabled(ctx, r.SocialAccountID) || !s.isProviderOperationEnabled(ctx, r.source.account) {
			return nil
		}
		if err := r.saveMeasurement(ctx, s.db, p, values, meta, readErr); err != nil {
			return err
		}
		if readErr != nil {
			status, _, _ := classifyAnalyticsError(readErr)
			if status == platform.AnalyticsStatusPermissionRequired || status == platform.AnalyticsStatusRateLimited {
				return nil
			}
		}
	}
	return nil
}

func (r *externalRun) saveMeasurement(ctx context.Context, db *bun.DB, p dueExternalPost, values platform.AnalyticsValues, meta map[string]platform.AnalyticsMetricMetadata, readErr error) error {
	status, delay := r.measurementSchedule(p, values, readErr)
	return db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if err := r.lock(ctx, tx); err != nil {
			return err
		}
		if status != platform.AnalyticsStatusOK {
			_, err := tx.ExecContext(ctx, `UPDATE analytics_external_posts SET status=?,error_code=?,last_attempted_at=?,next_sync_at=? WHERE id=? AND next_sync_at<=?`,
				status, status, r.now, r.now.Add(delay), p.ID, r.now)
			if err != nil {
				return err
			}
			if status == platform.AnalyticsStatusRateLimited || status == platform.AnalyticsStatusPermissionRequired {
				return r.pause(ctx, tx, string(status), delay)
			}
			return nil
		}
		metrics, err := json.Marshal(values)
		if err != nil {
			return err
		}
		metadata, err := encodeMetricMetadata(meta)
		if err != nil {
			return err
		}
		result, err := tx.ExecContext(ctx, `UPDATE analytics_external_posts SET status='ok',error_code='',metrics_json=?,metric_metadata_json=?,
   last_attempted_at=?,last_success_at=?,next_sync_at=? WHERE id=? AND next_sync_at<=?`, string(metrics), metadata, r.now, r.now, r.now.Add(delay), p.ID, r.now)
		if err != nil {
			return err
		}
		n, err := result.RowsAffected()
		if err != nil || n == 0 {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO analytics_external_snapshots(id,external_post_id,workspace_id,social_account_id,platform,metrics_json,metric_metadata_json,captured_at)
   VALUES(?,?,?,?,?,?,?,?)`, uuid.NewString(), p.ID, r.WorkspaceID, r.SocialAccountID, r.source.account.Platform, string(metrics), metadata, r.now)
		return err
	})
}

func (r *externalRun) measurementSchedule(p dueExternalPost, values platform.AnalyticsValues, readErr error) (platform.AnalyticsStatus, time.Duration) {
	status := platform.AnalyticsStatusOK
	delay := 7 * 24 * time.Hour
	if r.now.Sub(p.PublishedAt) < 7*24*time.Hour {
		delay = 6 * time.Hour
	}
	if readErr != nil {
		failure, _, retry := classifyAnalyticsError(readErr)
		status, delay = failure, max(retry, time.Hour)
		if status == platform.AnalyticsStatusNotFound || status == platform.AnalyticsStatusUnsupported {
			delay = max(delay, 7*24*time.Hour)
		}
	} else if len(values) == 0 {
		status = platform.AnalyticsStatusPending
	}
	return status, delay
}
