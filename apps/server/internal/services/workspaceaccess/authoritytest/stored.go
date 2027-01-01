// Package authoritytest exercises the same access changes at each job boundary.
package authoritytest

import (
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/apitokens"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type Change struct {
	name, source, statement string
	Allowed                 bool
}

// StoredWork changes access only after the operation has been accepted.
func StoredWork(t *testing.T, run func(*testing.T, Change)) {
	t.Helper()
	for _, change := range []Change{
		{"sign out", "browser", "UPDATE user_sessions SET revoked_at=now() WHERE id='work-session'", true},
		{"membership removed", "browser", "UPDATE workspace_members SET status='inactive' WHERE user_id=? AND workspace_id=?", false},
		{"personal token revoked", "personal", "UPDATE api_tokens SET revoked_at=now() WHERE id='work-token'", true},
		{"app token expired", "app", "UPDATE api_tokens SET expires_at=now()-interval '1 minute' WHERE id='work-token'", true},
		{"sponsor demoted", "app", "UPDATE workspace_members SET role='editor' WHERE user_id=? AND workspace_id=?", false},
		{"workspace grant revoked", "app", "UPDATE external_app_workspace_grants SET revoked_at=now() WHERE installation_id='work-install'", false},
		{"application revoked", "app", "UPDATE external_applications SET revoked_at=now() WHERE id='work-app'", false},
		{"app scope removed", "app", "UPDATE external_applications SET allowed_scopes='mcp:read' WHERE id='work-app'", false},
		{"installation scope removed", "app", "UPDATE external_app_installations SET scopes='mcp:read' WHERE id='work-install'", false},
		{"installation revoked", "app", "UPDATE external_app_installations SET revoked_at=now() WHERE id='work-install'", false},
	} {
		t.Run(change.name, func(t *testing.T) { run(t, change) })
	}
}

// Submitter seeds a live credential for the fixture's existing administrator.
func (c Change) Submitter(t *testing.T, db *bun.DB, userID, workspaceID, accountID string) (workspaceaccess.ActorFacts, func()) {
	t.Helper()
	apply := func() {
		t.Helper()
		var args []any
		if strings.Contains(c.statement, "?") {
			args = []any{userID, workspaceID}
		}
		result, err := db.ExecContext(t.Context(), c.statement, args...)
		require.NoError(t, err)
		n, err := result.RowsAffected()
		require.NoError(t, err)
		require.EqualValues(t, 1, n)
	}
	insert := func(row any) {
		t.Helper()
		_, err := db.NewInsert().Model(row).Exec(t.Context())
		require.NoError(t, err)
	}
	expires := time.Now().UTC().Add(time.Hour)
	if c.source == "browser" {
		insert(&models.UserSession{ID: "work-session", UserID: userID, ExpiresAt: expires})
		return workspaceaccess.ActorFacts{UserID: userID, SessionID: "work-session"}, apply
	}
	actor := workspaceaccess.ActorFacts{UserID: userID, TokenID: "work-token", ClientID: "work-app", Scope: apitokens.ScopeMCP}
	if c.source == "app" {
		actor.ExternalInstallationID = "work-install"
		actor.DelegatedScopes = apitokens.MCPDelegatedScopes(actor.Scope)
		var org string
		require.NoError(t, db.NewSelect().Table("workspaces").ColumnExpr("COALESCE(organization_id,'')").Where("id=?", workspaceID).Scan(t.Context(), &org))
		insert(&models.ExternalApplication{ID: actor.ClientID, ClientID: "work-client", Name: "Studio", ClientType: "public", AllowedScopes: actor.Scope})
		insert(&models.ExternalAppInstallation{ID: actor.ExternalInstallationID, ApplicationID: actor.ClientID, SponsorUserID: userID, Scopes: actor.Scope, TokenFamilyID: "work-family"})
		insert(&models.ExternalAppWorkspaceGrant{InstallationID: actor.ExternalInstallationID, WorkspaceID: workspaceID, OrganizationID: org})
		if accountID != "" {
			insert(&models.ExternalAppAccountGrant{InstallationID: actor.ExternalInstallationID, WorkspaceID: workspaceID, SocialAccountID: accountID})
		}
	}
	insert(&models.APIToken{ID: actor.TokenID, Name: "Work", TokenHash: "work-token-hash", UserID: userID, ClientID: actor.ClientID, Scope: actor.Scope, InstallationID: actor.ExternalInstallationID, ExpiresAt: expires})
	return actor, apply
}

// RequireSSO enables a live provider on the fixture's organization.
func RequireSSO(t *testing.T, db *bun.DB, organizationID, userID string) {
	t.Helper()
	for _, row := range []any{
		&models.IdentityProvider{ID: "provider", OrganizationID: organizationID, Source: "database", Issuer: "https://idp.example.test", Name: "Company", ClientID: "client", Scopes: "openid email", EmailClaim: "email", NameClaim: "name", IsActive: true},
		&models.OrganizationSSOPolicy{OrganizationID: organizationID, Mode: models.OrganizationSSOModeRequired, ProviderIDs: `["provider"]`, AssuranceMaxAgeSeconds: 3600, APITokenMode: models.OrganizationSSOTokensScoped, MaxTokenLifetimeSeconds: 3600, UpdatedByUserID: userID},
	} {
		_, err := db.NewInsert().Model(row).Exec(t.Context())
		require.NoError(t, err)
	}
}
