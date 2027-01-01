package trackedlinks

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

type LinkVersion struct {
	Revision        int                        `json:"revision"`
	ChangedAt       time.Time                  `json:"changed_at"`
	Destination     string                     `json:"destination"`
	NextDestination string                     `json:"next_destination,omitempty"`
	SwitchAt        *time.Time                 `json:"switch_at,omitempty"`
	Targets         []models.TrackedLinkTarget `json:"targets,omitempty" bun:"targets,type:jsonb"`
	Status          string                     `json:"status"`
	ExpiresAt       *time.Time                 `json:"expires_at,omitempty"`
}
type TrackedLinkReport struct {
	Versions []LinkVersion `json:"versions,omitempty" nullable:"false"`
	Clicks   int64         `json:"clicks"`
	// PreviousClicks covers the same number of days before this period. Posts
	// and yearly reports leave it out.
	PreviousClicks *int64 `json:"previous_clicks,omitempty"`
	Partial        bool   `json:"partial"`
	// HasAttributableLinks is set on a post report when at least one of its
	// links was delivered only by this post, even on several accounts.
	HasAttributableLinks bool                `json:"has_attributable_links,omitempty"`
	Days                 int                 `json:"days"`
	UpdatedAt            time.Time           `json:"updated_at"`
	Daily                []LinkDay           `json:"daily" nullable:"false"`
	Breakdowns           []LinkBreakdown     `json:"breakdowns" nullable:"false"`
	Links                []TrackedLink       `json:"links" nullable:"false"`
	Placements           []LinkPlacement     `json:"placements" nullable:"false"`
	Network              []LinkNetworkResult `json:"network" nullable:"false"`
}
type LinkDay struct {
	Day    string `json:"day"`
	Clicks int64  `json:"clicks"`
}
type LinkBreakdown struct {
	Dimension string `json:"dimension"`
	Label     string `json:"label"`
	Clicks    int64  `json:"clicks"`
}
type LinkPlacement struct {
	LinkID        string    `json:"link_id"`
	PublicationID string    `json:"publication_id"`
	AccountID     string    `json:"account_id"`
	Platform      string    `json:"platform"`
	Title         string    `json:"title"`
	PublishedAt   time.Time `json:"published_at"`
	Shared        bool      `json:"shared"`
	Clicks        int64     `json:"clicks"`
}
type LinkNetworkResult struct {
	AccountID   string `json:"account_id"`
	Platform    string `json:"platform"`
	Impressions *int64 `json:"impressions,omitempty"`
	Likes       *int64 `json:"likes,omitempty"`
	Clicks      *int64 `json:"clicks,omitempty"`
}

// ReportFilter says what to report and for whom. An application reads the
// placements and network results of the accounts it was given.
type ReportFilter struct {
	Actor                              workspaceaccess.ActorFacts
	WorkspaceID, LinkID, PublicationID string
	Days                               int
}

// Report keeps ambiguous links visible on the placement list but excludes
// them from post attribution. Daily buckets are calendar days in the Workspace.
func Report(ctx context.Context, db *bun.DB, f ReportFilter) (TrackedLinkReport, error) {
	out := TrackedLinkReport{Days: f.Days, Daily: []LinkDay{}, Breakdowns: []LinkBreakdown{}, Links: []TrackedLink{}, Placements: []LinkPlacement{}, Network: []LinkNetworkResult{}}
	if f.Days != 7 && f.Days != 30 && f.Days != 90 && f.Days != 365 || (f.LinkID != "" && f.PublicationID != "") {
		return out, ErrInvalid
	}
	err := db.RunInTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true}, func(ctx context.Context, tx bun.Tx) error {
		var today string
		err := tx.NewRaw(`SELECT to_char(now() AT TIME ZONE COALESCE(NULLIF(w.timezone,''),'UTC'),'YYYY-MM-DD') FROM workspaces w
   WHERE w.id=? AND (?='' OR EXISTS (SELECT FROM publications WHERE id=? AND workspace_id=w.id AND ?))
    AND (?='' OR EXISTS (SELECT FROM tracked_links WHERE id=? AND workspace_id=w.id))`,
			f.WorkspaceID, f.PublicationID, f.PublicationID, externalapps.SeesPost(f.Actor, "publications.id"), f.LinkID, f.LinkID).Scan(ctx, &today)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		end, err := time.Parse(time.DateOnly, today)
		if err != nil {
			return err
		}
		first := end.AddDate(0, 0, 1-f.Days)
		if err = out.buckets(ctx, tx, f, first, today); err != nil {
			return err
		}
		if f.PublicationID == "" && f.Days < 365 {
			if err = tx.NewRaw(`SELECT coalesce(sum(r.clicks),0)::bigint FROM tracked_link_rollups r JOIN tracked_links l ON l.id=r.link_id
   WHERE l.workspace_id=? AND (?='' OR l.id=?) AND r.dimension='total' AND r.day >= ?::date AND r.day < ?::date`,
				f.WorkspaceID, f.LinkID, f.LinkID, first.AddDate(0, 0, -f.Days).Format(time.DateOnly), first.Format(time.DateOnly)).Scan(ctx, &out.PreviousClicks); err != nil {
				return err
			}
		}
		return out.related(ctx, tx, f, first.Format(time.DateOnly), today)
	})
	return out, err
}

