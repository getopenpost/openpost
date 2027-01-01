package publishingconnections

import (
	"context"
	"encoding/json"
	"net/url"
	"slices"
	"testing"
	"time"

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

type loginClient struct {
	identity zernio.Identity
	profiles []zernio.Profile
	created  int
	lookups  []zernio.Connection
	accounts []zernio.Destination
	during   func()
	finish   func()
	redirect string
	result   zernio.Connection
	err      error
}

func (d *loginClient) Profiles(context.Context, string) (zernio.Identity, []zernio.Profile, error) {
	if d.during != nil {
		d.during()
	}
	return d.identity, d.profiles, d.err
}
func (d *loginClient) CreateProfile(_ context.Context, _, name, external string) (zernio.Profile, error) {
	d.created++
	return zernio.Profile{ID: "fresh", Name: name, ExternalID: external}, d.err
}
func (d *loginClient) StartConnection(_ context.Context, _ string, i zernio.ConnectionInput) (zernio.Connection, error) {
	d.redirect = i.RedirectURL
	c := zernio.Connection{ID: "flow", ProfileID: i.ProfileID, Platform: i.Platform, Status: "awaiting_authorization", AuthURL: "https://www.instagram.com/oauth/authorize?state=remote", ExpiresAt: time.Now().Add(time.Hour)}
	d.result = c
	d.result.Status = "connected"
	for _, a := range d.accounts {
		if a.Platform == i.Platform {
			d.result.AccountIDs = append(d.result.AccountIDs, a.ID)
		}
	}
	return c, d.err
}
func (d *loginClient) GetConnection(context.Context, string, string) (zernio.Connection, error) {
	return d.result, d.err
}
func (d *loginClient) ConnectedAccounts(_ context.Context, _ string, c zernio.Connection) (zernio.Identity, []zernio.Destination, error) {
	d.lookups = append(d.lookups, c)
	if d.finish != nil {
		d.finish()
	}
	var rows []zernio.Destination
	for _, a := range d.accounts {
		if slices.Contains(c.AccountIDs, a.ID) {
			rows = append(rows, a)
		}
	}
	return d.identity, rows, d.err
}

func begin(t *testing.T, s Service, actor workspaceaccess.ActorFacts, network string) string {
	t.Helper()
	_, err := s.Start(t.Context(), actor, "one", network, "", "https://openpost.test/app")
	require.NoError(t, err)
	u, err := url.Parse(s.Client.(*loginClient).redirect)
	require.NoError(t, err)
	require.Equal(t, "https://openpost.test/app/accounts", u.Scheme+"://"+u.Host+u.Path)
	state := u.Query().Get("zernio_state")
	require.NotEmpty(t, state)
	return state
}
func configure(t *testing.T, s Service, actor workspaceaccess.ActorFacts, key string) []*models.SocialAccount {
	t.Helper()
	require.NoError(t, s.Configure(t.Context(), actor, "one", key, "p1", []string{"instagram", "linkedin"}))
	var rows []*models.SocialAccount
	for _, network := range []string{"instagram", "linkedin"} {
		result, err := s.Complete(t.Context(), actor, begin(t, s, actor, network))
		require.NoError(t, err)
		rows = append(rows, result...)
	}
	return rows
}

func setup(t *testing.T) (Service, workspaceaccess.ActorFacts, *loginClient) {
	t.Helper()
	db, ctx := testdb.New(t), t.Context()
	for _, row := range []any{
		&models.User{ID: "admin", Email: "admin@example.test"},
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
	remote := &loginClient{
		identity: zernio.Identity{UserID: "owner", WorkspaceID: "remote"},
		profiles: []zernio.Profile{{ID: "p1", Name: "One"}, {ID: "p2", Name: "Two"}},
		accounts: []zernio.Destination{
			{Platform: "instagram", ID: "z1", ProfileID: "p1", PlatformUserID: "ig1", Username: "ada"},
			{Platform: "linkedin", ID: "z2", ProfileID: "p1", PlatformUserID: "ig2", Username: "grace"},
		},
	}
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
	configured("one", false)
	imported := configure(t, s, actor, "first-key")
	var err error
	require.Len(t, imported, 2)
	a := get(imported[0].ID)
	require.Equal(t, "linkedin", get(imported[1].ID).Platform)
	require.Equal(t, "linkedin", imported[1].Platform)
	changed := a
	changed.Platform = "facebook"
	_, err = s.credential(ctx, db, changed)
	require.ErrorIs(t, err, ErrCredential)
	remote.accounts[0].Platform = "x"
	err = s.Configure(ctx, actor, "one", "", "p1", []string{"instagram", "linkedin"})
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
	_, err = s.Profiles(ctx, actor, "two", "")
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
			other.ID = imported[1].ID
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
		err = s.Configure(ctx, actor, "one", "other-key", "p1", []string{"instagram", "linkedin"})
		require.ErrorIs(t, err, ErrConflict)
	}
	remote.identity = zernio.Identity{UserID: "owner", WorkspaceID: "remote"}
	all := remote.accounts
	remote.accounts = all[:1]
	err = s.Configure(ctx, actor, "one", "other-key", "p1", []string{"instagram", "linkedin"})
	require.ErrorIs(t, err, ErrConflict)
	remote.accounts = all
	remote.accounts[1].PlatformUserID = "tampered"
	err = s.Configure(ctx, actor, "one", "other-key", "p1", []string{"instagram", "linkedin"})
	require.ErrorIs(t, err, ErrConflict)
	remote.accounts[1].PlatformUserID = "ig2"
	remote.accounts[1].ProfileID = "new-profile"
	err = s.Configure(ctx, actor, "one", "other-key", "p1", []string{"instagram", "linkedin"})
	require.ErrorIs(t, err, ErrConflict)
	remote.accounts[1].ProfileID = "p1"
	expected("first-key")
	require.NoError(t, s.markRevoked(ctx, db, a, "first-key"))
	expected("")
	configured("one", true)
	for _, item := range imported {
		require.NotEmpty(t, get(item.ID).ErrorMessage)
	}
	err = s.Configure(ctx, actor, "one", "second-key", "p1", []string{"instagram", "linkedin"})
	require.NoError(t, err)
	again, err := s.Complete(ctx, actor, begin(t, s, actor, "instagram"))
	require.NoError(t, err)
	require.Equal(t, imported[0].ID, again[0].ID)
	for _, item := range imported {
		require.Empty(t, get(item.ID).ErrorMessage)
	}
	require.NoError(t, s.markRevoked(ctx, db, a, "first-key"))
	expected("second-key")
	remote.during = func() { require.NoError(t, Disconnect(ctx, db, actor, "one")) }
	err = s.Configure(ctx, actor, "one", "", "p1", []string{"instagram", "linkedin"})
	require.ErrorIs(t, err, ErrConflict)
	configured("one", false)
	expected("")
	for _, item := range imported {
		require.False(t, get(item.ID).IsActive)
	}
	remote.during = nil
	err = s.Configure(ctx, actor, "one", "third-key", "p1", []string{"instagram"})
	require.NoError(t, err)
	again, err = s.Complete(ctx, actor, begin(t, s, actor, "instagram"))
	require.NoError(t, err)
	require.Equal(t, imported[0].ID, again[0].ID)
	require.False(t, get(imported[1].ID).IsActive)
	expected("third-key")
	remote.err = zernio.ErrUnauthorized
	_, err = s.Profiles(ctx, actor, "one", "")
	require.ErrorIs(t, err, ErrCredential)
	expected("")
}

func TestZernioQuotaAndAuthorizationAreAtomic(t *testing.T) {
	s, actor, remote := setup(t)
	ctx := t.Context()
	s.Saver.SetEntitlement(entitlements.NewStaticService(entitlements.PlanSnapshot{Limits: map[entitlements.LimitKey]int64{entitlements.LimitSocialAccounts: 1}}))
	remote.accounts[1].Platform = "instagram"
	require.NoError(t, s.Configure(ctx, actor, "one", "test-key", "p1", []string{"instagram"}))
	state := begin(t, s, actor, "instagram")
	_, err := s.Complete(ctx, actor, state)
	var limit account_saver.SocialAccountLimitError
	require.ErrorAs(t, err, &limit)
	count, err := s.DB.NewSelect().Model((*models.SocialAccount)(nil)).Count(ctx)
	require.NoError(t, err)
	require.Zero(t, count)
	remote.accounts = remote.accounts[:1]
	for range 2 {
		_, err = s.Complete(ctx, actor, begin(t, s, actor, "instagram"))
		require.NoError(t, err)
	}
	remote.during = func() {
		_, err := s.DB.ExecContext(ctx, "UPDATE workspace_members SET role = 'editor' WHERE workspace_id = 'one'")
		require.NoError(t, err)
	}
	err = s.Configure(ctx, actor, "one", "replacement", "p1", []string{"instagram", "linkedin"})
	require.ErrorIs(t, err, ErrForbidden)
	require.ErrorIs(t, Disconnect(ctx, s.DB, actor, "one"), ErrForbidden)
}

func TestServerKeyDoesNotLeakAcrossWorkspacesOrSilentlyRetarget(t *testing.T) {
	s, actor, remote := setup(t)
	ctx := t.Context()
	s.ServerKey = config.ZernioKey{WorkspaceID: "one", APIKey: "env-key"}
	_, err := s.Profiles(ctx, actor, "two", "")
	require.ErrorIs(t, err, ErrCredential)
	_, err = s.Profiles(ctx, actor, "one", "override")
	require.ErrorIs(t, err, ErrCredential)
	imported := configure(t, s, actor, "")
	configured, err := Configured(ctx, s.DB, "one")
	require.NoError(t, err)
	require.True(t, configured)
	var account models.SocialAccount
	require.NoError(t, s.DB.NewSelect().Model(&account).Where("id=?", imported[0].ID).Scan(ctx))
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
	err = s.Configure(ctx, actor, "one", "", "p1", []string{"instagram", "linkedin"})
	require.ErrorIs(t, err, ErrConflict)
	remote.accounts = full
	err = s.Configure(ctx, actor, "one", "", "p1", []string{"instagram", "linkedin"})
	require.NoError(t, err)
	key, err = s.credential(ctx, s.DB, account)
	require.NoError(t, err)
	require.Equal(t, "new-key", key)
	s.ServerKey = config.ZernioKey{}
	_, err = s.credential(ctx, s.DB, account)
	require.ErrorIs(t, err, ErrCredential)
	err = s.Configure(ctx, actor, "one", "manual-key", "p1", []string{"instagram", "linkedin"})
	require.NoError(t, err)
	key, err = s.credential(ctx, s.DB, account)
	require.NoError(t, err)
	require.Equal(t, "manual-key", key)
}

func TestZernioKeyReplacementWhileRestrictingSignIn(t *testing.T) {
	for _, tt := range []struct {
		name                 string
		fromServer, toServer bool
	}{
		{"install server key", false, true},
		{"rotate server key", true, true},
		{"switch to in-app key", true, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			s, admin, remote := setup(t)
			ctx := t.Context()
			original := "original-key"
			if tt.fromServer {
				s.ServerKey = config.ZernioKey{WorkspaceID: "one", APIKey: original}
				original = ""
			}
			accounts := configure(t, s, admin, original)
			before, err := load(ctx, s.DB, "one")
			require.NoError(t, err)
			replacement := "replacement-key"
			if tt.toServer {
				s.ServerKey = config.ZernioKey{WorkspaceID: "one", APIKey: replacement}
				replacement = ""
			} else {
				s.ServerKey = config.ZernioKey{}
			}
			save := func() error {
				return s.Configure(ctx, admin, "one", replacement, "p1", []string{"instagram"})
			}

			// Disabling new LinkedIn logins must not drop the active LinkedIn binding.
			all := remote.accounts
			remote.accounts = all[:1]
			require.ErrorIs(t, save(), ErrConflict)
			unchanged, err := load(ctx, s.DB, "one")
			require.NoError(t, err)
			require.Equal(t, before, unchanged)

			remote.accounts = all
			require.NoError(t, save())
			after, err := load(ctx, s.DB, "one")
			require.NoError(t, err)
			require.Equal(t, []string{"instagram"}, after.EnabledPlatforms)
			require.Equal(t, s.ServerKey.Fingerprint(), after.ServerKeyFingerprint)
			if tt.toServer {
				require.Empty(t, after.CredentialEncrypted)
			}
			key, err := s.credential(ctx, s.DB, *accounts[1])
			require.NoError(t, err)
			require.Equal(t, "replacement-key", key)

			remote.err = zernio.ErrForbidden
			require.NoError(t, s.Configure(ctx, admin, "one", "", "p1", nil))
		})
	}
}

