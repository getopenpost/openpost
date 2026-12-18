package publishingconnections

import (
	"net/url"
	"testing"

	"github.com/openpost/backend/internal/config"
	"github.com/openpost/backend/internal/platform/zernio"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/stretchr/testify/require"
)

func TestInstanceSignInIsolatedFromWorkspaceSettings(t *testing.T) {
	s, actor, remote := setup(t)
	ctx := t.Context()
	s.ServerKey = config.ZernioKey{InstanceAPIKey: "operator-key", InstancePlatforms: []string{"instagram", "tiktok"}}

	// Listing never creates a profile or exposes the operator's key or inventory.
	remote.during = func() { t.Fatal("unexpected profile discovery") }
	options, err := s.ConnectionOptions(ctx, actor, "one")
	require.NoError(t, err)
	require.ElementsMatch(t, []string{"instagram", "tiktok"}, options)
	_, err = s.Profiles(ctx, actor, "one", "")
	require.ErrorIs(t, err, ErrCredential)
	_, err = s.Profiles(ctx, actor, "one", "operator-key")
	require.ErrorIs(t, err, ErrCredential)
	require.ErrorIs(t, s.Configure(ctx, actor, "one", "operator-key", "p1", []string{"instagram"}), ErrCredential)
	_, err = s.Start(ctx, workspaceaccess.ActorFacts{UserID: "stranger", SessionID: "untrusted"}, "one", "instagram", "", "https://openpost.test")
	require.ErrorIs(t, err, ErrLogin)
	_, err = s.Start(ctx, actor, "one", "facebook", "", "https://openpost.test")
	require.ErrorIs(t, err, ErrLogin)
	require.Zero(t, remote.created)
	remote.during = nil

	// A workspace credential can coexist, but cannot select a managed profile.
	require.NoError(t, s.Configure(ctx, actor, "one", "personal-key", "p1", []string{"linkedin", "instagram"}))
	linked, err := s.Complete(ctx, actor, begin(t, s, actor, "linkedin"))
	require.NoError(t, err)
	require.Len(t, linked, 1)
	options, err = s.ConnectionOptions(ctx, actor, "one")
	require.NoError(t, err)
	require.ElementsMatch(t, []string{"instagram", "linkedin", "tiktok"}, options)

	remote.accounts[0].ProfileID = "fresh"
	state := begin(t, s, actor, "instagram")
	require.Equal(t, 1, remote.created)
	require.Equal(t, "fresh", remote.result.ProfileID)
	remote.profiles = append(remote.profiles, zernio.Profile{ID: "fresh", Name: "Managed", ExternalID: "openpost-managed-one"})
	profiles, err := s.Profiles(ctx, actor, "two", "personal-key")
	require.NoError(t, err)
	require.Len(t, profiles, 2)
	require.ErrorIs(t, s.Configure(ctx, actor, "two", "personal-key", "fresh", []string{"instagram"}), ErrSelection)
	settings, err := s.Settings(ctx, actor, "one")
	require.NoError(t, err)
	require.Equal(t, "p1", settings.ProfileID)
	require.False(t, settings.ServerKey)
	require.NoError(t, Disconnect(ctx, s.DB, actor, "one"))
	configured, err := Configured(ctx, s.DB, "one")
	require.NoError(t, err)
	require.False(t, configured)
	_, err = s.credential(ctx, s.DB, *linked[0])
	require.ErrorIs(t, err, ErrCredential)

	// Removing the network invalidates the challenge even before a new login.
	before := len(remote.lookups)
	disabled := s
	disabled.ServerKey.InstancePlatforms = []string{"tiktok"}
	_, err = disabled.Complete(ctx, actor, state)
	require.Error(t, err)
	require.Len(t, remote.lookups, before)
	accounts, err := s.Complete(ctx, actor, state)
	require.NoError(t, err)
	require.Len(t, accounts, 1)
	a := *accounts[0]
	require.Contains(t, a.PublishingConnectionID, "instance:")
	require.Equal(t, "fresh", a.BackendProfileID)
	key, err := disabled.credential(ctx, s.DB, a)
	require.NoError(t, err)
	require.Equal(t, "operator-key", key)
	_, err = s.Complete(ctx, actor, state)
	require.ErrorIs(t, err, ErrState)
	copy := a
	copy.WorkspaceID = "two"
	_, err = s.credential(ctx, s.DB, copy)
	require.ErrorIs(t, err, ErrCredential)

	// A rotated instance key must reprove the profile owner and active accounts
	// before existing jobs can use it.
	obsolete := begin(t, s, actor, "instagram")
	s.ServerKey.InstanceAPIKey = "rotated"
	_, err = s.credential(ctx, s.DB, a)
	require.ErrorIs(t, err, ErrCredential)
	remote.identity.UserID = "other"
	_, err = s.Start(ctx, actor, "one", "instagram", "", "https://openpost.test")
	require.ErrorIs(t, err, ErrConflict)
	remote.identity.UserID = "owner"
	remote.accounts[0].PlatformUserID = "other"
	_, err = s.Start(ctx, actor, "one", "instagram", "", "https://openpost.test")
	require.ErrorIs(t, err, ErrConflict)
	remote.accounts[0].PlatformUserID = "ig1"
	begin(t, s, actor, "instagram")
	_, err = s.Complete(ctx, actor, obsolete)
	require.ErrorIs(t, err, ErrState)
	key, err = s.credential(ctx, s.DB, a)
	require.NoError(t, err)
	require.Equal(t, "rotated", key)
	require.Equal(t, 1, remote.created)
}

