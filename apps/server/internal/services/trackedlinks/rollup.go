package trackedlinks

import (
	"context"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/uptrace/bun"
)

func Schedule(ctx context.Context, db *bun.DB) error {
	_, _, err := jobregistry.Enqueue(ctx, db, jobregistry.Spec{Type: jobregistry.TypeTrackedLinkSweep, Payload: "{}", Identity: jobregistry.Identity{ScopeID: "global", DedupeKey: "links"}, Coalesce: true})
	return err
}

// Rollup consumes each event and increments its buckets in one statement. A
// crash or worker lease takeover can never count the same event twice.
func Rollup(ctx context.Context, db *bun.DB) error {
	for range 32 {
		var count int
		if err := db.NewRaw(`WITH picked AS (
   SELECT id FROM tracked_link_events ORDER BY id LIMIT 1000 FOR UPDATE SKIP LOCKED
  ), batch AS (
   DELETE FROM tracked_link_events e USING picked WHERE picked.id=e.id RETURNING e.*
  ), localized AS MATERIALIZED (
   SELECT e.*, e.occurred_at AT TIME ZONE COALESCE(NULLIF(w.timezone,''),'UTC') AS local_time,
     EXISTS(SELECT FROM tracked_link_placements p WHERE p.link_id=e.link_id AND p.published_at<=e.occurred_at) AS published
   FROM batch e JOIN tracked_links l ON l.id=e.link_id JOIN workspaces w ON w.id=l.workspace_id
  ), added AS (
   INSERT INTO tracked_link_rollups AS r (link_id,day,published,dimension,label,clicks,partial,updated_at)
   SELECT link_id,local_time::date,published,d.key,d.value,count(*),bool_or(partial),now()
   FROM localized CROSS JOIN LATERAL jsonb_each_text(dimensions || jsonb_build_object('total','','hour',to_char(local_time,'HH24'))) d
   GROUP BY 1,2,3,4,5 ORDER BY 1,2,3,4,5
   ON CONFLICT (link_id,day,published,dimension,label) DO UPDATE SET
     clicks=r.clicks+excluded.clicks,partial=r.partial OR excluded.partial,updated_at=now()
  ) SELECT count(*) FROM batch`).Scan(ctx, &count); err != nil {
			return err
		}
		if count < 1000 {
			break
		}
	}
	_, err := db.ExecContext(ctx, `DELETE FROM tracked_link_rollups WHERE ctid IN (
  SELECT ctid FROM tracked_link_rollups WHERE day < CURRENT_DATE - 365
     OR (dimension <> 'total' AND day < CURRENT_DATE - 30) LIMIT 10000
 )`)
	return err
}
