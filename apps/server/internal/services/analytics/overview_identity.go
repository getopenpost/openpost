package analytics

import (
	"context"
	"fmt"
)

// Connections can change while the provider identity stays the same. Keep a
// separate row when no unique active destination owns the same immutable ID
// in the same workspace and authority. Never match by handle or backend ID.
const overviewOwners = `
SELECT id, CASE
	WHEN NOT is_active AND count(*) FILTER (WHERE is_active) OVER identity = 1 AND (
		(platform IN ('threads','facebook','instagram','x','pinterest') AND account_id ~ '^[1-9][0-9]*$')
		OR (platform = 'linkedin' AND account_id ~ '^urn:li:(person|organization):[a-zA-Z0-9_-]+$')
		OR (platform = 'bluesky' AND account_id ~ '^did:(plc|web):[^[:space:]]+$')
		OR (platform IN ('mastodon','pixelfed','peertube','lemmy','piefed')
			AND instance_url <> '' AND account_id ~ '^[1-9][0-9]*$')
	) THEN max(id) FILTER (WHERE is_active) OVER identity
	ELSE id END AS owner_id
FROM social_accounts WHERE workspace_id = ?workspace
WINDOW identity AS (PARTITION BY platform, account_id, COALESCE(instance_url, ''))
`

// A post discovered before and after a reconnect has two stored IDs. Keep
// its most recent measured row as the link target. Trend baselines can come
// from either ID. Only reconnected accounts need this grouping.
const reconnectedPosts = `
WITH owners AS (` + overviewOwners + `)
SELECT e.id, a.owner_id,
	first_value(e.id) OVER post AS post_id,
	array_agg(e.id) OVER post AS member_ids
FROM analytics_external_posts e
JOIN owners a ON a.id = e.social_account_id
WHERE e.workspace_id = ?workspace
	AND a.owner_id IN (SELECT owner_id FROM owners WHERE id <> owner_id)
WINDOW post AS (PARTITION BY a.owner_id, e.provider_post_id
	ORDER BY e.last_success_at DESC NULLS LAST, (e.social_account_id = a.owner_id) DESC, e.id COLLATE "C"
	ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
`

// Keep saved filters usable after a reconnect. Unknown IDs must stay in the
// selection since an empty filter would instead expose the entire workspace.
func (s *Service) overviewFilterOwners(ctx context.Context, workspaceID string, ids []string) ([]string, error) {
	if len(ids) == 0 {
		return ids, nil
	}
	var resolved []string
	err := s.db.NewRaw(`
SELECT DISTINCT COALESCE(o.owner_id, requested.id)
FROM unnest(?accounts::text[]) requested(id)
LEFT JOIN (`+overviewOwners+`) o ON o.id = requested.id
ORDER BY 1`, &trendQueryArgs{Workspace: workspaceID, Accounts: ids}).Scan(ctx, &resolved)
	if err != nil {
		return nil, fmt.Errorf("resolve analytics account filters: %w", err)
	}
	return resolved, nil
}
