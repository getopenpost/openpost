package externalapps

import (
	"context"
	"errors"
	"strings"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

// ErrAccountNotGranted means the installation was not granted every social
// account a request touches.
var ErrAccountNotGranted = errors.New("external application is not granted every social account")

// GrantedAccountIDs returns which of accountIDs the installation may use in
// the workspace. Grants are the account snapshot approved at consent; a
// missing or revoked workspace grant grants none. Every REST and MCP path that
// lists, reads or changes accounts or posts for an installation uses this.
func GrantedAccountIDs(ctx context.Context, db bun.IDB, installationID, workspaceID string, accountIDs []string) (map[string]struct{}, error) {
	granted := map[string]struct{}{}
	installationID = strings.TrimSpace(installationID)
	workspaceID = strings.TrimSpace(workspaceID)
	if installationID == "" || workspaceID == "" || len(accountIDs) == 0 {
		return granted, nil
	}
	active, err := db.NewSelect().Model((*models.ExternalAppWorkspaceGrant)(nil)).
		Where("installation_id = ? AND workspace_id = ? AND revoked_at IS NULL", installationID, workspaceID).
		Exists(ctx)
	if err != nil || !active {
		return granted, err
	}
	var ids []string
	if err := db.NewSelect().Model((*models.ExternalAppAccountGrant)(nil)).
		Column("social_account_id").
		Where("installation_id = ? AND workspace_id = ?", installationID, workspaceID).
		Where("social_account_id IN (?)", bun.List(accountIDs)).
		Scan(ctx, &ids); err != nil {
		return nil, err
	}
	for _, id := range ids {
		granted[id] = struct{}{}
	}
	return granted, nil
}

// RequireAccounts returns ErrAccountNotGranted unless the installation may
// use every listed account in the workspace.
func RequireAccounts(ctx context.Context, db bun.IDB, installationID, workspaceID string, accountIDs []string) error {
	granted, err := GrantedAccountIDs(ctx, db, installationID, workspaceID, accountIDs)
	if err != nil {
		return err
	}
	for _, id := range accountIDs {
		if _, ok := granted[id]; !ok {
			return ErrAccountNotGranted
		}
	}
	return nil
}

// AuthorizeAccountJob rechecks the submitting credential and the specific
// account immediately before an asynchronous action starts.
func AuthorizeAccountJob(ctx context.Context, db bun.IDB, authority workspaceaccess.StoredAuthority, userID, workspaceID, accountID string, level workspaceaccess.Level) (bool, error) {
	auth := workspaceaccess.NewAuthorizer(db)
	if authority != (workspaceaccess.StoredAuthority{}) && (userID != authority.UserID || workspaceID != authority.WorkspaceID) {
		return false, nil
	}
	if authority.Credential == nil {
		// Older jobs and internal commands still require the current role,
		// plan and organization policy even when no session was recorded.
		decision, err := auth.Authorize(ctx, workspaceID, workspaceaccess.LegacyActor(userID), level)
		return decision.Allowed, err
	}
	actor, decision, err := auth.Restore(ctx, authority, level)
	if err != nil || !decision.Allowed || actor.ExternalInstallationID == "" {
		return decision.Allowed, err
	}
	err = RequireAccounts(ctx, db, actor.ExternalInstallationID, workspaceID, []string{accountID})
	if errors.Is(err, ErrAccountNotGranted) {
		return false, nil
	}
	return err == nil, err
}
