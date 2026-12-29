package handlers

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/config"
	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/publicprofiles"
	"github.com/openpost/backend/internal/services/identity"
	"github.com/openpost/backend/internal/services/medialifecycle"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

var (
	errEvaluateWorkspaceReadAccess = errors.New("evaluate workspace read access")
	errInspectWorkspaceSSOIdentity = errors.New("inspect workspace SSO identity")
	errValidateSettingsReadAccess  = errors.New("validate workspace settings access")
)

type appReadModel struct {
	db            bun.IDB
	accountPolicy AccountPolicy
	identity      *identity.Service
}

type workspaceSettingsRead struct {
	Name                string
	AvatarURL           string
	Color               string
	Timezone            string
	WeekStart           int
	MediaCleanupDays    int
	RandomDelayMinutes  int
	SlotStartHour       int
	SlotEndHour         int
	SlotIntervalMinutes int
	RequireClientReview bool
	ApproverReviewOnly  bool
	AllowReviewLinks    bool
}

func (r appReadModel) user(ctx context.Context, userID string) (*models.User, error) {
	user := new(models.User)
	if err := database.SelectPrepared(ctx, r.db, user, "id = $1", userID); err != nil {
		return nil, err
	}
	return user, nil
}

func (r appReadModel) userProfile(ctx context.Context, userID string) (*UserProfile, error) {
	user, err := r.user(ctx, userID)
	if err != nil {
		return nil, err
	}
	return r.profileForUser(ctx, user), nil
}

func (r appReadModel) userProfileFromModel(user *models.User) *UserProfile {
	hasPassword := strings.TrimSpace(user.PasswordHash) != ""
	return &UserProfile{
		ID:                         user.ID,
		Email:                      user.Email,
		Username:                   user.Username,
		DisplayName:                user.DisplayName,
		AvatarURL:                  user.AvatarURL,
		PublicProfileEnabled:       user.PublicProfile,
		PublicProfileVisibleFields: publicprofiles.Parse(user.PublicProfileVisibilityJSON).Fields(),
		ComposerExperience:         normalizedComposerExperience(user.ComposerExperience),
		IsAdmin:                    user.IsAdmin,
		IsCloudOwner:               user.IsAdmin && r.accountPolicy.OwnerUserID != "" && user.ID == r.accountPolicy.OwnerUserID,
		HasPassword:                hasPassword,
		PasswordUsable:             hasPassword,
		TermsVersion:               user.TermsVersion,
		PrivacyVersion:             user.PrivacyVersion,
		LegalAcceptedAt:            user.LegalAcceptedAt,
		EmailVerified:              !user.EmailVerifiedAt.IsZero(),
		LegalAcceptanceRequired: r.accountPolicy.Required &&
			(user.LegalAcceptedAt.IsZero() ||
				user.TermsVersion != r.accountPolicy.TermsVersion ||
				user.PrivacyVersion != r.accountPolicy.PrivacyVersion),
		CreatedAt: user.CreatedAt,
	}
}

func (r appReadModel) profileForUser(ctx context.Context, user *models.User) *UserProfile {
	profile := r.userProfileFromModel(user)
	if r.identity == nil {
		return profile
	}
	passwordAllowed, err := r.identity.PasswordCredentialAllowed(ctx, user.ID)
	if err != nil {
		profile.PasswordUsable = false
	} else {
		profile.PasswordUsable = profile.HasPassword && passwordAllowed
	}
	managed, organizationName, err := r.identity.ManagedUserState(ctx, user.ID)
	if err == nil {
		profile.IsManaged = managed
		profile.ManagedOrganizationName = organizationName
	}
	return profile
}

// linkedIdentityProviders returns the set of required SSO providers the account
// already signs in with, in a single query.
func (r appReadModel) linkedIdentityProviders(ctx context.Context, userID string, providerIDs []string) (map[string]bool, error) {
	linked := make(map[string]bool, len(providerIDs))
	if len(providerIDs) == 0 {
		return linked, nil
	}
	var found []string
	err := r.db.NewSelect().Model((*models.UserIdentity)(nil)).
		ColumnExpr("DISTINCT provider_id").
		Where("user_id = ? AND provider_id IN (?)", userID, bun.List(providerIDs)).
		Scan(ctx, &found)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", errInspectWorkspaceSSOIdentity, err)
	}
	for _, providerID := range found {
		linked[providerID] = true
	}
	return linked, nil
}

