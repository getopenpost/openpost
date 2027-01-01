package apitokens

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type blockLastUsedUpdateHook struct {
	started chan struct{}
	release chan struct{}
	once    sync.Once
}

func newBlockLastUsedUpdateHook() *blockLastUsedUpdateHook {
	return &blockLastUsedUpdateHook{
		started: make(chan struct{}),
		release: make(chan struct{}),
	}
}

func (hook *blockLastUsedUpdateHook) BeforeQuery(ctx context.Context, event *bun.QueryEvent) context.Context {
	if event.Operation() != "UPDATE" || !strings.Contains(event.Query, "last_used_at") {
		return ctx
	}
	hook.once.Do(func() { close(hook.started) })
	select {
	case <-hook.release:
	case <-ctx.Done():
	}
	return ctx
}

func (*blockLastUsedUpdateHook) AfterQuery(context.Context, *bun.QueryEvent) {}

func TestGenerateTokenStoresHashOnlyAndDefaultExpiry(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	db := testdb.New(t)
	seedServiceUser(ctx, t, db)

	service := NewService(db)
	generated, err := service.GenerateTokenWithOptions(ctx, "user-1", "Laptop", "", GenerateOptions{
		WorkspaceID: "ws-1",
		Audience:    "https://app.openpost.test/mcp",
		ClientID:    "desktop-client",
	})
	require.NoError(t, err)
	require.NotEmpty(t, generated.Token)

	parts := strings.SplitN(generated.Token, "_", 4)
	require.Len(t, parts, 4)
	require.Equal(t, "op", parts[0])
	require.Equal(t, "cli", parts[1])
	require.Len(t, parts[2], 8)
	require.Len(t, parts[3], 43)

	digest := sha256.Sum256([]byte(parts[3]))
	wantHash := hex.EncodeToString(digest[:])
	require.Equal(t, wantHash[:8], parts[2], "token prefix must be the leading digest bytes")

	var persisted models.APIToken
	require.NoError(t, db.NewSelect().Model(&persisted).Where("id = ?", generated.Model.ID).Scan(ctx))
	require.Equal(t, wantHash, persisted.TokenHash, "stored hash must be the SHA-256 digest of the raw secret")
	require.Equal(t, wantHash[:8], persisted.TokenPrefix)
	require.NotContains(t, persisted.TokenHash, parts[3], "stored hash must never contain the raw secret")
	require.Equal(t, "cli:full", persisted.Scope)
	require.Equal(t, "ws-1", persisted.WorkspaceID)
	require.Equal(t, "desktop-client", persisted.ClientID)
	require.WithinDuration(t, time.Now().UTC().Add(90*24*time.Hour), persisted.ExpiresAt, 5*time.Second)
}

func TestGenerateTokenRejectsUnsafeLifetimesAndUnboundExternalScope(t *testing.T) {
	t.Parallel()

	now := time.Now().UTC()
	svc := NewService(nil)
	for _, tc := range []struct {
		name, scope string
		expiry      *time.Time
		want        error
	}{
		{"zero expiry without opt-in", "cli:full", new(time.Time{}), ErrInvalidExpiry},
		{"past expiry", "cli:full", new(now.Add(-time.Minute)), ErrInvalidExpiry},
		{"expiry beyond maximum", "cli:full", new(now.Add(366 * 24 * time.Hour)), ErrInvalidExpiry},
		{"external scope without installation", ScopeExternalApp, nil, ErrInvalidScope},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := svc.GenerateToken(t.Context(), "user-1", "CI", tc.scope, tc.expiry)
			require.ErrorIs(t, err, tc.want)
		})
	}
}

func TestGenerateTokenNeverExpiresOnlyWhenRequestedAndStaysRevocable(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	db := testdb.New(t)
	seedServiceUser(ctx, t, db)
	service := NewService(db)

	generated, err := service.GenerateTokenWithOptions(ctx, "user-1", "Home server", ScopeAPIRead, GenerateOptions{
		NeverExpires: true,
	})
	require.NoError(t, err)
	require.True(t, generated.Model.ExpiresAt.IsZero())

	nullExpiry, err := db.NewSelect().Model((*models.APIToken)(nil)).
		Where("id = ? AND expires_at IS NULL", generated.Model.ID).Count(ctx)
	require.NoError(t, err)
	require.EqualValues(t, 1, nullExpiry, "a never-expiring token must be stored without an expiry")

	principal, err := service.ValidateToken(ctx, generated.Token)
	require.NoError(t, err)
	require.Equal(t, generated.Model.ID, principal.TokenID)
	var used models.APIToken
	require.NoError(t, db.NewSelect().Model(&used).Where("id = ?", generated.Model.ID).Scan(ctx))
	require.False(t, used.LastUsedAt.IsZero(), "authentication must record use of a token without an expiry")

	require.NoError(t, service.RevokeToken(ctx, "user-1", generated.Model.ID))
	_, err = service.ValidateToken(ctx, generated.Token)
	require.ErrorIs(t, err, ErrRevokedToken)

	dated := time.Now().UTC().Add(time.Hour)
	_, err = service.GenerateTokenWithOptions(ctx, "user-1", "Ambiguous", ScopeAPIRead, GenerateOptions{
		ExpiresAt:    &dated,
		NeverExpires: true,
	})
	require.ErrorIs(t, err, ErrInvalidExpiry)
}

