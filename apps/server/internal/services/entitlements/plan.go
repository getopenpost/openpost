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
