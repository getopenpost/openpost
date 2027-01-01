package cli_auth

import (
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/apitokens"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/services/workspaceaccess/authoritytest"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func TestExpireIfNeededDoesNotOverwriteAConcurrentApproval(t *testing.T) {
	db := newCLIAuthServiceTestDB(t)
	now := time.Now().UTC()
	stored := &models.CLIAuthSession{
		ID: "approved-session", DeviceCodeHash: strings.Repeat("a", 64),
		UserCodeHash: strings.Repeat("b", 64), ClientName: "OpenPost CLI",
		RequestedScopes: apitokens.ScopeCLI, Status: statusApproved,
		IntervalSeconds: DefaultInterval, ExpiresAt: now.Add(-time.Minute), CreatedAt: now.Add(-time.Hour),
	}
	_, err := db.NewInsert().Model(stored).Exec(t.Context())
	require.NoError(t, err)
	stale := *stored
	stale.Status = statusPending

	service := NewService(db, apitokens.NewService(db))
	err = service.expireIfNeeded(t.Context(), &stale, now)
	require.ErrorIs(t, err, ErrAlreadyUsed)
	require.Equal(t, statusApproved, stale.Status)
	status, err := service.sessionStatus(t.Context(), stored.ID)
	require.NoError(t, err)
	require.Equal(t, statusApproved, status)
}

func newCLIAuthServiceTestDB(t *testing.T) *bun.DB {
	t.Helper()
	return testdb.New(t)
}

func TestCLIPollRechecksApproval(t *testing.T) {
	t.Parallel()
	for name, change := range map[string]string{
		"token policy":      "UPDATE organization_sso_policies SET api_token_mode='deny'",
		"provider disabled": "UPDATE identity_providers SET is_active=false",
		"lifetime reduced":  "UPDATE organization_sso_policies SET max_token_lifetime_seconds=300",
		"live approval":     "",
	} {
		t.Run(name, func(t *testing.T) {
			ctx, db := t.Context(), newCLIAuthServiceTestDB(t)
			now := time.Now().UTC()
			for _, row := range []any{
				&models.User{ID: "user", Email: "cli@example.test"},
				&models.Organization{ID: "org", Name: "Studio", CreatedByID: "user"},
				&models.Workspace{ID: "ws", OrganizationID: "org", Name: "Workspace"},
				&models.WorkspaceMember{WorkspaceID: "ws", UserID: "user", Role: models.WorkspaceRoleAdmin},
				&models.UserSession{ID: "session", UserID: "user", ExpiresAt: now.Add(time.Hour)},
			} {
				_, err := db.NewInsert().Model(row).Exec(ctx)
				require.NoError(t, err)
			}
			authoritytest.RequireSSO(t, db, "org", "user")
			_, err := db.NewInsert().Model(&models.SessionIdentityAssurance{SessionID: "session", ProviderID: "provider", UserID: "user", AuthTime: now, ExpiresAt: now.Add(time.Hour), AMR: `["mfa"]`}).Exec(ctx)
			require.NoError(t, err)
			s := NewService(db, apitokens.NewService(db))
			started, err := s.StartSession(ctx, StartInput{RequestedScopes: apitokens.ScopeCLI})
			require.NoError(t, err)
			actor := workspaceaccess.ActorFacts{UserID: "user", SessionID: "session"}
			require.NoError(t, s.ApproveSessionWithOptions(ctx, actor, started.UserCode, "", "", ApprovalOptions{WorkspaceID: "ws", OrganizationID: "org", IdentityProviderID: "provider", AssuredAt: now, TokenExpiresAt: now.Add(30 * time.Minute)}))
			if change != "" {
				_, err := db.ExecContext(ctx, change)
				require.NoError(t, err)
			}
			result, err := s.PollSession(ctx, started.DeviceCode)
			if change == "" {
				require.NoError(t, err)
				require.NotEmpty(t, result.Token)
				return
			}
			require.ErrorIs(t, err, ErrWorkspaceAccess)
			n, err := db.NewSelect().Model((*models.APIToken)(nil)).Count(ctx)
			require.NoError(t, err)
			require.Zero(t, n)
			status, err := s.sessionStatus(ctx, started.Model.ID)
			require.NoError(t, err)
			require.Equal(t, statusExpired, status)
		})
	}
}
