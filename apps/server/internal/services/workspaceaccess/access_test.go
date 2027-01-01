package workspaceaccess

import (
	"context"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestAuthorizeCombinesCredentialPolicyMembershipAndLevel(t *testing.T) {
	ctx := context.Background()
	db := testdb.New(t)

	now := time.Now().UTC()
	user := models.User{ID: "user-1", Email: "user@example.com", PasswordHash: "hash", CreatedAt: now}
	organization := models.Organization{ID: "org-1", Name: "Org", CreatedByID: user.ID, CreatedAt: now, UpdatedAt: now}
	workspace := models.Workspace{ID: "workspace-1", OrganizationID: organization.ID, Name: "Workspace", CreatedAt: now}
	provider := models.IdentityProvider{ID: "provider-1", OrganizationID: organization.ID, Source: "database", Issuer: "https://idp.example.com", Name: "Company SSO", ClientID: "client", Scopes: "openid email", EmailClaim: "email", NameClaim: "name", IsActive: true, CreatedAt: now, UpdatedAt: now}
	session := models.UserSession{ID: "session-1", UserID: user.ID, ExpiresAt: now.Add(time.Hour), LastUsedAt: now, CreatedAt: now}
	for _, row := range []any{&user, &organization, &models.OrganizationMember{OrganizationID: organization.ID, UserID: user.ID, Role: models.OrganizationRoleMember, CreatedAt: now}, &workspace, &provider, &session} {
		_, err := db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}
	authorizer := NewAuthorizer(db)

	decision, err := authorizer.Authorize(ctx, workspace.ID, ActorFacts{UserID: user.ID, SessionID: session.ID}, LevelRead)
	require.NoError(t, err)
	require.False(t, decision.Allowed, "organization membership alone must not grant workspace content access")

	_, err = db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: workspace.ID, UserID: user.ID, Role: models.WorkspaceRoleViewer, Status: models.WorkspaceMemberStatusActive, CreatedAt: now}).Exec(ctx)
	require.NoError(t, err)
	decision, err = authorizer.Authorize(ctx, workspace.ID, ActorFacts{UserID: user.ID, SessionID: session.ID}, LevelRead)
	require.NoError(t, err)
	require.True(t, decision.Allowed)
	require.Equal(t, models.WorkspaceRoleViewer, decision.Role)
	decision, err = authorizer.Authorize(ctx, workspace.ID, ActorFacts{UserID: user.ID, SessionID: session.ID}, LevelEdit)
	require.NoError(t, err)
	require.False(t, decision.Allowed)

	_, err = db.NewUpdate().Model((*models.WorkspaceMember)(nil)).Set("role = ?", models.WorkspaceRoleEditor).Where("workspace_id = ? AND user_id = ?", workspace.ID, user.ID).Exec(ctx)
	require.NoError(t, err)
	decision, err = authorizer.Authorize(ctx, workspace.ID, ActorFacts{UserID: user.ID, CredentialWorkspaceID: "other-workspace"}, LevelEdit)
	require.NoError(t, err)
	require.False(t, decision.Allowed)
	decision, err = authorizer.Authorize(ctx, workspace.ID, ActorFacts{UserID: user.ID, SessionID: session.ID}, LevelEdit)
	require.NoError(t, err)
	require.True(t, decision.Allowed)

	_, err = db.NewInsert().Model(&models.OrganizationSSOPolicy{OrganizationID: organization.ID, Mode: models.OrganizationSSOModeRequired, ProviderIDs: `["provider-1"]`, AssuranceMaxAgeSeconds: 3600, PasswordLoginAllowed: false, APITokenMode: models.OrganizationSSOTokensScoped, MaxTokenLifetimeSeconds: 3600, RequireTokenReauth: true, UpdatedByUserID: user.ID, CreatedAt: now, UpdatedAt: now}).Exec(ctx)
	require.NoError(t, err)
	decision, err = authorizer.Authorize(ctx, workspace.ID, ActorFacts{UserID: user.ID, SessionID: session.ID}, LevelRead)
	require.NoError(t, err)
	require.False(t, decision.Allowed)
	_, err = db.NewInsert().Model(&models.SessionIdentityAssurance{SessionID: session.ID, ProviderID: provider.ID, UserID: user.ID, AuthTime: now, ExpiresAt: now.Add(time.Hour), AMR: `["mfa"]`, CreatedAt: now}).Exec(ctx)
	require.NoError(t, err)
	decision, err = authorizer.Authorize(ctx, workspace.ID, ActorFacts{UserID: user.ID, SessionID: session.ID}, LevelRead)
	require.NoError(t, err)
	require.True(t, decision.Allowed)

	_, err = db.NewUpdate().Model((*models.WorkspaceMember)(nil)).Set("role = ?", models.WorkspaceRoleAdmin).Where("workspace_id = ? AND user_id = ?", workspace.ID, user.ID).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewUpdate().Model((*models.WorkspaceMember)(nil)).Set("status = ?", models.WorkspaceMemberStatusInactive).Where("workspace_id = ? AND user_id = ?", workspace.ID, user.ID).Exec(ctx)
	require.NoError(t, err)
	decision, err = authorizer.Authorize(ctx, workspace.ID, ActorFacts{UserID: user.ID, SessionID: session.ID}, LevelAdminister)
	require.NoError(t, err)
	require.False(t, decision.Allowed, "an inactive admin must not retain administration access")
	decision, err = authorizer.Authorize(ctx, workspace.ID, ActorFacts{UserID: user.ID, SessionID: session.ID}, LevelRead)
	require.NoError(t, err)
	require.False(t, decision.Allowed)
}

