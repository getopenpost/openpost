package publishingconnections

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/openpost/backend/internal/config"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform/zernio"
	"github.com/openpost/backend/internal/services/account_saver"
	"github.com/openpost/backend/internal/services/accountfeatures"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type stubDiscovery struct {
	identity zernio.Identity
	accounts []zernio.Destination
	during   func()
	err      error
}

func (d *stubDiscovery) Discover(context.Context, string) (zernio.Identity, []zernio.Destination, error) {
	if d.during != nil {
		d.during()
	}
	return d.identity, d.accounts, d.err
}

func setup(t *testing.T) (Service, workspaceaccess.ActorFacts, *stubDiscovery) {
	t.Helper()
	db, ctx := testdb.New(t), t.Context()
	for _, row := range []any{
		&models.User{ID: "admin", Email: "admin@example.test", IsAdmin: true},
		&models.Organization{ID: "org", Name: "Org"},
		&models.Workspace{ID: "one", OrganizationID: "org", Name: "One"},
		&models.Workspace{ID: "two", OrganizationID: "org", Name: "Two"},
		&models.WorkspaceMember{WorkspaceID: "one", UserID: "admin", Role: models.WorkspaceRoleAdmin},
		&models.WorkspaceMember{WorkspaceID: "two", UserID: "admin", Role: models.WorkspaceRoleAdmin},
	} {
		_, err := db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}
	enc := crypto.NewTokenEncryptor("test-master-key")
	remote := &stubDiscovery{identity: zernio.Identity{UserID: "owner", WorkspaceID: "remote"}, accounts: []zernio.Destination{
		{Platform: "instagram", ID: "z1", ProfileID: "p1", PlatformUserID: "ig1", Username: "ada"},
		{Platform: "linkedin", ID: "z2", ProfileID: "p2", PlatformUserID: "ig2", Username: "grace"},
	}}
	return Service{DB: db, Encryptor: enc, Saver: account_saver.NewAccountSaver(db, enc), Client: remote}, workspaceaccess.ActorFacts{UserID: "admin", SessionID: "browser-session"}, remote
}

