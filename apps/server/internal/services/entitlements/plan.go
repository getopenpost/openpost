package entitlements

import (
	"context"
	"fmt"

	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

// WorkspaceHasPlan reports whether a Hosted workspace is covered by a plan
// that has not ended. A failed payment keeps the plan while Paddle retries, so
// past_due counts here even though paid limits stop. As with the limits, an
// Organization without its own subscription is covered by another one its
// creator owns and pays for.
func WorkspaceHasPlan(ctx context.Context, db bun.IDB, workspaceID string) (bool, error) {
	var exists bool
	err := database.ScanPrepared(ctx, db, workspaceHasPlanQuery, []any{
		workspaceID,
		[]string{models.OrganizationRoleOwner, models.OrganizationRoleAdmin},
		models.BillingGrantingProviders,
	}, &exists)
	if err != nil {
		return false, fmt.Errorf("checking the workspace plan: %w", err)
	}
	return exists, nil
}

// WorkspacesWithPlan reports which of the requested Hosted workspaces are
// covered by a plan that has not ended, in a single query.
func WorkspacesWithPlan(ctx context.Context, db bun.IDB, workspaceIDs []string) (map[string]bool, error) {
	covered := make(map[string]bool, len(workspaceIDs))
	if len(workspaceIDs) == 0 {
		return covered, nil
	}
	if len(workspaceIDs) == 1 {
		ok, err := WorkspaceHasPlan(ctx, db, workspaceIDs[0])
		if err != nil {
			return nil, err
		}
		if ok {
			covered[workspaceIDs[0]] = true
		}
		return covered, nil
	}
	var ids []string
	err := db.NewRaw(workspacesWithPlanQuery,
		bun.List(workspaceIDs),
		bun.List([]string{models.OrganizationRoleOwner, models.OrganizationRoleAdmin}),
		bun.List(models.BillingGrantingProviders),
	).Scan(ctx, &ids)
	if err != nil {
		return nil, fmt.Errorf("checking workspace plans: %w", err)
	}
	for _, id := range ids {
		covered[id] = true
	}
	return covered, nil
}

const workspacesWithPlanQuery = `
SELECT DISTINCT id FROM (
  SELECT w.id
  FROM workspaces AS w
  JOIN billing_subscriptions AS s
    ON s.organization_id = w.organization_id
    OR (s.organization_id = '' AND s.workspace_id = w.id)
    OR s.organization_id IN (
      SELECT paying.id
      FROM organizations AS paying
      JOIN organizations AS own ON own.created_by = paying.created_by
      JOIN organization_members AS owner
        ON owner.organization_id = paying.id AND owner.user_id = paying.created_by
      WHERE own.id = w.organization_id AND owner.role IN (?1)
    )
  WHERE w.id IN (?0)
    AND s.provider IN (?2)
    AND LOWER(s.status) IN ('active', 'trialing', 'past_due')
  UNION ALL
  SELECT w.id
  FROM workspaces AS w
  JOIN owner_access_grants AS g ON g.organization_id = w.organization_id
  WHERE w.id IN (?0) AND g.expires_at > now()
) AS covered`

const workspaceHasPlanQuery = `
SELECT EXISTS (
  SELECT 1
  FROM workspaces AS w
  JOIN billing_subscriptions AS s
    ON s.organization_id = w.organization_id
    OR (s.organization_id = '' AND s.workspace_id = w.id)
    OR s.organization_id IN (
      SELECT paying.id
      FROM organizations AS paying
      JOIN organizations AS own ON own.created_by = paying.created_by
      JOIN organization_members AS owner
        ON owner.organization_id = paying.id AND owner.user_id = paying.created_by
      WHERE own.id = w.organization_id AND owner.role = ANY ($2)
    )
  WHERE w.id = $1
    AND s.provider = ANY ($3)
    AND LOWER(s.status) IN ('active', 'trialing', 'past_due')
  UNION ALL SELECT 1 FROM workspaces w JOIN owner_access_grants g ON g.organization_id=w.organization_id
  WHERE w.id=$1 AND g.expires_at>now()
)`