func TestStoredWorkChecksCurrentOrganizationPolicy(t *testing.T) {
	t.Parallel()
	ctx, db := t.Context(), testdb.New(t)
	now := time.Now().UTC()
	for _, row := range []any{
		&models.User{ID: "owner", Email: "owner@example.test"},
		&models.Organization{ID: "org", Name: "Org", CreatedByID: "owner"},
		&models.Workspace{ID: "ws", OrganizationID: "org", Name: "Studio"},
		&models.WorkspaceMember{WorkspaceID: "ws", UserID: "owner", Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive},
		&models.IdentityProvider{ID: "provider", OrganizationID: "org", Source: "database", Issuer: "https://idp.example.test", Name: "Company", ClientID: "client", Scopes: "openid email", EmailClaim: "email", NameClaim: "name", IsActive: true},
		&models.OrganizationSSOPolicy{OrganizationID: "org", Mode: models.OrganizationSSOModeRequired, ProviderIDs: `["provider"]`, AssuranceMaxAgeSeconds: 3600, APITokenMode: models.OrganizationSSOTokensScoped, MaxTokenLifetimeSeconds: 3600, UpdatedByUserID: "owner"},
	} {
		_, err := db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}
	auth := NewAuthorizer(db)
	evidence := StoredAuthority{UserID: "owner", WorkspaceID: "ws", OrganizationID: "org", IdentityProviderID: "provider", AssuredAt: now.AddDate(0, -2, 0)}
	check := func(t *testing.T, authority StoredAuthority, want bool) {
		t.Helper()
		d, err := auth.AuthorizeStored(ctx, authority, LevelAdminister)
		require.NoError(t, err)
		require.Equal(t, want, d.Allowed, d.Reason)
	}
	check(t, evidence, true)
	t.Run("policy now requires SSO", func(t *testing.T) {
		password := evidence
		password.IdentityProviderID = ""
		check(t, password, true)
	})
	t.Run("provider disabled", func(t *testing.T) {
		_, err := db.ExecContext(ctx, "UPDATE identity_providers SET is_active=false WHERE id='provider'")
		require.NoError(t, err)
		check(t, evidence, true)
		token := evidence
		token.Credential = &ActorFacts{UserID: "owner", ClientID: "cli", Scope: "cli"}
		check(t, token, true)
		_, err = db.ExecContext(ctx, "UPDATE organization_sso_policies SET api_token_mode='deny'")
		require.NoError(t, err)
		check(t, token, false)
		check(t, evidence, true)
	})
}