func TestZernioCredentialLifecycle(t *testing.T) {
	s, actor, remote := setup(t)
	ctx, db := t.Context(), s.DB
	configured := func(w string, want bool) {
		t.Helper()
		got, err := Configured(ctx, db, w)
		require.NoError(t, err)
		require.Equal(t, want, got)
	}
	get := func(id string) models.SocialAccount {
		t.Helper()
		var a models.SocialAccount
		require.NoError(t, db.NewSelect().Model(&a).Where("id = ?", id).Scan(ctx))
		return a
	}
	discover, err := s.Discover(ctx, actor, "one", "first-key")
	require.NoError(t, err)
	require.Len(t, discover, 2)
	require.False(t, discover[0].Connected)
	configured("one", false)
	for _, ids := range [][]string{{"z1", "fake"}, {"z1", "z1"}, {}} {
		_, err = s.Import(ctx, actor, "one", "first-key", ids)
		require.ErrorIs(t, err, ErrSelection)
		configured("one", false)
	}
	imported, err := s.Import(ctx, actor, "one", "first-key", []string{"z1", "z2"})
	require.NoError(t, err)
	require.Len(t, imported, 2)
	a := get(imported[0].SocialAccountID)
	require.Equal(t, "linkedin", get(imported[1].SocialAccountID).Platform)
	require.Equal(t, "linkedin", imported[1].Platform)
	changed := a
	changed.Platform = "facebook"
	_, err = s.credential(ctx, db, changed)
	require.ErrorIs(t, err, ErrCredential)
	remote.accounts[0].Platform = "x"
	_, err = s.Import(ctx, actor, "one", "", []string{"z1"})
	require.ErrorIs(t, err, ErrConflict)
	remote.accounts[0].Platform = "instagram"
	require.Equal(t, "ig1", a.AccountID)
	require.Equal(t, "z1", a.BackendAccountID)
	require.False(t, a.CapabilityCheckedAt.IsZero())
	require.Empty(t, a.OAuthGrantID)
	require.Empty(t, a.AccessTokenEnc)
	grants, err := db.NewSelect().Model((*models.OAuthGrant)(nil)).Count(ctx)
	require.NoError(t, err)
	require.Zero(t, grants)
	c, err := load(ctx, db, "one")
	require.NoError(t, err)
	require.NotContains(t, string(c.CredentialEncrypted), "first-key")
	encoded, err := json.Marshal(a)
	require.NoError(t, err)
	require.NotContains(t, string(encoded), c.ID)
	require.NotContains(t, string(encoded), "z1")
	configured("one", true)
	configured("two", false)
	_, err = s.Discover(ctx, actor, "two", "")
	require.ErrorIs(t, err, ErrCredential)
	_, err = db.ExecContext(ctx, "UPDATE social_accounts SET workspace_id = 'two' WHERE id = ?", a.ID)
	require.ErrorContains(t, err, "23503")
	_, err = db.ExecContext(ctx, "DELETE FROM publishing_connections WHERE id = ?", c.ID)
	require.ErrorContains(t, err, "23503")
	for _, field := range []string{"workspace", "backend", "instagram", "account", "connection"} {
		other := a
		switch field {
		case "workspace":
			other.WorkspaceID = "two"
		case "backend":
			other.BackendAccountID = "z2"
		case "instagram":
			other.AccountID = "ig2"
		case "account":
			other.ID = imported[1].SocialAccountID
		case "connection":
			other.PublishingConnectionID = ""
		}
		_, err := s.credential(ctx, db, other)
		require.ErrorIs(t, err, ErrCredential, field)
	}
	expected := func(key string) {
		t.Helper()
		got, err := s.credential(ctx, db, a)
		if key == "" {
			require.ErrorIs(t, err, ErrCredential)
		} else {
			require.NoError(t, err)
		}
		require.Equal(t, key, got)
	}
	expected("first-key")
	for _, identity := range []zernio.Identity{{UserID: "someone", WorkspaceID: "remote"}, {UserID: "owner", WorkspaceID: "different"}} {
		remote.identity = identity
		_, err = s.Import(ctx, actor, "one", "other-key", []string{"z1"})
		require.ErrorIs(t, err, ErrConflict)
	}
	remote.identity = zernio.Identity{UserID: "owner", WorkspaceID: "remote"}
	all := remote.accounts
	remote.accounts = all[:1]
	_, err = s.Import(ctx, actor, "one", "other-key", []string{"z1"})
	require.ErrorIs(t, err, ErrConflict)
	remote.accounts = all
	remote.accounts[1].PlatformUserID = "tampered"
	_, err = s.Import(ctx, actor, "one", "other-key", []string{"z1"})
	require.ErrorIs(t, err, ErrConflict)
	remote.accounts[1].PlatformUserID = "ig2"
	remote.accounts[1].ProfileID = "new-profile"
	_, err = s.Import(ctx, actor, "one", "other-key", []string{"z2"})
	require.ErrorIs(t, err, ErrConflict)
	remote.accounts[1].ProfileID = "p2"
	expected("first-key")
	require.NoError(t, s.markRevoked(ctx, db, a, "first-key"))
	expected("")
	configured("one", true)
	for _, item := range imported {
		require.NotEmpty(t, get(item.SocialAccountID).ErrorMessage)
	}
	again, err := s.Import(ctx, actor, "one", "second-key", []string{"z1"})
	require.NoError(t, err)
	require.Equal(t, imported[0], again[0])
	for _, item := range imported {
		require.Empty(t, get(item.SocialAccountID).ErrorMessage)
	}
	require.NoError(t, s.markRevoked(ctx, db, a, "first-key"))
	expected("second-key")
	remote.during = func() { require.NoError(t, Disconnect(ctx, db, actor, "one")) }
	_, err = s.Import(ctx, actor, "one", "", []string{"z1"})
	require.ErrorIs(t, err, ErrConflict)
	configured("one", false)
	expected("")
	for _, item := range imported {
		require.False(t, get(item.SocialAccountID).IsActive)
	}
	remote.during = nil
	again, err = s.Import(ctx, actor, "one", "third-key", []string{"z1"})
	require.NoError(t, err)
	require.Equal(t, imported[0], again[0])
	require.False(t, get(imported[1].SocialAccountID).IsActive)
	expected("third-key")
	remote.err = zernio.ErrUnauthorized
	_, err = s.Discover(ctx, actor, "one", "")
	require.ErrorIs(t, err, ErrCredential)
	expected("")
}