func TestZernioFeatureOptInAndRotation(t *testing.T) {
	s, actor, remote := setup(t)
	ctx := t.Context()
	remote.accounts[0].Features = zernio.FeatureAccess{Analytics: "read", Comments: "write", Messages: "write"}
	rows := configure(t, s, actor, "first-key")
	var err error
	id := rows[0].ID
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
	check("analytics", true) // on from the connection default
	check("engagement", true)
	_, err = features.Read(ctx, "two", actor, []string{id})
	require.Error(t, err)
	remote.accounts[0].Features = zernio.FeatureAccess{Comments: "read"}
	_, err = s.Profiles(ctx, actor, "one", "candidate")
	require.NoError(t, err)
	check("messaging", true)
	err = s.Configure(ctx, actor, "one", "replacement", "p1", []string{"instagram", "linkedin"})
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
	rows := configure(t, s, actor, "first-key")
	var err error
	remote.accounts[1].TemporarilyBlocked = true
	_, err = s.Complete(ctx, actor, begin(t, s, actor, "linkedin"))
	require.ErrorIs(t, err, ErrSelection)
	err = s.Configure(ctx, actor, "one", "replacement", "p1", []string{"instagram", "linkedin"})
	require.NoError(t, err)
	var account models.SocialAccount
	require.NoError(t, s.DB.NewSelect().Model(&account).Where("id=?", rows[1].ID).Scan(ctx))
	require.True(t, account.IsActive)
	require.True(t, account.CapabilityCheckedAt.IsZero())
	_, err = s.credential(ctx, s.DB, account)
	require.ErrorIs(t, err, ErrCredential)
	remote.accounts[1].TemporarilyBlocked = false
	err = s.Configure(ctx, actor, "one", "", "p1", []string{"instagram", "linkedin"})
	require.NoError(t, err)
	key, err := s.credential(ctx, s.DB, account)
	require.NoError(t, err)
	require.Equal(t, "replacement", key)
}

