// Package providerops reads operator metrics without contacting providers.
package providerops

import (
	"context"
	"database/sql"
	"sort"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/uptrace/bun"
)

type ProviderHealthReport struct {
	AsOf     time.Time               `json:"as_of"`
	Networks []ProviderHealthNetwork `json:"networks"`
	Lanes    []ProviderHealthLane    `json:"lanes" doc:"Instance-wide queues with due or running work"`
	XUsage   *ProviderHealthUsage    `json:"x_usage" doc:"Confirmed X usage in the window, null when unrecorded"`
}

type ProviderHealthNetwork struct {
	Provider    string                   `json:"provider"`
	Failed      int                      `json:"failed" doc:"Distinct posts with failed publish events in the window"`
	FollowUp    int                      `json:"follow_up" doc:"Distinct posts with follow-up failures in the window"`
	LastSuccess *time.Time               `json:"last_success" doc:"Most recent confirmed publish in the window"`
	Uncertain   int                      `json:"uncertain" doc:"Posts with a currently ambiguous publish or one needing manual resolution"`
	Overdue     int                      `json:"overdue" doc:"Posts with pending primary publish jobs past their dispatch time"`
	Reconnect   int                      `json:"reconnect" doc:"Disconnected accounts or accounts with a confirmed credential failure"`
	Incidents   []ProviderHealthIncident `json:"incidents"`
}

type ProviderHealthIncident struct {
	Kind          string    `json:"kind" enum:"failed,follow_up,overdue,uncertain"`
	Code          string    `json:"code"`
	Limit         string    `json:"limit" enum:"throttle,daily,credits,project,none"`
	Posts         int       `json:"posts"`
	Latest        time.Time `json:"latest"`
	PublicationID string    `json:"publication_id" doc:"Most recent incident's post ID"`
	Source        string    `json:"source" doc:"Recorded creation channel of that post, or unknown"`
}

type ProviderHealthLane struct {
	Lane       string     `json:"lane"`
	Waiting    int        `json:"waiting"`
	Processing int        `json:"processing"`
	Stale      int        `json:"stale"`
	OldestDue  *time.Time `json:"oldest_due"`
}

type ProviderHealthUsage struct {
	Units        int64 `json:"units"`
	CostMicrousd int64 `json:"cost_microusd"`
}

func Read(ctx context.Context, db *bun.DB, now time.Time, hours int) (ProviderHealthReport, error) {
	report := ProviderHealthReport{AsOf: now}
	since := now.Add(-time.Duration(hours) * time.Hour)
	err := db.RunInTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true}, func(ctx context.Context, tx bun.Tx) error {
		var err error
		report.Networks, err = networks(ctx, tx, since, now)
		if err != nil {
			return err
		}
		report.Lanes, err = lanes(ctx, tx, now)
		if err != nil {
			return err
		}
		var usage ProviderHealthUsage
		err = tx.NewRaw(`SELECT sum(units) AS units, sum(cost_microusd) AS cost_microusd
   FROM provider_usage_events WHERE provider = 'x' AND occurred_at BETWEEN ? AND ? HAVING count(*) > 0`, since, now).Scan(ctx, &usage)
		if err == sql.ErrNoRows {
			return nil
		}
		report.XUsage = &usage
		return err
	})
	return report, err
}