func TestManagedMemberSignInUsesOnlyItsReservedProfile(t *testing.T) {
	s, actor, remote := setup(t)
	ctx := t.Context()
	s.ServerKey = config.ZernioKey{InstanceAPIKey: "operator-key", InstancePlatforms: []string{"instagram"}}
	_, err := s.DB.ExecContext(ctx, "UPDATE workspace_members SET role='approver' WHERE workspace_id='one'")
	require.NoError(t, err)
	_, err = s.Settings(ctx, actor, "one")
	require.ErrorIs(t, err, ErrForbidden)
	remote.profiles = []zernio.Profile{
		{ID: "p2", Name: "Two", ExternalID: "openpost-managed-two"},
		{ID: "p1", Name: "One", ExternalID: "openpost-managed-one"},
	}
	// Interleave two initial launches before the first binding is saved.
	var otherState string
	remote.during = func() {
		remote.during = nil
		otherState = begin(t, s, actor, "instagram")
	}
	first := begin(t, s, actor, "instagram")
	require.NotEqual(t, first, otherState)
	require.Equal(t, "p1", remote.result.ProfileID)
	require.Zero(t, remote.created)
	a, err := s.Complete(ctx, actor, first)
	require.NoError(t, err)
	require.Len(t, a, 1)
	again, err := s.Complete(ctx, actor, otherState)
	require.NoError(t, err)
	require.Len(t, again, 1)
	require.Equal(t, a[0].ID, again[0].ID)

	_, err = s.Start(ctx, actor, "two", "instagram", "", "https://openpost.test/app")
	require.NoError(t, err)
	require.Equal(t, "p2", remote.result.ProfileID)
	u, err := url.Parse(remote.redirect)
	require.NoError(t, err)
	state := u.Query().Get("zernio_state")
	_, err = s.Complete(ctx, actor, state)
	require.ErrorIs(t, err, ErrConflict, "the returned account still belongs to the first profile")
	remote.accounts[0].ProfileID = "p2"
	remote.accounts[0].ID = "z3"
	remote.accounts[0].PlatformUserID = "ig3"
	remote.result.AccountIDs = []string{"z3"}
	b, err := s.Complete(ctx, actor, state)
	require.NoError(t, err)
	require.Len(t, b, 1)
	require.Equal(t, "two", b[0].WorkspaceID)
	require.NotEqual(t, a[0].PublishingConnectionID, b[0].PublishingConnectionID)
	require.NoError(t, s.markRevoked(ctx, s.DB, *a[0], "operator-key"))
	_, err = s.credential(ctx, s.DB, *a[0])
	require.ErrorIs(t, err, ErrCredential)
	key, err := s.credential(ctx, s.DB, *b[0])
	require.NoError(t, err)
	require.Equal(t, "operator-key", key)
}