func TestZernioMemberSignIn(t *testing.T) {
	s, admin, remote := setup(t)
	ctx := t.Context()
	require.NoError(t, s.Configure(ctx, admin, "one", "first-key", "p1", []string{"instagram"}))
	require.ErrorIs(t, s.Configure(ctx, admin, "two", "first-key", "p1", []string{"instagram"}), ErrConflict)
	member := workspaceaccess.ActorFacts{UserID: "member", SessionID: "member-session"}
	_, err := s.DB.NewInsert().Model(&models.User{ID: member.UserID, Email: "member@example.test"}).Exec(ctx)
	require.NoError(t, err)
	_, err = s.DB.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "one", UserID: member.UserID, Role: models.WorkspaceRoleApprover}).Exec(ctx)
	require.NoError(t, err)
	options, err := s.ConnectionOptions(ctx, member, "one")
	require.NoError(t, err)
	require.Equal(t, []string{"instagram"}, options)
	state := begin(t, s, member, "instagram")
	stale := begin(t, s, member, "instagram")
	_, err = s.DB.ExecContext(ctx, "UPDATE auth_challenges SET expires_at=CURRENT_TIMESTAMP - interval '1 minute' WHERE id=?", challengeID(member, stale))
	require.NoError(t, err)
	_, err = s.Complete(ctx, member, stale)
	require.ErrorIs(t, err, ErrState)
	different := member
	different.SessionID = "another-session"
	for _, other := range []workspaceaccess.ActorFacts{different, admin} {
		_, err = s.Complete(ctx, other, state)
		require.ErrorIs(t, err, ErrState)
	}
	connected := remote.result
	remote.result.Status = "awaiting_authorization"
	_, err = s.Complete(ctx, member, state)
	require.ErrorIs(t, err, ErrPending)
	for _, swap := range []func(*zernio.Connection){
		func(c *zernio.Connection) { c.ID = "other" },
		func(c *zernio.Connection) { c.ProfileID = "p2" },
		func(c *zernio.Connection) { c.Platform = "facebook" },
	} {
		remote.result = connected
		swap(&remote.result)
		_, err = s.Complete(ctx, member, state)
		require.ErrorIs(t, err, ErrState)
	}
	remote.result = connected
	remote.accounts[0].ProfileID = "p2"
	_, err = s.Complete(ctx, member, state)
	require.ErrorIs(t, err, ErrConflict)
	remote.accounts[0].ProfileID = "p1"
	rows, err := s.Complete(ctx, member, state)
	require.NoError(t, err)
	require.Len(t, rows, 1)
	require.Equal(t, "z1", rows[0].BackendAccountID)
	_, err = s.Complete(ctx, member, state)
	require.ErrorIs(t, err, ErrState)

	state = begin(t, s, member, "instagram")
	remote.finish = func() {
		_, e := s.DB.ExecContext(ctx, "UPDATE workspace_members SET role='viewer' WHERE user_id='member'")
		require.NoError(t, e)
	}
	_, err = s.Complete(ctx, member, state)
	require.ErrorIs(t, err, ErrLogin)
	_, err = s.Start(ctx, member, "one", "instagram", "", "https://openpost.test")
	require.ErrorIs(t, err, ErrLogin)
}

