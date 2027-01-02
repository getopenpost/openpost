package handlers

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strings"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/openpost/backend/internal/services/identity"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

func workspaceActor(ctx context.Context, userID string) workspaceaccess.ActorFacts {
	actor := middleware.Actor(ctx)
	userID = strings.TrimSpace(userID)
	if actor.UserID == "" {
		actor.UserID = userID
	} else if userID != "" && actor.UserID != userID {
		actor.UserID = ""
	}
	return actor
}

func workspaceDecision(ctx context.Context, db bun.IDB, workspaceID, userID string, level workspaceaccess.Level) (workspaceaccess.Decision, error) {
	authorizer := workspaceaccess.NewAuthorizer(db)
	if authority, ok := workspaceaccess.StoredAuthorityFromContext(ctx); ok {
		if authority.UserID != userID || authority.WorkspaceID != workspaceID {
			return workspaceaccess.Decision{Reason: "stored workspace scope does not match command"}, nil
		}
		return authorizer.AuthorizeStored(ctx, authority, level)
	}
	return authorizer.Authorize(ctx, workspaceID, workspaceActor(ctx, userID), level)
}

func workspaceDecisions(ctx context.Context, db bun.IDB, workspaceIDs []string, userID string, level workspaceaccess.Level) (map[string]workspaceaccess.Decision, error) {
	authorizer := workspaceaccess.NewAuthorizer(db)
	if authority, ok := workspaceaccess.StoredAuthorityFromContext(ctx); ok {
		decisions := make(map[string]workspaceaccess.Decision, len(workspaceIDs))
		for _, workspaceID := range workspaceIDs {
			if authority.UserID != userID || authority.WorkspaceID != workspaceID {
				decisions[workspaceID] = workspaceaccess.Decision{Reason: "stored workspace scope does not match command"}
				continue
			}
			decision, err := authorizer.AuthorizeStored(ctx, authority, level)
			if err != nil {
				return nil, err
			}
			decisions[workspaceID] = decision
		}
		return decisions, nil
	}
	return authorizer.AuthorizeMany(ctx, workspaceIDs, workspaceActor(ctx, userID), level)
}

// workspaceLevelDenials explains, per level, what the caller lacks.
var workspaceLevelDenials = map[workspaceaccess.Level]string{
	workspaceaccess.LevelRead:       errWorkspaceAccessDenied,
	workspaceaccess.LevelEdit:       "this action needs edit access to this workspace",
	workspaceaccess.LevelAdminister: "this action needs admin access to this workspace",
	workspaceaccess.LevelConnect:    "your workspace role cannot connect accounts",
	workspaceaccess.LevelApprove:    "your workspace role cannot approve posts",
	workspaceaccess.LevelReview:     errWorkspaceAccessDenied,
}

// requireWorkspaceLevel is the one REST and MCP workspace access check. It
// returns a problem with a stable code: workspace_id_required (400),
// workspace_access_denied when the caller cannot read the workspace (403),
// workspace_role_required when it can read but lacks the level (403),
// plan_required when a Hosted workspace has no plan (402), or
// workspace_access_unverified when the check itself failed (500).
func requireWorkspaceLevel(ctx context.Context, db bun.IDB, workspaceID, userID string, level workspaceaccess.Level) error {
	_, err := requireWorkspaceDecision(ctx, db, workspaceID, userID, level)
	return err
}

// requireReviewScope is the workspace check for the few reads a review-only
// client keeps. It reports whether the caller is confined to review. When it
// is, the caller's endpoint must return only what publicationauth's review
// scope allows, or records that belong to the caller. Every use is listed in
// TestReviewOnlyReachableEndpointsAreListed; a new one has to be added there.
func requireReviewScope(ctx context.Context, db bun.IDB, workspaceID, userID string) (bool, error) {
	decision, err := requireWorkspaceDecision(ctx, db, workspaceID, userID, workspaceaccess.LevelReview)
	return decision.ReviewOnly, err
}

func requireWorkspaceDecision(ctx context.Context, db bun.IDB, workspaceID, userID string, level workspaceaccess.Level) (workspaceaccess.Decision, error) {
	workspaceID = strings.TrimSpace(workspaceID)
	if workspaceID == "" {
		return workspaceaccess.Decision{}, newProblem(http.StatusBadRequest, problemWorkspaceIDRequired, errWorkspaceIDRequired)
	}
	decision, err := workspaceDecision(ctx, db, workspaceID, userID, level)
	if err != nil {
		return workspaceaccess.Decision{}, newProblem(http.StatusInternalServerError, problemWorkspaceAccessUnverified, errValidateWorkspaceAccess)
	}
	if decision.Allowed {
		return decision, nil
	}
	if decision.PlanMissing {
		return workspaceaccess.Decision{}, planRequiredProblem()
	}
	return workspaceaccess.Decision{}, workspaceLevelProblem(ctx, db, workspaceID, userID, level)
}

func planRequiredProblem() error {
	return newProblem(http.StatusPaymentRequired, problemPlanRequired, "This workspace needs a plan. An owner can choose one in OpenPost.")
}

func workspaceLevelProblem(ctx context.Context, db bun.IDB, workspaceID, userID string, level workspaceaccess.Level) error {
	if level != workspaceaccess.LevelRead {
		readable, readErr := workspaceDecision(ctx, db, workspaceID, userID, workspaceaccess.LevelRead)
		if readErr != nil {
			return newProblem(http.StatusInternalServerError, problemWorkspaceAccessUnverified, errValidateWorkspaceAccess)
		}
		if readable.Allowed {
			return newProblem(http.StatusForbidden, problemWorkspaceRoleRequired, workspaceLevelDenials[level])
		}
	}
	return newProblem(http.StatusForbidden, problemWorkspaceAccessDenied, errWorkspaceAccessDenied)
}

