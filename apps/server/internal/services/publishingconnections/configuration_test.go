package publishingconnections

import (
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform/zernio"
	"github.com/openpost/backend/internal/services/dataretention"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/stretchr/testify/require"
)

// Before profile-based logins, each imported account carried its own profile.
func legacyConnection(t *testing.T) (Service, workspaceaccess.ActorFacts, *loginClient) {
	t.Helper()
	s, admin, remote := setup(t)
	configure(t, s, admin, "original-key")
	_, err := s.DB.ExecContext(t.Context(), "UPDATE publishing_connections SET profile_id='', profile_name='', enabled_platforms='{}' WHERE workspace_id='one'")
	require.NoError(t, err)
	return s, admin, remote
}

func TestLegacySingleProfile(t *testing.T) {
	s, admin, remote := legacyConnection(t)
	ctx := t.Context()
	settings, err := s.Settings(ctx, admin, "one")
	require.NoError(t, err)
	require.Equal(t, "p1", settings.ProfileID)
	options, err := s.ConnectionOptions(ctx, admin, "one")
	require.NoError(t, err)
	require.Empty(t, options)

	err = s.Configure(ctx, admin, "one", "replacement", "", []string{"instagram"})
	require.Zero(t, remote.created)
	require.NoError(t, err)
	settings, err = s.Settings(ctx, admin, "one")
	require.NoError(t, err)
	require.Equal(t, "One", settings.ProfileName)
}

func TestLegacyMultipleProfiles(t *testing.T) {
	s, admin, remote := legacyConnection(t)
	ctx := t.Context()
	remote.accounts[1].ProfileID = "p2"
	_, err := s.DB.ExecContext(ctx, `UPDATE social_accounts SET backend_profile_id='p2' WHERE backend_account_id='z2'`)
	require.NoError(t, err)
	remote.profiles = append(remote.profiles, zernio.Profile{ID: "other", Name: "Other"})
	settings, err := s.Settings(ctx, admin, "one")
	require.NoError(t, err)
	require.True(t, settings.ExistingProfileRequired)
	networks := []string{"linkedin", "instagram"}
	save := func(profile string) error { return s.Configure(ctx, admin, "one", "replacement", profile, networks) }

	require.ErrorIs(t, save(""), ErrConflict)
	require.Zero(t, remote.created)
	require.ErrorIs(t, save("other"), ErrConflict)
	profiles, err := s.Profiles(ctx, admin, "one", "replacement")
	require.NoError(t, err)
	require.Equal(t, remote.profiles[:2], profiles)
	remote.profiles = remote.profiles[2:]
	_, err = s.Profiles(ctx, admin, "one", "unrelated-key")
	require.ErrorIs(t, err, ErrConflict)

	// A key scoped only to the selected login profile cannot replace the old key.
	remote.profiles = profiles[1:]
	require.ErrorIs(t, save("p2"), ErrConflict)
	c, err := load(ctx, s.DB, "one")
	require.NoError(t, err)
	key, err := s.key(c)
	require.NoError(t, err)
	require.Equal(t, "original-key", key)
	require.Empty(t, c.ProfileID)

	remote.profiles = profiles
	remote.lookups = nil
	require.NoError(t, save("p2"))
	require.ElementsMatch(t, []zernio.Connection{
		{Status: "connected", ProfileID: "p1", Platform: "instagram", AccountIDs: []string{"z1"}},
		{Status: "connected", ProfileID: "p2", Platform: "linkedin", AccountIDs: []string{"z2"}},
	}, remote.lookups)
	require.NoError(t, s.Configure(ctx, admin, "one", "next-key", "", networks))
	begin(t, s, admin, "linkedin")
	require.Equal(t, "p2", remote.result.ProfileID)
	for _, d := range remote.accounts {
		var a models.SocialAccount
		require.NoError(t, s.DB.NewSelect().Model(&a).Where("backend_account_id=?", d.ID).Scan(ctx))
		require.Equal(t, d.ProfileID, a.BackendProfileID)
		key, err := s.credential(ctx, s.DB, a)
		require.NoError(t, err)
		require.Equal(t, "next-key", key)
	}

	require.NoError(t, Disconnect(ctx, s.DB, admin, "one"))
	require.NoError(t, save("p1"))
	rows, err := s.Complete(ctx, admin, begin(t, s, admin, "instagram"))
	require.NoError(t, err)
	require.Len(t, rows, 1)
	require.Equal(t, "z1", rows[0].BackendAccountID)
	require.ErrorIs(t, save("other"), ErrConflict)
	require.ErrorIs(t, s.Configure(ctx, admin, "two", "another-key", "p1", networks), ErrConflict)
	require.NoError(t, save(""))
	options, err := s.ConnectionOptions(ctx, admin, "one")
	require.NoError(t, err)
	require.Equal(t, networks, options)
}

func TestRetiringLastAccountKeepsItsImportedProfileReserved(t *testing.T) {
	s, admin, remote := legacyConnection(t)
	ctx := t.Context()
	remote.accounts[1].ProfileID = "p2"
	_, err := s.DB.ExecContext(ctx, `UPDATE social_accounts SET backend_profile_id='p2' WHERE backend_account_id='z2'`)
	require.NoError(t, err)
	require.NoError(t, s.Configure(ctx, admin, "one", "replacement", "p2", []string{"linkedin"}))
	_, err = s.DB.ExecContext(ctx, `UPDATE social_accounts SET platform='youtube', is_active=false, account_id=?, capability_state_json='{}' WHERE backend_account_id='z1'`, dataretention.RetiredYouTubeIdentity("one", "channel"))
	require.NoError(t, err)
	require.ErrorIs(t, s.Configure(ctx, admin, "two", "other-key", "p1", []string{"instagram"}), ErrConflict)
}

func TestLegacyRedactedProfile(t *testing.T) {
	s, admin, remote := legacyConnection(t)
	ctx := t.Context()
	_, err := s.DB.ExecContext(ctx, `UPDATE social_accounts SET platform='youtube', is_active=false, account_id=?, capability_state_json='{}' WHERE backend_account_id='z2'`, dataretention.RetiredYouTubeIdentity("one", "channel"))
	require.NoError(t, err)
	require.NoError(t, s.Configure(ctx, admin, "one", "replacement", "", nil))
	require.Zero(t, remote.created)
	var retired models.SocialAccount
	require.NoError(t, s.DB.NewSelect().Model(&retired).Where("backend_account_id='z2'").Scan(ctx))
	require.False(t, retired.IsActive)
	require.JSONEq(t, "{}", retired.CapabilityState)
}

func TestLegacyMissingActiveProfile(t *testing.T) {
	s, admin, remote := legacyConnection(t)
	ctx := t.Context()
	_, err := s.DB.ExecContext(ctx, "UPDATE social_accounts SET backend_profile_id=''")
	require.NoError(t, err)
	require.ErrorIs(t, s.Configure(ctx, admin, "one", "replacement", "", nil), ErrConflict)
	require.Zero(t, remote.created)
}