type workspaceListRow struct {
	ID               string    `bun:"id"`
	OrganizationID   string    `bun:"organization_id"`
	OrganizationName string    `bun:"organization_name"`
	Name             string    `bun:"name"`
	AvatarURL        string    `bun:"avatar_url"`
	Color            string    `bun:"color"`
	Role             string    `bun:"role"`
	OrganizationRole string    `bun:"organization_role"`
	CreatedAt        time.Time `bun:"created_at"`
}

func (r appReadModel) workspaces(ctx context.Context, userID string) ([]WorkspaceResponse, error) {
	rows, err := r.loadWorkspaceRows(ctx, userID)
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return []WorkspaceResponse{}, nil
	}

	workspaceIDs := make([]string, len(rows))
	for i, workspace := range rows {
		workspaceIDs[i] = workspace.ID
	}
	// LevelReview is what every member holds, review-only approvers included,
	// so a confined client still sees the workspace it reviews in.
	decisions, err := workspaceDecisions(ctx, r.db, workspaceIDs, userID, workspaceaccess.LevelReview)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", errEvaluateWorkspaceReadAccess, err)
	}

	hasToken := middleware.GetTokenID(ctx) != ""
	visibleRows, visibleIDs, ssoProviderIDs := filterVisibleWorkspaceRows(rows, decisions, hasToken)

	planMissingByWorkspace, err := workspaceaccess.PlanMissingByWorkspace(ctx, r.db, visibleIDs)
	if err != nil {
		return nil, err
	}
	linkedProviders, err := r.linkedIdentityProviders(ctx, userID, ssoProviderIDs)
	if err != nil {
		return nil, err
	}

	workspaces := make([]WorkspaceResponse, 0, len(visibleRows))
	for _, workspace := range visibleRows {
		decision := decisions[workspace.ID]
		workspaces = append(workspaces, buildWorkspaceResponse(workspace, decision, planMissingByWorkspace[workspace.ID], linkedProviders))
	}
	return workspaces, nil
}

func (r appReadModel) loadWorkspaceRows(ctx context.Context, userID string) ([]workspaceListRow, error) {
	var rows []workspaceListRow
	query := r.db.NewSelect().
		TableExpr("workspaces AS w").
		ColumnExpr("w.id, w.organization_id, w.name, w.avatar_url, w.color, w.created_at, wm.role").
		ColumnExpr("COALESCE(o.name, '') AS organization_name").
		ColumnExpr("COALESCE(om.role, ?) AS organization_role", models.OrganizationRoleMember).
		Join("JOIN workspace_members AS wm ON wm.workspace_id = w.id").
		Join("LEFT JOIN organizations AS o ON o.id = w.organization_id").
		Join("LEFT JOIN organization_members AS om ON om.organization_id = w.organization_id AND om.user_id = wm.user_id").
		Where("wm.user_id = ? AND wm.status = ?", userID, models.WorkspaceMemberStatusActive)
	if workspaceID := middleware.GetWorkspaceID(ctx); workspaceID != "" {
		query = query.Where("w.id = ?", workspaceID)
	}
	if err := query.Order("organization_name ASC", "w.name ASC").Scan(ctx, &rows); err != nil {
		return nil, err
	}
	return rows, nil
}