func TestGenerateTokenAcceptsMaximumLifetimeWithClientClockSkew(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	db := testdb.New(t)
	seedServiceUser(ctx, t, db)

	// The UI's "1 year" preset is exactly 365 days computed against the
	// client's clock. A client slightly ahead of the server must not be
	// rejected for requesting the documented maximum.
	skewed := time.Now().UTC().Add(MaximumExpiration + time.Minute)
	generated, err := NewService(db).GenerateToken(ctx, "user-1", "CI", DefaultScope, &skewed)
	require.NoError(t, err)
	require.WithinDuration(t, skewed, generated.Model.ExpiresAt, time.Second)
}

func TestValidateTokenRejectsInvalidExpiredAndRevokedTokens(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	db := testdb.New(t)
	seedServiceUser(ctx, t, db)

	service := NewService(db)
	expired, err := service.GenerateToken(ctx, "user-1", "Expired", "", nil)
	require.NoError(t, err)
	_, err = db.NewUpdate().Model((*models.APIToken)(nil)).Set("expires_at = ?", time.Now().UTC().Add(-time.Minute)).Where("id = ?", expired.Model.ID).Exec(ctx)
	require.NoError(t, err)
	_, err = service.ValidateToken(ctx, expired.Token)
	require.ErrorIs(t, err, ErrExpiredToken)

	active, err := service.GenerateToken(ctx, "user-1", "Revoked", "", nil)
	require.NoError(t, err)
	require.NoError(t, service.RevokeToken(ctx, "user-1", active.Model.ID))
	_, err = service.ValidateToken(ctx, active.Token)
	require.ErrorIs(t, err, ErrRevokedToken)

	_, err = service.ValidateToken(ctx, "op_cli_12345678_not-the-secret")
	require.ErrorIs(t, err, ErrInvalidToken)
}

func TestValidateTokenCannotReturnPrincipalAfterConcurrentRevocation(t *testing.T) {
	db := testdb.New(t)
	ctx := t.Context()
	seedServiceUser(ctx, t, db)

	service := NewService(db)
	generated, err := service.GenerateToken(ctx, "user-1", "Race", ScopeAPIRead, nil)
	require.NoError(t, err)

	hook := newBlockLastUsedUpdateHook()
	db.AddQueryHook(hook)
	type validationResult struct {
		principal *Principal
		err       error
	}
	validated := make(chan validationResult, 1)
	go func() {
		principal, validateErr := service.ValidateToken(ctx, generated.Token)
		validated <- validationResult{principal: principal, err: validateErr}
	}()

	select {
	case <-hook.started:
	case <-time.After(5 * time.Second):
		t.Fatal("validation did not reach its final active-token fence")
	}
	require.NoError(t, service.RevokeToken(ctx, "user-1", generated.Model.ID))
	close(hook.release)

	select {
	case result := <-validated:
		require.Nil(t, result.principal)
		require.ErrorIs(t, result.err, ErrInvalidToken)
	case <-time.After(5 * time.Second):
		t.Fatal("validation did not finish after revocation")
	}

	var stored models.APIToken
	require.NoError(t, db.NewSelect().Model(&stored).Where("id = ?", generated.Model.ID).Scan(ctx))
	require.False(t, stored.RevokedAt.IsZero())
	require.True(t, stored.LastUsedAt.IsZero(), "a revoked token must not be marked as successfully used")
}

func seedServiceUser(ctx context.Context, t *testing.T, db *bun.DB) {
	t.Helper()
	_, err := db.NewInsert().Model(&models.User{
		ID:           "user-1",
		Email:        "user@example.com",
		PasswordHash: "hash",
	}).Exec(ctx)
	require.NoError(t, err)
	now := time.Now().UTC()
	_, err = db.NewInsert().Model(&models.Organization{ID: "org-1", Name: "Org", CreatedAt: now, UpdatedAt: now}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: "ws-1", OrganizationID: "org-1", Name: "Workspace", CreatedAt: now}).Exec(ctx)
	require.NoError(t, err)
}

func TestInstalledTokenRechecksApplicationAndScope(t *testing.T) {
	t.Parallel()
	for name, change := range map[string]string{
		"scope withdrawn":    "UPDATE external_app_installations SET scopes='mcp:read'",
		"app revoked":        "UPDATE external_applications SET revoked_at=now()",
		"app policy changed": "UPDATE external_applications SET allowed_scopes='mcp:read'",
	} {
		t.Run(name, func(t *testing.T) {
			ctx, db := t.Context(), testdb.New(t)
			seedServiceUser(ctx, t, db)
			for _, row := range []any{
				&models.ExternalApplication{ID: "app", ClientID: "client", Name: "Studio", ClientType: "public", AllowedScopes: ScopeMCP},
				&models.ExternalAppInstallation{ID: "install", ApplicationID: "app", SponsorUserID: "user-1", Scopes: ScopeMCP, TokenFamilyID: "family"},
			} {
				_, err := db.NewInsert().Model(row).Exec(ctx)
				require.NoError(t, err)
			}
			s := NewService(db)
			generated, err := s.GenerateTokenWithOptions(ctx, "user-1", "Studio", ScopeMCP, GenerateOptions{ClientID: "app", InstallationID: "install", Audience: "https://openpost.test/mcp"})
			require.NoError(t, err)
			valid, err := s.ValidateToken(ctx, generated.Token)
			require.NoError(t, err)
			require.NotEmpty(t, valid.DelegatedScopes)
			_, err = db.ExecContext(ctx, change)
			require.NoError(t, err)
			principal, err := s.ValidateToken(ctx, generated.Token)
			require.ErrorIs(t, err, ErrRevokedToken)
			require.Nil(t, principal)
		})
	}
}
