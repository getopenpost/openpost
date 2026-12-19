-- Moving a workspace across the date line can leave rollups dated tomorrow.
CREATE OR REPLACE VIEW tracked_link_totals AS
SELECT r.link_id, sum(r.clicks)::bigint AS clicks
FROM tracked_link_rollups r JOIN tracked_links l ON l.id = r.link_id
JOIN workspaces w ON w.id = l.workspace_id
WHERE r.dimension = 'total'
  AND r.day BETWEEN (CURRENT_TIMESTAMP AT TIME ZONE COALESCE(NULLIF(w.timezone,''),'UTC'))::date - 29
                AND (CURRENT_TIMESTAMP AT TIME ZONE COALESCE(NULLIF(w.timezone,''),'UTC'))::date
GROUP BY r.link_id;