func TestZernioRestrictSignInOffline(t *testing.T) {
	s, admin, remote := setup(t)
	ctx := t.Context()
	configure(t, s, admin, "first-key")
	state := begin(t, s, admin, "instagram")
	remote.err = zernio.ErrForbidden
	require.NoError(t, s.Configure(ctx, admin, "one", "", "p1", []string{"instagram"}))
	options, err := s.ConnectionOptions(ctx, admin, "one")
	require.NoError(t, err)
	require.Equal(t, []string{"instagram"}, options)
	_, err = s.Complete(ctx, admin, state)
	require.ErrorIs(t, err, ErrState)
	require.NoError(t, s.Configure(ctx, admin, "one", "", "p1", []string{}))
	options, err = s.ConnectionOptions(ctx, admin, "one")
	require.NoError(t, err)
	require.Empty(t, options)
	require.ErrorIs(t, s.Configure(ctx, admin, "one", "", "p1", []string{"instagram"}), ErrCredential)
}

func TestZernioCannotClaimLegacyProfile(t *testing.T) {
	s, admin, _ := setup(t)
	ctx := t.Context()
	configure(t, s, admin, "first-key")
	_, err := s.DB.ExecContext(ctx, "UPDATE publishing_connections SET profile_id='', enabled_platforms='{}' WHERE workspace_id='one'")
	require.NoError(t, err)
	require.ErrorIs(t, s.Configure(ctx, admin, "two", "second-key", "p1", []string{"instagram"}), ErrConflict)
	require.ErrorIs(t, s.Configure(ctx, admin, "one", "", "p2", []string{"instagram"}), ErrConflict)
	require.NoError(t, s.Configure(ctx, admin, "one", "", "p1", []string{"instagram"}))
}