func filterVisibleWorkspaceRows(
	rows []workspaceListRow,
	decisions map[string]workspaceaccess.Decision,
	hasToken bool,
) ([]workspaceListRow, []string, []string) {
	visibleRows := make([]workspaceListRow, 0, len(rows))
	visibleIDs := make([]string, 0, len(rows))
	var ssoProviderIDs []string
	seenProviders := map[string]struct{}{}
	for _, workspace := range rows {
		decision := decisions[workspace.ID]
		if hasToken && !decision.Allowed {
			continue
		}
		visibleRows = append(visibleRows, workspace)
		visibleIDs = append(visibleIDs, workspace.ID)
		if decision.SSORequired && decision.ProviderID != "" {
			if _, ok := seenProviders[decision.ProviderID]; !ok {
				seenProviders[decision.ProviderID] = struct{}{}
				ssoProviderIDs = append(ssoProviderIDs, decision.ProviderID)
			}
		}
	}
	return visibleRows, visibleIDs, ssoProviderIDs
}

func buildWorkspaceResponse(
	workspace workspaceListRow,
	decision workspaceaccess.Decision,
	planMissing bool,
	linkedProviders map[string]bool,
) WorkspaceResponse {
	identityLinked := !decision.SSORequired || decision.ProviderID == "" || linkedProviders[decision.ProviderID]
	return WorkspaceResponse{
		WorkspaceID:          workspace.ID,
		OrganizationID:       workspace.OrganizationID,
		OrganizationName:     workspace.OrganizationName,
		WorkspaceName:        workspace.Name,
		AvatarURL:            workspace.AvatarURL,
		Color:                normalizedWorkspaceColor(workspace.Color),
		WorkspaceCreatedAt:   workspace.CreatedAt.Format(time.RFC3339),
		Role:                 workspace.Role,
		OrganizationRole:     workspace.OrganizationRole,
		CanEdit:              decision.Allowed && (workspace.Role == models.WorkspaceRoleAdmin || workspace.Role == models.WorkspaceRoleEditor),
		CanConnect:           decision.Allowed && !decision.ReviewOnly && workspaceaccess.RoleMeetsLevel(workspace.Role, workspaceaccess.LevelConnect),
		ReviewOnlyAccess:     decision.ReviewOnly,
		ClientReviewsEnabled: config.ClientReviewsEnabled(),
		CanApprove:           decision.Allowed && workspaceaccess.RoleMeetsLevel(workspace.Role, workspaceaccess.LevelApprove),
		PlanRequired:         planMissing,
		SSORequired:          decision.SSORequired,
		SSOAuthenticated:     decision.Allowed,
		SSOProviderID:        decision.ProviderID,
		SSOProviderName:      decision.ProviderName,
		SSOIdentityLinked:    identityLinked,
	}
}

func (r appReadModel) workspaceSettings(
	ctx context.Context,
	workspaceID string,
	userID string,
) (workspaceSettingsRead, bool, error) {
	// Review-only clients read these too: the name, colour, timezone and
	// posting hours are what the review screens are drawn with.
	decision, err := workspaceDecision(ctx, r.db, workspaceID, userID, workspaceaccess.LevelReview)
	allowed := decision.Allowed
	if err != nil {
		return workspaceSettingsRead{}, false, fmt.Errorf("%w: %v", errValidateSettingsReadAccess, err)
	}
	if !allowed {
		return workspaceSettingsRead{}, false, nil
	}

	var workspace models.Workspace
	if err := r.db.NewSelect().Model(&workspace).Where("id = ?", workspaceID).Scan(ctx); err != nil {
		return workspaceSettingsRead{}, true, err
	}
	return workspaceSettingsRead{
		Name:                workspace.Name,
		AvatarURL:           workspace.AvatarURL,
		Color:               normalizedWorkspaceColor(workspace.Color),
		Timezone:            workspace.Timezone,
		WeekStart:           workspace.WeekStart,
		MediaCleanupDays:    medialifecycle.TemporaryIdleDays,
		RandomDelayMinutes:  workspace.RandomDelayMinutes,
		SlotStartHour:       workspace.SlotStartHour,
		SlotEndHour:         workspace.SlotEndHour,
		SlotIntervalMinutes: workspace.SlotIntervalMinutes,
		RequireClientReview: workspace.RequireClientReview,
		ApproverReviewOnly:  workspace.ApproverReviewOnly,
		AllowReviewLinks:    workspace.AllowReviewLinks,
	}, true, nil
}
