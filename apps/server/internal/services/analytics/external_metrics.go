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
	IsStory            bool
}

type externalMeasurement struct {
	ID         string                                      `json:"id"`
	SnapshotID string                                      `json:"snapshot_id"`
	Status     platform.AnalyticsStatus                    `json:"status"`
	Next       time.Time                                   `json:"next_sync"`
	Values     platform.AnalyticsValues                    `json:"metrics"`
	Metadata   map[string]platform.AnalyticsMetricMetadata `json:"metadata"`
}

func (r *externalRun) readMetrics(ctx context.Context, p dueExternalPost) (platform.AnalyticsValues, map[string]platform.AnalyticsMetricMetadata, error) {
	a := r.source.account
	req := platform.ContentAnalyticsRequest{AccountID: a.AccountID, ExternalIDs: []string{p.ProviderPostID}, PublishedAt: p.PublishedAt,
		ReportingPeriodStart: p.PublishedAt, ReportingPeriodEnd: r.now, GrantedScopes: strings.Fields(a.GrantedScopes)}
	if p.IsStory {
		req.Profile = "story"
	}
	return fetchContentMeasurements(ctx, r.source.adapter, r.token, req, a.Platform)
}

func (r *externalRun) measure(ctx context.Context, s *Service) error {
	const maxRequests = 8
	batch, _ := r.source.adapter.(platform.BatchContentAnalyticsAdapter)
	size := 1
	if batch != nil {
		size = max(1, batch.ContentAnalyticsBatchSize())
	}
	posts, err := r.dueMeasurements(ctx, s.db, maxRequests*size)
	if err != nil {
		return err
	}
	for requests := 0; len(posts) > 0 && requests < maxRequests; requests++ {
		if ok, err := r.reserve(ctx, s.db, externalCost{measurements: 1}); err != nil || !ok {
			return err
		}
		chunk := posts[:min(size, len(posts))]
		measurements, readErr := r.readMeasurements(ctx, batch, chunk)
		if !s.isAnalyticsEnabled(ctx, r.SocialAccountID) || !s.isProviderOperationEnabled(ctx, r.source.account) {
			return nil
		}
		// A rejected batch doesn't say which ID disappeared. Retry individually,
		// accounting for every request and keeping the same per-job limit.
		if readErr != nil && len(chunk) > 1 && measurements[0].Status == platform.AnalyticsStatusNotFound {
			size = 1
			continue
		}
		if err := r.saveMeasurements(ctx, s.db, measurements); err != nil {
			return err
		}
		if measurements[0].pausesAccount() {
			return nil
		}
		posts = posts[len(chunk):]
	}
	return nil
}

// Expiring Stories and first readings for recent posts take priority over a
// backlog of older measurements, even when the backlog was enqueued earlier.
func (r *externalRun) dueMeasurements(ctx context.Context, db *bun.DB, limit int) ([]dueExternalPost, error) {
	var posts []dueExternalPost
	yesterday := r.now.Add(-24 * time.Hour)
	err := db.NewRaw(`SELECT id,provider_post_id,published_at,is_story FROM analytics_external_posts e
 WHERE social_account_id=? AND next_sync_at<=? AND (NOT is_story OR published_at>?) AND `+notDeliveredByOpenPost+`
 ORDER BY is_story DESC,(last_attempted_at IS NULL AND published_at>?) DESC,next_sync_at,published_at DESC,id LIMIT ?`,
		r.SocialAccountID, r.now, yesterday, yesterday, limit).Scan(ctx, &posts)
	if err != nil {
		return nil, err
	}
	// A successful retry can return an empty feed. Clear the expired pause
	// even when there is nothing to measure.
	_, err = db.ExecContext(ctx, `UPDATE analytics_external_settings
 SET status=CASE WHEN page_cursor='' THEN 'complete' ELSE 'partial' END, retry_at=NULL
 WHERE social_account_id=? AND generation=? AND enabled AND retry_at<=? AND next_scan_at>?`,
		r.SocialAccountID, r.Generation, r.now, r.now)
	return posts, err
}

func (m externalMeasurement) pausesAccount() bool {
	return m.Status == platform.AnalyticsStatusPermissionRequired || m.Status == platform.AnalyticsStatusRateLimited
}