func (out *TrackedLinkReport) buckets(ctx context.Context, db bun.IDB, f ReportFilter, first time.Time, today string) error {
	var rows []struct {
		Dimension, Label string
		Clicks           int64
		Partial          bool
		UpdatedAt        time.Time
	}
	// A link delivered only by one post counts once for that post, however many
	// accounts carried it. A link reused across posts cannot identify which post
	// drove the click, so it is excluded.
	err := db.NewRaw(`WITH period AS (
  SELECT ?::date AS first_day, ?::date AS last_day, COALESCE(NULLIF(timezone,''),'UTC') AS zone
  FROM workspaces WHERE id=?
 ), eligible AS (
  SELECT l.id FROM tracked_links l WHERE l.workspace_id=? AND (?='' OR l.id=?)
   AND (?='' OR (SELECT coalesce(bool_and(publication_id IS NOT DISTINCT FROM ?),false) FROM tracked_link_placements WHERE link_id=l.id))
 ), buckets AS (
  SELECT r.* FROM tracked_link_rollups r JOIN eligible l ON l.id=r.link_id CROSS JOIN period
  WHERE r.day BETWEEN first_day AND last_day AND (?='' OR r.published) AND (?<=30 OR r.dimension='total')
 ), combined AS (
  SELECT CASE WHEN dimension='total' THEN 'day' ELSE dimension END AS dimension,
     CASE WHEN dimension='total' THEN to_char(day,'YYYY-MM-DD') ELSE label END AS label,
     sum(clicks)::bigint AS clicks,bool_or(partial) AS partial,max(updated_at) AS updated_at
  FROM buckets GROUP BY 1,2
  UNION ALL
  SELECT 'link',link_id,sum(clicks)::bigint,bool_or(partial),max(updated_at) FROM buckets WHERE ? AND dimension='total' GROUP BY link_id
  UNION ALL
  SELECT 'pending','',0,EXISTS(
    SELECT FROM tracked_link_events e JOIN eligible l ON l.id=e.link_id CROSS JOIN period
    WHERE (e.occurred_at AT TIME ZONE zone)::date BETWEEN first_day AND last_day
      AND (?='' OR EXISTS(SELECT FROM tracked_link_placements p WHERE p.link_id=e.link_id AND p.published_at<=e.occurred_at))
  ),now()
  UNION ALL
  SELECT 'attributable','',0,?<>'' AND EXISTS(SELECT FROM eligible),now()
 ), ranked AS (
  SELECT *,row_number() OVER(PARTITION BY dimension ORDER BY clicks DESC,label) AS rank FROM combined
 ) SELECT dimension,label,clicks,partial,updated_at FROM ranked WHERE dimension='day' OR rank<=50 ORDER BY dimension,rank`,
		first.Format(time.DateOnly), today, f.WorkspaceID,
		f.WorkspaceID, f.LinkID, f.LinkID, f.PublicationID, f.PublicationID,
		f.PublicationID, f.Days, f.LinkID == "" && f.Days <= 30, f.PublicationID, f.PublicationID).Scan(ctx, &rows)
	if err != nil {
		return err
	}
	daily := make(map[string]int64)
	for _, r := range rows {
		if r.Dimension == "attributable" {
			out.HasAttributableLinks = r.Partial
			continue
		}
		out.Partial = out.Partial || r.Partial
		switch r.Dimension {
		case "pending":
			if out.UpdatedAt.IsZero() {
				out.UpdatedAt = r.UpdatedAt
			}
		case "day":
			daily[r.Label] = r.Clicks
			out.Clicks += r.Clicks
			if r.UpdatedAt.After(out.UpdatedAt) {
				out.UpdatedAt = r.UpdatedAt
			}
		default:
			out.Breakdowns = append(out.Breakdowns, LinkBreakdown{r.Dimension, r.Label, r.Clicks})
		}
	}
	for i := range f.Days {
		date := first.AddDate(0, 0, i).Format(time.DateOnly)
		out.Daily = append(out.Daily, LinkDay{date, daily[date]})
	}
	return nil
}