// A rejected key can never be used again, so it is not worth keeping. The
// connection itself stays manageable: an admin replaces the key or removes it.
func TestRejectedKeyIsDeletedButTheConnectionStaysManageable(t *testing.T) {
	s, actor, remote := setup(t)
	ctx := t.Context()
	accounts := configure(t, s, actor, "first-key")
	remote.profiles = []zernio.Profile{{ID: "p3", Name: "Three"}}
	require.NoError(t, s.Configure(ctx, actor, "two", "other-key", "p3", []string{"instagram"}))
	remote.profiles = []zernio.Profile{{ID: "p1", Name: "One"}}

	remote.err = zernio.ErrUnauthorized
	_, err := s.Profiles(ctx, actor, "one", "")
	require.ErrorIs(t, err, ErrCredential)
	rejected, err := load(ctx, s.DB, "one")
	require.NoError(t, err)
	require.False(t, rejected.RevokedAt.IsZero())
	require.Empty(t, rejected.CredentialEncrypted)
	other, err := load(ctx, s.DB, "two")
	require.NoError(t, err)
	key, err := s.key(other)
	require.NoError(t, err)
	require.Equal(t, "other-key", key)

	settings, err := s.Settings(ctx, actor, "one")
	require.NoError(t, err)
	require.True(t, settings.Configured)
	configured, err := Configured(ctx, s.DB, "one")
	require.NoError(t, err)
	require.True(t, configured)

	// The same key may be entered again, for example after Zernio restores it.
	remote.err = nil
	require.NoError(t, s.Configure(ctx, actor, "one", "first-key", "p1", []string{"instagram", "linkedin"}))
	key, err = s.credential(ctx, s.DB, *accounts[0])
	require.NoError(t, err)
	require.Equal(t, "first-key", key)
}

func TestRemovingConnectionEndsDirectMessageTokens(t *testing.T) {
	s, actor, _ := setup(t)
	ctx := t.Context()
	accounts := configure(t, s, actor, "first-key")
	_, err := s.DB.NewInsert().Model(&models.SocialAccount{ID: "direct", WorkspaceID: "one", Platform: "x", AccountID: "333", Slug: "direct", AccessTokenEnc: []byte{}, IsActive: true}).Exec(ctx)
	require.NoError(t, err)
	for _, id := range []string{accounts[0].ID, "direct"} {
		_, err := s.DB.ExecContext(ctx, `INSERT INTO x_messaging_grants(social_account_id, workspace_id, remote_user_id, client_id, access_token_encrypted, scopes, expires_at)
			VALUES (?, 'one', ?, 'client', 'token', 'dm.read', CURRENT_TIMESTAMP)`, id, id)
		require.NoError(t, err)
	}
	require.NoError(t, Disconnect(ctx, s.DB, actor, "one"))
	var left []string
	require.NoError(t, s.DB.NewSelect().Table("x_messaging_grants").Column("social_account_id").Scan(ctx, &left))
	require.Equal(t, []string{"direct"}, left)
}