// A retry can generate several codes for a single post. Count distinct posts
// separately at both levels, retaining only the latest incident in each group.
const networkSQL = `
WITH events AS (
 SELECT e.id, e.publication_id, e.created_at AS at,
  coalesce(CASE WHEN e.metadata_json->>'platform' ~ '^[a-z0-9_-]{1,48}$'
                THEN e.metadata_json->>'platform' END, nullif(r.platform,''), 'unknown') AS provider,
  CASE WHEN e.type = 'published' THEN 'published'
       WHEN e.type = 'failed' THEN 'failed' ELSE 'follow_up' END AS kind,
  CASE WHEN e.metadata_json->>'error_code' ~ '^[A-Za-z0-9_.:-]{1,96}$'
       THEN e.metadata_json->>'error_code' ELSE 'unknown' END AS code,
  coalesce(e.metadata_json->>'error_kind' = 'rate_limited' OR e.metadata_json->>'http_status' = '429',false) AS throttled
 FROM publication_lifecycle_events e
 LEFT JOIN renditions r ON r.id = e.rendition_id AND r.publication_id = e.publication_id
 WHERE e.created_at BETWEEN ? AND ? AND (
  (e.type = 'published' AND e.status = 'succeeded' AND e.metadata_json->>'segment_id' IS NULL)
  OR (e.type IN ('failed','video_cover_failed','moderation_action_failed') AND e.status = 'failed'
   AND (e.type <> 'failed' OR (coalesce(e.metadata_json->>'error_kind','') <> 'provider_ambiguous'
   AND coalesce(e.metadata_json->>'error_code','') NOT IN ('ambiguous_provider_write','idempotent_provider_retry','outcome_unknown','manual_resolution')))))
), facts AS (
 SELECT * FROM events
 UNION ALL
 SELECT d.id,d.publication_id,d.updated_at,r.platform,'uncertain',d.state,false
 FROM provider_deliveries d
 JOIN provider_write_attempts a ON a.id=d.current_attempt_id AND a.operation='publish'
 JOIN renditions r ON r.id=d.rendition_id
 WHERE d.state IN ('ambiguous','manual_resolution')
 UNION ALL
 -- Match loadAuthorizedRenditions: a shared retry skips completed and terminal destinations.
 SELECT j.id,r.publication_id,j.run_at,r.platform,'overdue','pending',false
 FROM jobs j JOIN publication_authorizations a ON a.job_id=j.id AND a.action='publish'
  AND a.batch_id=j.payload->>'authorization_batch_id'
 JOIN renditions r ON r.id=a.rendition_id AND r.publication_id=a.publication_id
 WHERE j.type='publish_publication' AND j.status='pending' AND j.run_at < ?
  AND coalesce(j.payload->>'action','') IN ('','publish')
  AND (coalesce(j.payload->>'rendition_id','')='' OR j.payload->>'rendition_id'=r.id)
  AND (r.status IN ('draft','ready','scheduled','publishing') OR (r.status='failed' AND r.error_retryable))
 UNION ALL
 SELECT id,id,created_at,platform,'account',
  CASE WHEN NOT is_active OR preflight_failure NOT IN ('','unknown','unsupported') THEN 'reconnect' ELSE 'active' END,false
 FROM social_accounts
), classified AS (
 SELECT *, CASE
  WHEN code IN ('x:credits_depleted','credits_depleted') THEN 'credits'
  WHEN code IN ('youtube:daily_upload_quota_exceeded','quotaExceeded','dailyLimitExceeded') THEN 'project'
  WHEN code IN ('spam_risk_too_many_posts','reached_active_user_cap','uploadLimitExceeded') THEN 'daily'
  WHEN throttled THEN 'throttle'
  ELSE 'none' END AS limit_kind
 FROM facts
), ranked AS (
 SELECT *,row_number() OVER (PARTITION BY provider,kind,code,limit_kind ORDER BY at DESC,id DESC) AS position FROM classified
), totals AS (
 SELECT provider,kind,code, count(DISTINCT publication_id) AS posts, max(at) AS latest,
  max(publication_id) FILTER (WHERE position=1) AS publication_id,
  limit_kind
 FROM ranked GROUP BY GROUPING SETS ((provider,kind),(provider,kind,code,limit_kind))
)
SELECT t.*, CASE WHEN p.creation_source IN ('web','api','sdk','cli','mcp','autopost')
 THEN p.creation_source ELSE 'unknown' END AS source
FROM totals t LEFT JOIN publications p ON p.id=t.publication_id AND t.kind <> 'account'
ORDER BY provider,latest DESC,kind,code,limit_kind`

func networks(ctx context.Context, tx bun.Tx, since, now time.Time) ([]ProviderHealthNetwork, error) {
	var rows []struct {
		Provider, Kind, Code, PublicationID, Source string
		Latest                                      time.Time
		Posts                                       int
		LimitKind                                   string
	}
	if err := tx.NewRaw(networkSQL, since, now, now).Scan(ctx, &rows); err != nil {
		return nil, err
	}
	out := []ProviderHealthNetwork{}
	for _, row := range rows {
		if len(out) == 0 || out[len(out)-1].Provider != row.Provider {
			out = append(out, ProviderHealthNetwork{Provider: row.Provider, Incidents: []ProviderHealthIncident{}})
		}
		n := &out[len(out)-1]
		switch {
		case row.Kind == "account":
			if row.Code == "reconnect" {
				n.Reconnect = row.Posts
			}
		case row.Code != "":
			if row.Kind != "published" {
				n.Incidents = append(n.Incidents, ProviderHealthIncident{
					Kind: row.Kind, Code: row.Code, Limit: row.LimitKind, Posts: row.Posts,
					Latest: row.Latest, PublicationID: row.PublicationID, Source: row.Source,
				})
			}
		default:
			switch row.Kind {
			case "failed":
				n.Failed = row.Posts
			case "follow_up":
				n.FollowUp = row.Posts
			case "uncertain":
				n.Uncertain = row.Posts
			case "overdue":
				n.Overdue = row.Posts
			case "published":
				n.LastSuccess = &row.Latest
			}
		}
	}
	return out, nil
}

func lanes(ctx context.Context, tx bun.Tx, now time.Time) ([]ProviderHealthLane, error) {
	var rows []struct {
		Type                       string
		Waiting, Processing, Stale int
		OldestDue                  *time.Time
	}
	if err := tx.NewRaw(`SELECT type,count(*) FILTER (WHERE status='pending') AS waiting,
  count(*) FILTER (WHERE status='processing') AS processing,
  count(*) FILTER (WHERE status='processing' AND locked_at < ?) AS stale,
  min(run_at) FILTER (WHERE status='pending') AS oldest_due
  FROM jobs WHERE (status='pending' AND run_at<=?) OR status='processing' GROUP BY type`, now.Add(-jobregistry.StaleProcessingAge), now).Scan(ctx, &rows); err != nil {
		return nil, err
	}
	byLane := map[string]ProviderHealthLane{}
	for _, row := range rows {
		name := "unknown"
		if def, ok := jobregistry.Lookup(row.Type); ok {
			name = string(def.Lane)
		}
		lane := byLane[name]
		lane.Lane = name
		lane.Waiting += row.Waiting
		lane.Processing += row.Processing
		lane.Stale += row.Stale
		if row.OldestDue != nil && (lane.OldestDue == nil || row.OldestDue.Before(*lane.OldestDue)) {
			lane.OldestDue = row.OldestDue
		}
		byLane[name] = lane
	}
	out := make([]ProviderHealthLane, 0, len(byLane))
	for _, lane := range byLane {
		out = append(out, lane)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Lane < out[j].Lane })
	return out, nil
}