func (out *TrackedLinkReport) related(ctx context.Context, db bun.IDB, f ReportFilter, first, today string) error {
	ids := []string{}
	if f.LinkID != "" {
		if err := db.NewRaw("SELECT revision,changed_at,destination,next_destination,switch_at,targets,status,expires_at FROM tracked_link_versions WHERE link_id=? ORDER BY revision DESC LIMIT 100", f.LinkID).Scan(ctx, &out.Versions); err != nil {
			return err
		}
		ids = append(ids, f.LinkID)
	}
	if f.LinkID != "" || f.PublicationID != "" {
		if err := db.NewRaw(`SELECT a.link_id,a.publication_id,a.account_id,a.platform,p.title,a.published_at,
   EXISTS(SELECT FROM tracked_link_placements x WHERE x.link_id=a.link_id AND x.rendition_id<>a.rendition_id) AS shared,
   CASE WHEN EXISTS(SELECT FROM tracked_link_placements x WHERE x.link_id=a.link_id AND x.rendition_id<>a.rendition_id) THEN 0
   ELSE coalesce((SELECT sum(r.clicks) FROM tracked_link_rollups r WHERE r.link_id=a.link_id AND r.day BETWEEN ?::date AND ?::date
   AND r.dimension='total' AND r.published),0) END::bigint AS clicks
   FROM tracked_link_placements a JOIN publications p ON p.id=a.publication_id JOIN tracked_links l ON l.id=a.link_id
   WHERE p.workspace_id=? AND l.workspace_id=p.workspace_id AND (?='' OR a.publication_id=?) AND (?='' OR a.link_id=?) AND ?
   ORDER BY a.published_at DESC,a.link_id,a.rendition_id LIMIT 1000`, first, today, f.WorkspaceID, f.PublicationID, f.PublicationID, f.LinkID, f.LinkID,
			externalapps.SeesAccount(f.Actor, "a.account_id")).Scan(ctx, &out.Placements); err != nil {
			return err
		}
		for _, p := range out.Placements {
			ids = append(ids, p.LinkID)
		}
	} else {
		for _, b := range out.Breakdowns {
			if b.Dimension == "link" {
				ids = append(ids, b.Label)
			}
		}
	}
	if len(ids) > 0 {
		var links []models.TrackedLink
		if err := selectLinks(db, &links).Where("link.workspace_id=? AND link.id IN ?", f.WorkspaceID, bun.Tuple(ids)).Order("link.id").Scan(ctx); err != nil {
			return err
		}
		out.Links = viewLinks(links)
	}
	if f.PublicationID == "" {
		return nil
	}
	return db.NewRaw(`SELECT r.social_account_id AS account_id,r.platform,(s.metrics->>'impressions')::bigint AS impressions,
 (s.metrics->>'likes')::bigint AS likes,(s.metrics->>'clicks')::bigint AS clicks
 FROM renditions r LEFT JOIN LATERAL (
  SELECT metrics_json::jsonb AS metrics FROM analytics_rendition_snapshots WHERE rendition_id=r.id AND workspace_id=? AND publication_id=r.publication_id
  ORDER BY captured_at DESC,id DESC LIMIT 1
 ) s ON true WHERE r.publication_id=? AND r.status='published' AND ? ORDER BY r.position`, f.WorkspaceID, f.PublicationID,
		externalapps.SeesAccount(f.Actor, "r.social_account_id")).Scan(ctx, &out.Network)
}