// requestAccounts is how a handler reads social accounts for a request. It
// leaves out the accounts an application was not given, so a handler cannot
// load one by mistake. TestHandlersReadAccountsThroughOneDoor keeps it the only
// way in.
func requestAccounts(ctx context.Context, db bun.IDB, model any) *bun.SelectQuery {
	return db.NewSelect().Model(model).
		Where("?", externalapps.SeesAccount(middleware.Actor(ctx), "social_account.id"))
}

// accountNotFound answers a request about one account requestAccounts did not
// return. An application gets the same refusal for an account it was not given
// and for one that does not exist, so the answer does not say which it is.
func accountNotFound(ctx context.Context, err error, missing string) error {
	if errors.Is(err, sql.ErrNoRows) && middleware.Actor(ctx).ExternalInstallationID != "" {
		return accountGrantProblem(externalapps.ErrAccountNotGranted)
	}
	return missingProblem(err, missing)
}

// requireAccountGrants refuses a request that names an account the calling
// application was not given. Other credentials pass through.
func requireAccountGrants(ctx context.Context, db bun.IDB, workspaceID string, accountIDs []string) error {
	return accountGrantProblem(externalapps.RequireAccounts(ctx, db, middleware.Actor(ctx), workspaceID, accountIDs))
}

// requirePostGrants refuses a change to a post with a stored destination the
// calling application was not given. Other credentials pass through.
func requirePostGrants(ctx context.Context, db bun.IDB, publicationID string) error {
	return accountGrantProblem(externalapps.RequirePost(ctx, db, middleware.Actor(ctx), publicationID))
}

func accountGrantProblem(err error) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, externalapps.ErrAccountNotGranted):
		return newProblem(http.StatusForbidden, problemAccountNotGranted, externalapps.ErrAccountNotGranted.Error())
	default:
		return newProblem(http.StatusInternalServerError, problemAccountGrantsUnverified, "failed to validate external application account grants")
	}
}

func workspaceEditOrRead(edit bool) workspaceaccess.Level {
	if edit {
		return workspaceaccess.LevelEdit
	}
	return workspaceaccess.LevelRead
}

func workspaceReadAllowed(ctx context.Context, db bun.IDB, workspaceID, userID string) (bool, error) {
	decision, err := workspaceDecision(ctx, db, workspaceID, userID, workspaceaccess.LevelRead)
	return decision.Allowed, err
}

func workspaceEditAllowed(ctx context.Context, db bun.IDB, workspaceID, userID string) (bool, error) {
	decision, err := workspaceDecision(ctx, db, workspaceID, userID, workspaceaccess.LevelEdit)
	return decision.Allowed, err
}

func workspaceAdminAllowed(ctx context.Context, db bun.IDB, workspaceID, userID string) (bool, error) {
	decision, err := workspaceDecision(ctx, db, workspaceID, userID, workspaceaccess.LevelAdminister)
	return decision.Allowed, err
}

func organizationSSOAllowed(ctx context.Context, db bun.IDB, organizationID, userID string) (bool, error) {
	if strings.TrimSpace(middleware.GetWorkspaceID(ctx)) != "" {
		return false, nil
	}
	decision, err := identity.EvaluateOrganizationAccess(
		ctx, db, organizationID, userID, middleware.GetSessionID(ctx), middleware.GetTokenID(ctx),
	)
	if err != nil {
		return false, huma.Error500InternalServerError("failed to validate organization SSO access")
	}
	return decision.Allowed, nil
}

func requireOrganizationSSO(ctx context.Context, db bun.IDB, organizationID, userID string) error {
	if err := requireUnscopedOrganizationCredential(ctx); err != nil {
		return err
	}
	allowed, err := organizationSSOAllowed(ctx, db, organizationID, userID)
	if err != nil {
		return err
	}
	if !allowed {
		return huma.Error403Forbidden("organization SSO authentication is required")
	}
	return nil
}

func organizationMemberRecord(ctx context.Context, db bun.IDB, organizationID, userID string) (*models.OrganizationMember, error) {
	if err := requireOrganizationSSO(ctx, db, organizationID, userID); err != nil {
		return nil, err
	}
	var member models.OrganizationMember
	err := db.NewSelect().Model(&member).
		Where("organization_id = ? AND user_id = ?", organizationID, userID).
		Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, huma.Error403Forbidden("organization not accessible")
	}
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to validate organization access")
	}
	return &member, nil
}

func isOrganizationAdminRole(role string) bool {
	return role == models.OrganizationRoleOwner || role == models.OrganizationRoleAdmin
}

func requireOrganizationAdminAccess(ctx context.Context, db bun.IDB, organizationID, userID string) error {
	member, err := organizationMemberRecord(ctx, db, organizationID, userID)
	if err != nil {
		return err
	}
	if !isOrganizationAdminRole(member.Role) {
		return huma.Error403Forbidden("organization admin role required")
	}
	return nil
}

func canAdministerOrganization(ctx context.Context, db bun.IDB, organizationID, userID string) (bool, error) {
	allowed, err := organizationSSOAllowed(ctx, db, organizationID, userID)
	if err != nil || !allowed {
		return false, err
	}
	var member models.OrganizationMember
	err = db.NewSelect().Model(&member).
		Column("role").
		Where("organization_id = ? AND user_id = ?", organizationID, userID).
		Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, huma.Error500InternalServerError("failed to validate organization access")
	}
	return isOrganizationAdminRole(member.Role), nil
}
