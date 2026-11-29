package handlers

import (
	"context"
	"net/http"
	"strings"

	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

func workspaceActor(ctx context.Context, userID string) workspaceaccess.ActorFacts {
	return workspaceaccess.ActorFacts{
		UserID:                 userID,
		SessionID:              middleware.GetSessionID(ctx),
		TokenID:                middleware.GetTokenID(ctx),
		ClientID:               middleware.GetClientID(ctx),
		CredentialWorkspaceID:  middleware.GetWorkspaceID(ctx),
		ExternalInstallationID: middleware.GetInstallationID(ctx),
	}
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

// workspaceLevelDenials explains, per level, what the caller lacks.
var workspaceLevelDenials = map[workspaceaccess.Level]string{
	workspaceaccess.LevelRead:       errWorkspaceAccessDenied,
	workspaceaccess.LevelEdit:       "this action needs edit access to this workspace",
	workspaceaccess.LevelAdminister: "this action needs admin access to this workspace",
	workspaceaccess.LevelConnect:    "your workspace role cannot connect accounts",
	workspaceaccess.LevelApprove:    "your workspace role cannot approve posts",
}

// requireWorkspaceLevel is the one REST and MCP workspace access check. It
// returns a problem with a stable code: workspace_id_required (400),
// workspace_access_denied when the caller cannot read the workspace (403),
// workspace_role_required when it can read but lacks the level (403), or
// workspace_access_unverified when the check itself failed (500).
func requireWorkspaceLevel(ctx context.Context, db bun.IDB, workspaceID, userID string, level workspaceaccess.Level) error {
	workspaceID = strings.TrimSpace(workspaceID)
	if workspaceID == "" {
		return newProblem(http.StatusBadRequest, problemWorkspaceIDRequired, errWorkspaceIDRequired)
	}
	decision, err := workspaceDecision(ctx, db, workspaceID, userID, level)
	if err != nil {
		return newProblem(http.StatusInternalServerError, problemWorkspaceAccessUnverified, errValidateWorkspaceAccess)
	}
	if decision.Allowed {
		return nil
	}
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

func workspaceRole(ctx context.Context, db bun.IDB, workspaceID, userID string) (string, bool, error) {
	decision, err := workspaceDecision(ctx, db, workspaceID, userID, workspaceaccess.LevelRead)
	if err != nil || !decision.Allowed {
		return "", false, err
	}
	return decision.Role, true, nil
}