func (r *externalRun) readMeasurements(ctx context.Context, batch platform.BatchContentAnalyticsAdapter, posts []dueExternalPost) ([]externalMeasurement, error) {
	if len(posts) == 1 {
		p := posts[0]
		values, meta, err := r.readMetrics(ctx, p)
		return []externalMeasurement{r.measurement(p, values, meta, err)}, err
	}
	ids := make([]string, len(posts))
	for i, p := range posts {
		ids[i] = p.ProviderPostID
	}
	results, err := batch.FetchContentAnalyticsBatch(ctx, r.token, ids)
	rows := make([]externalMeasurement, 0, len(posts))
	for _, p := range posts {
		values, ok := results[p.ProviderPostID]
		readErr := err
		if !ok && readErr == nil {
			readErr = platform.NewAnalyticsError(platform.AnalyticsStatusNotFound, "content_not_found")
		}
		meta := legacyMetricMetadata(values, platform.AnalyticsMetricSubjectContent, r.source.account.Platform)
		rows = append(rows, r.measurement(p, values, meta, readErr))
	}
	return rows, err
}

func (r *externalRun) measurement(p dueExternalPost, values platform.AnalyticsValues, meta map[string]platform.AnalyticsMetricMetadata, readErr error) externalMeasurement {
	status, delay := r.measurementSchedule(p, values, readErr)
	return externalMeasurement{ID: p.ID, SnapshotID: uuid.NewString(), Status: status, Next: r.now.Add(delay), Values: values, Metadata: meta}
}

// One transaction per request fences the entire batch. Only posts still due
// when we write can produce a snapshot. Failures retain the last good values.
func (r *externalRun) saveMeasurements(ctx context.Context, db *bun.DB, rows []externalMeasurement) error {
	encoded, err := json.Marshal(rows)
	if err != nil {
		return err
	}
	return db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if err := r.lock(ctx, tx); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `WITH changed AS (
    UPDATE analytics_external_posts e
    SET status=m.status,error_code=CASE WHEN m.status='ok' THEN '' ELSE m.status END,
     last_attempted_at=?,next_sync_at=m.next_sync,
     last_success_at=CASE WHEN m.status='ok' THEN ? ELSE e.last_success_at END,
     metrics_json=CASE WHEN m.status='ok' THEN m.metrics ELSE e.metrics_json END,
     metric_metadata_json=CASE WHEN m.status='ok' THEN m.metadata ELSE e.metric_metadata_json END
    FROM jsonb_to_recordset(?::jsonb) AS m(id text,snapshot_id text,status text,next_sync timestamptz,metrics jsonb,metadata jsonb)
    WHERE e.id=m.id AND e.social_account_id=? AND e.next_sync_at<=?
    RETURNING m.snapshot_id,e.id,e.workspace_id,e.social_account_id,e.platform,e.metrics_json,e.metric_metadata_json,e.last_success_at,e.status
   )
   INSERT INTO analytics_external_snapshots(id,external_post_id,workspace_id,social_account_id,platform,metrics_json,metric_metadata_json,captured_at)
   SELECT snapshot_id,id,workspace_id,social_account_id,platform,metrics_json,metric_metadata_json,last_success_at
   FROM changed WHERE status='ok'`, r.now, r.now, string(encoded), r.SocialAccountID, r.now)
		if err != nil {
			return err
		}
		if first := rows[0]; first.pausesAccount() {
			return r.pause(ctx, tx, string(first.Status), first.Next.Sub(r.now))
		}
		return nil
	})
}

func (r *externalRun) measurementSchedule(p dueExternalPost, values platform.AnalyticsValues, readErr error) (platform.AnalyticsStatus, time.Duration) {
	status := platform.AnalyticsStatusOK
	delay := 7 * 24 * time.Hour
	if r.now.Sub(p.PublishedAt) < 7*24*time.Hour {
		delay = 6 * time.Hour
	}
	if r.source.account.Platform == "x" {
		delay = max(delay, 24*time.Hour)
	}
	if p.IsStory {
		delay = 3 * time.Hour
		if final := p.PublishedAt.Add(23 * time.Hour).Sub(r.now); final > 0 {
			delay = min(delay, final)
		}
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