func TestZernioQuotaAndAuthorizationAreAtomic(t *testing.T) {
	s, actor, remote := setup(t)
	ctx := t.Context()
	s.Saver.SetEntitlement(entitlements.NewStaticService(entitlements.PlanSnapshot{Limits: map[entitlements.LimitKey]int64{entitlements.LimitSocialAccounts: 1}}))
	_, err := s.Import(ctx, actor, "one", "test-key", []string{"z1", "z2"})
	var limit account_saver.SocialAccountLimitError
	require.ErrorAs(t, err, &limit)
	saved, err := Configured(ctx, s.DB, "one")
	require.NoError(t, err)
	require.False(t, saved)
	for range 2 {
		_, err = s.Import(ctx, actor, "one", "test-key", []string{"z2"})
		require.NoError(t, err)
	}
	remote.during = func() {
		_, err := s.DB.ExecContext(ctx, "UPDATE workspace_members SET role = 'editor' WHERE workspace_id = 'one'")
		require.NoError(t, err)
	}
	_, err = s.Import(ctx, actor, "one", "replacement", []string{"z2"})
	require.ErrorIs(t, err, ErrForbidden)
	require.ErrorIs(t, Disconnect(ctx, s.DB, actor, "one"), ErrForbidden)
}

func TestZernioImportRechecksInstanceAdminAfterDiscovery(t *testing.T) {
	s, actor, remote := setup(t)
	ctx := t.Context()
	remote.during = func() {
		_, err := s.DB.ExecContext(ctx, "UPDATE users SET is_admin = FALSE WHERE id = 'admin'")
		require.NoError(t, err)
	}
	_, err := s.Import(ctx, actor, "one", "test-key", []string{"z1"})
	require.ErrorIs(t, err, ErrForbidden)
	saved, err := Configured(ctx, s.DB, "one")
	require.NoError(t, err)
	require.False(t, saved)
}

func TestZernioDiscoveryOnlyRefreshesVerifiedSavedKeyScope(t *testing.T) {
	s, actor, remote := setup(t)
	ctx := t.Context()
	items, err := s.Import(ctx, actor, "one", "saved-key", []string{"z1", "z2"})
	require.NoError(t, err)
	remote.accounts = remote.accounts[:1]
	_, err = s.Discover(ctx, actor, "one", "preview-key")
	require.NoError(t, err)
	checked := func() []string {
		var ids []string
		require.NoError(t, s.DB.NewSelect().Table("social_accounts").Column("id").Where("capability_checked_at IS NOT NULL").Scan(ctx, &ids))
		return ids
	}
	require.ElementsMatch(t, []string{items[0].SocialAccountID, items[1].SocialAccountID}, checked())
	discovered, err := s.Discover(ctx, actor, "one", "")
	require.NoError(t, err)
	require.Equal(t, items[:1], discovered)
	require.Equal(t, []string{items[0].SocialAccountID}, checked())
	remote.accounts = nil
	_, err = s.Discover(ctx, actor, "one", "")
	require.NoError(t, err)
	require.Empty(t, checked())
	remote.accounts = []zernio.Destination{{Username: "reflected-saved-key"}}
	_, err = s.Discover(ctx, actor, "one", "")
	require.ErrorIs(t, err, ErrDiscovery)
	actor.ExternalInstallationID = "external"
	_, err = s.Discover(ctx, actor, "one", "")
	require.ErrorIs(t, err, ErrForbidden)
}

func TestServerKeyDoesNotLeakAcrossWorkspacesOrSilentlyRetarget(t *testing.T) {
	s, actor, remote := setup(t)
	ctx := t.Context()
	s.ServerKey = config.ZernioKey{WorkspaceID: "one", APIKey: "env-key"}
	_, err := s.Discover(ctx, actor, "two", "")
	require.ErrorIs(t, err, ErrCredential)
	_, err = s.Discover(ctx, actor, "one", "override")
	require.ErrorIs(t, err, ErrCredential)
	imported, err := s.Import(ctx, actor, "one", "", []string{"z1", "z2"})
	require.NoError(t, err)
	var account models.SocialAccount
	require.NoError(t, s.DB.NewSelect().Model(&account).Where("id=?", imported[0].SocialAccountID).Scan(ctx))
	c, err := load(ctx, s.DB, "one")
	require.NoError(t, err)
	require.Empty(t, c.CredentialEncrypted)
	require.Equal(t, s.ServerKey.Fingerprint(), c.ServerKeyFingerprint)
	key, err := s.credential(ctx, s.DB, account)
	require.NoError(t, err)
	require.Equal(t, "env-key", key)
	s.ServerKey.APIKey = "new-key"
	_, err = s.credential(ctx, s.DB, account)
	require.ErrorIs(t, err, ErrCredential)
	full := remote.accounts
	remote.accounts = full[:1]
	_, err = s.Import(ctx, actor, "one", "", []string{"z1"})
	require.ErrorIs(t, err, ErrConflict)
	remote.accounts = full
	_, err = s.Import(ctx, actor, "one", "", []string{"z1"})
	require.NoError(t, err)
	key, err = s.credential(ctx, s.DB, account)
	require.NoError(t, err)
	require.Equal(t, "new-key", key)
	s.ServerKey = config.ZernioKey{}
	_, err = s.credential(ctx, s.DB, account)
	require.ErrorIs(t, err, ErrCredential)
	_, err = s.Import(ctx, actor, "one", "manual-key", []string{"z1"})
	require.NoError(t, err)
	key, err = s.credential(ctx, s.DB, account)
	require.NoError(t, err)
	require.Equal(t, "manual-key", key)
}

