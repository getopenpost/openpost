package entitlements

import (
	"context"
	"fmt"

	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

// WorkspaceHasPlan reports whether a Hosted workspace is covered by a plan
// that has not ended. A failed payment keeps the plan while Paddle retries, so
// past_due counts here even though paid limits stop. As with the limits, an
// Organization without its own subscription is covered by another one its
// creator owns and pays for.
func WorkspaceHasPlan(ctx context.Context, db bun.IDB, workspaceID string) (bool, error) {
	covering := db.NewSelect().
		TableExpr("organizations AS paying").
		ColumnExpr("paying.id").
		Join("JOIN organizations AS own ON own.created_by = paying.created_by").
		Join("JOIN organization_members AS owner ON owner.organization_id = paying.id AND owner.user_id = paying.created_by").
		Where("own.id = w.organization_id").
		Where("owner.role IN (?)", bun.List([]string{models.OrganizationRoleOwner, models.OrganizationRoleAdmin}))
	exists, err := db.NewSelect().
		TableExpr("workspaces AS w").
		Join("JOIN billing_subscriptions AS s ON s.organization_id = w.organization_id OR (s.organization_id = '' AND s.workspace_id = w.id) OR s.organization_id IN (?)", covering).
		Where("w.id = ?", workspaceID).
		Where("s.provider IN (?)", bun.List(models.BillingGrantingProviders)).
		Where("LOWER(s.status) IN (?)", bun.List([]string{"active", "trialing", "past_due"})).
		Exists(ctx)
	if err != nil {
		return false, fmt.Errorf("checking the workspace plan: %w", err)
	}
	return exists, nil
}
