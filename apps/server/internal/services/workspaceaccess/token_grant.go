package workspaceaccess

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/identity"
)

// TokenApproval reconstructs the evidence recorded at CLI or MCP consent.
func TokenApproval(userID, workspaceID, organizationID, providerID string, assuredAt time.Time) StoredAuthority {
	return StoredAuthority{UserID: userID, WorkspaceID: workspaceID, OrganizationID: organizationID, IdentityProviderID: providerID, AssuredAt: assuredAt}
}

// AuthorizeTokenGrant checks a previously approved token request inside the
// exchange transaction. Issuing a credential requires fresh enough assurance
// and a lifetime that still fits the organization's policy.
func (a Authorizer) AuthorizeTokenGrant(ctx context.Context, approval StoredAuthority, now, expiresAt time.Time) (bool, error) {
	if !expiresAt.After(now) || approval.UserID == "" {
		return false, nil
	}
	var userID string
	err := a.db.NewSelect().Model((*models.User)(nil)).Column("id").Where("id = ?", approval.UserID).For("KEY SHARE").Scan(ctx, &userID)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if approval.WorkspaceID == "" {
		return approval.OrganizationID == "", nil
	}
	decision, err := a.AuthorizeStored(ctx, approval, LevelRead)
	if err != nil || !decision.Allowed || !decision.SSORequired {
		return decision.Allowed, err
	}
	policy, err := identity.PolicyForOrganization(ctx, a.db, decision.OrganizationID)
	if err != nil {
		return false, err
	}
	if policy.APITokenMode != models.OrganizationSSOTokensScoped || approval.OrganizationID != decision.OrganizationID ||
		expiresAt.After(now.Add(time.Duration(policy.MaxTokenLifetimeSeconds)*time.Second)) {
		return false, nil
	}
	provider, err := policy.TokenProvider(ctx, a.db, approval.IdentityProviderID, approval.AssuredAt, now)
	return provider != nil, err
}