func TestZernioFeatureOptInAndRotation(t *testing.T) {
	s, actor, remote := setup(t)
	ctx := t.Context()
	remote.accounts[0].Features = zernio.FeatureAccess{Analytics: "read", Comments: "write", Messages: "write"}
	rows, err := s.Import(ctx, actor, "one", "first-key", []string{"z1", "z2"})
	require.NoError(t, err)
	id := rows[0].SocialAccountID
	features := accountfeatures.NewService(s.DB, nil, nil)
	resolve := NewFeatureResolver(s.DB, s.Encryptor, s.ServerKey)
	features.ConnectionFeatures = resolve
	var account models.SocialAccount
	require.NoError(t, s.DB.NewSelect().Model(&account).Where("id=?", id).Scan(ctx))
	original := resolve.For(account)
	require.True(t, original.MessagingSupport().CanSend)
	require.True(t, original.EngagementSupport().CanReply)
	require.True(t, original.AnalyticsSupport().Content)
	require.NoError(t, s.DB.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		enabled, err := features.IsEffectiveEnabledWithDB(ctx, tx, id, "messaging")
		require.NoError(t, err)
		require.False(t, enabled)
		return nil
	}))
	_, err = features.BatchSave(ctx, "one", actor, []accountfeatures.ChoiceInput{
		{AccountID: id, Feature: "messaging", Enabled: true, Source: "settings"},
		{AccountID: id, Feature: "engagement", Enabled: true, Source: "settings"},
	})
	require.NoError(t, err)
	check := func(feature string, want bool) {
		t.Helper()
		require.NoError(t, s.DB.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
			enabled, err := features.IsEffectiveEnabledWithDB(ctx, tx, id, feature)
			require.NoError(t, err)
			require.Equal(t, want, enabled)
			return nil
		}))
	}
	check("messaging", true)
	check("analytics", false)
	check("engagement", true)
	_, err = features.Read(ctx, "two", actor, []string{id})
	require.Error(t, err)
	remote.accounts[0].Features = zernio.FeatureAccess{Comments: "read"}
	_, err = s.Discover(ctx, actor, "one", "candidate")
	require.NoError(t, err)
	check("messaging", true)
	_, err = s.Import(ctx, actor, "one", "replacement", []string{"z2"})
	require.NoError(t, err)
	check("messaging", false)
	check("engagement", true)
	_, err = s.credential(ctx, s.DB, account)
	require.ErrorIs(t, err, ErrCredential)
	require.NoError(t, s.DB.NewSelect().Model(&account).Where("id=?", id).Scan(ctx))
	require.False(t, resolve.For(account).EngagementSupport().CanReply)
	require.NoError(t, s.markRevoked(ctx, s.DB, account, "replacement"))
	check("engagement", false)
}

func TestRotationPreservesAccessToTemporarilyRestrictedDestination(t *testing.T) {
	s, actor, remote := setup(t)
	ctx := t.Context()
	rows, err := s.Import(ctx, actor, "one", "first-key", []string{"z1", "z2"})
	require.NoError(t, err)
	remote.accounts[1].TemporarilyBlocked = true
	_, err = s.Import(ctx, actor, "one", "replacement", []string{"z2"})
	require.ErrorIs(t, err, ErrSelection)
	_, err = s.Import(ctx, actor, "one", "replacement", []string{"z1"})
	require.NoError(t, err)
	var account models.SocialAccount
	require.NoError(t, s.DB.NewSelect().Model(&account).Where("id=?", rows[1].SocialAccountID).Scan(ctx))
	require.True(t, account.IsActive)
	require.True(t, account.CapabilityCheckedAt.IsZero())
	_, err = s.credential(ctx, s.DB, account)
	require.ErrorIs(t, err, ErrCredential)
	remote.accounts[1].TemporarilyBlocked = false
	_, err = s.Discover(ctx, actor, "one", "")
	require.NoError(t, err)
	key, err := s.credential(ctx, s.DB, account)
	require.NoError(t, err)
	require.Equal(t, "replacement", key)
}
