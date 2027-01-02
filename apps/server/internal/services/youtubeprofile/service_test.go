package youtubeprofile

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/openpost/backend/internal/inflight"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/openpost/backend/internal/services/dataretention"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type profileAdapter struct {
	platform.Adapter
	profile *platform.UserProfile
	err     error
	hook    func()
}

func (a profileAdapter) RefreshAccountMetadata(context.Context, string, platform.AccountMetadataRequest) (*platform.UserProfile, error) {
	if a.hook != nil {
		a.hook()
	}
	return a.profile, a.err
}
func fixture(t *testing.T) (*Service, *bun.DB, models.SocialAccount) {
	t.Helper()
	db := testdb.New(t)
	now := time.Date(2026, 11, 2, 12, 0, 0, 0, time.UTC)
	for _, m := range []any{&models.Organization{ID: "org", Name: "Org"}, &models.Workspace{ID: "ws", OrganizationID: "org", Name: "WS"}} {
		_, err := db.NewInsert().Model(m).Exec(t.Context())
		require.NoError(t, err)
	}
	account := models.SocialAccount{ID: "a", WorkspaceID: "ws", Platform: "youtube", Slug: "a", AccountID: "channel", AccountUsername: "Old", AccountAvatarURL: "/avatars/avatar_account_old.png", AccessTokenEnc: []byte{}, IsActive: true, ProfileFetchedAt: now.Add(-22 * 24 * time.Hour)}
	_, err := db.NewInsert().Model(&account).Exec(t.Context())
	require.NoError(t, err)
	s := NewService(db, nil, nil)
	s.now = func() time.Time { return now }
	return s, db, account
}

func TestSweepQueuesExpiredProfilesWithoutAnalyticsEnabled(t *testing.T) {
	s, db, a := fixture(t)
	fresh := a
	fresh.ID = "fresh"
	fresh.Slug = "fresh"
	fresh.AccountID = "fresh-channel"
	fresh.ProfileFetchedAt = s.now().Add(-RefreshAge + time.Hour)
	_, err := db.NewInsert().Model(&fresh).Exec(t.Context())
	require.NoError(t, err)
	require.NoError(t, s.HandleJob(t.Context(), jobregistry.TypeYouTubeProfileSweep, "{}"))
	var jobs []models.Job
	require.NoError(t, db.NewSelect().Model(&jobs).Where("type = ?", jobregistry.TypeYouTubeProfileAccount).Scan(t.Context()))
	require.Len(t, jobs, 1)
	require.Contains(t, jobs[0].Payload, `"account_id": "a"`)
	var next []models.Job
	require.NoError(t, db.NewSelect().Model(&next).Where("type = ?", jobregistry.TypeYouTubeProfileSweep).Scan(t.Context()))
	require.Len(t, next, 1)
	require.True(t, next[0].RunAt.Equal(s.now().Add(time.Hour)))
}

func TestGrantRevokedDuringFetchCannotRenewProfile(t *testing.T) {
	s, db, a := fixture(t)
	grant := models.OAuthGrant{ID: "grant", WorkspaceID: a.WorkspaceID, Provider: "youtube", AccessTokenEnc: []byte{}, ValidationStatus: "valid"}
	_, err := db.NewInsert().Model(&grant).Exec(t.Context())
	require.NoError(t, err)
	a.OAuthGrantID = grant.ID
	_, err = db.NewUpdate().Model(&a).Column("oauth_grant_id").WherePK().Exec(t.Context())
	require.NoError(t, err)
	adapter := profileAdapter{profile: &platform.UserProfile{ID: a.AccountID, Username: "New"}, hook: func() {
		_, err := db.NewUpdate().Model((*models.OAuthGrant)(nil)).Set("validation_status = ?", "revoked").Set("revoked_at = ?", s.now()).Where("id = ?", grant.ID).Exec(t.Context())
		require.NoError(t, err)
	}}
	require.Error(t, s.Refresh(t.Context(), "user", a, adapter, "token"))
	var got models.SocialAccount
	require.NoError(t, db.NewSelect().Model(&got).Where("id = ?", a.ID).Scan(t.Context()))
	require.True(t, a.ProfileFetchedAt.Equal(got.ProfileFetchedAt))
	require.Equal(t, "Old", got.AccountUsername)
}

type profileTokenSource func(context.Context, string) (string, error)

func (f profileTokenSource) GetValidAccessToken(ctx context.Context, id string) (string, error) {
	return f(ctx, id)
}
func attachGrant(t *testing.T, s *Service, db *bun.DB, a models.SocialAccount) models.SocialAccount {
	t.Helper()
	grant := models.OAuthGrant{ID: "grant", WorkspaceID: a.WorkspaceID, Provider: "youtube", AccessTokenEnc: []byte("credential"), RefreshTokenEnc: []byte("refresh"), TokenVersion: 1, ValidationStatus: "valid"}
	_, err := db.NewInsert().Model(&grant).Exec(t.Context())
	require.NoError(t, err)
	a.OAuthGrantID = grant.ID
	_, err = db.NewUpdate().Model(&a).Column("oauth_grant_id").WherePK().Exec(t.Context())
	require.NoError(t, err)
	s.tokens = profileTokenSource(func(context.Context, string) (string, error) { return "token", nil })
	return a
}
func TestUnauthorizedProfileRetiresAtDeadline(t *testing.T) {
	s, db, a := fixture(t)
	a = attachGrant(t, s, db, a)
	platformtest.Add(&s.Adapters, "youtube", profileAdapter{err: &platform.HTTPError{StatusCode: 401}})
	require.Error(t, s.HandleJob(t.Context(), jobregistry.TypeYouTubeProfileAccount, `{"account_id":"a"}`))
	var got models.SocialAccount
	require.NoError(t, db.NewSelect().Model(&got).Where("id = ?", a.ID).Scan(t.Context()))
	require.False(t, got.IsActive)
	var grant models.OAuthGrant
	require.NoError(t, db.NewSelect().Model(&grant).Where("id = ?", a.OAuthGrantID).Scan(t.Context()))
	require.Equal(t, "revoked", grant.ValidationStatus)
	require.Empty(t, grant.AccessTokenEnc)
	require.Empty(t, grant.RefreshTokenEnc)
	require.False(t, got.ProfileFetchedAt.After(a.ProfileFetchedAt), "an authorization failure cannot renew retention")
}
func TestOldUnauthorizedResponseCannotInvalidateRotatedGrant(t *testing.T) {
	s, db, a := fixture(t)
	a = attachGrant(t, s, db, a)
	platformtest.Add(&s.Adapters, "youtube", profileAdapter{err: &platform.HTTPError{StatusCode: 401}, hook: func() {
		_, err := db.NewUpdate().Model((*models.OAuthGrant)(nil)).Set("token_version = token_version + 1").Where("id = ?", a.OAuthGrantID).Exec(t.Context())
		require.NoError(t, err)
	}})
	require.Error(t, s.HandleJob(t.Context(), jobregistry.TypeYouTubeProfileAccount, `{"account_id":"a"}`))
	var grant models.OAuthGrant
	require.NoError(t, db.NewSelect().Model(&grant).Where("id = ?", a.OAuthGrantID).Scan(t.Context()))
	require.Equal(t, "valid", grant.ValidationStatus)
	require.EqualValues(t, 2, grant.TokenVersion)
	require.Equal(t, []byte("credential"), grant.AccessTokenEnc)
	var got models.SocialAccount
	require.NoError(t, db.NewSelect().Model(&got).Where("id = ?", a.ID).Scan(t.Context()))
	require.True(t, got.IsActive)
	require.True(t, a.ProfileFetchedAt.Equal(got.ProfileFetchedAt))
}
func TestUnauthorizedBeforeDeadlineDoesNotRetireOrRenewProfile(t *testing.T) {
	s, db, a := fixture(t)
	a.ProfileFetchedAt = s.now().Add(-RefreshAge)
	_, err := db.NewUpdate().Model(&a).Column("profile_fetched_at").WherePK().Exec(t.Context())
	require.NoError(t, err)
	a = attachGrant(t, s, db, a)
	platformtest.Add(&s.Adapters, "youtube", profileAdapter{err: &platform.HTTPError{StatusCode: 401}})
	require.Error(t, s.HandleJob(t.Context(), jobregistry.TypeYouTubeProfileAccount, `{"account_id":"a"}`))
	var grant models.OAuthGrant
	require.NoError(t, db.NewSelect().Model(&grant).Where("id = ?", a.OAuthGrantID).Scan(t.Context()))
	require.Equal(t, "refresh_failed", grant.ValidationStatus)
	var got models.SocialAccount
	require.NoError(t, db.NewSelect().Model(&got).Where("id = ?", a.ID).Scan(t.Context()))
	require.True(t, got.IsActive)
	require.True(t, a.ProfileFetchedAt.Equal(got.ProfileFetchedAt))
}

func TestMissingPermissionDoesNotInvalidateGrant(t *testing.T) {
	s, db, a := fixture(t)
	a = attachGrant(t, s, db, a)
	platformtest.Add(&s.Adapters, "youtube", profileAdapter{err: &platform.HTTPError{StatusCode: 403}})
	require.Error(t, s.HandleJob(t.Context(), jobregistry.TypeYouTubeProfileAccount, `{"account_id":"a"}`))
	var grant models.OAuthGrant
	require.NoError(t, db.NewSelect().Model(&grant).Where("id = ?", a.OAuthGrantID).Scan(t.Context()))
	require.Equal(t, "valid", grant.ValidationStatus)
	require.Equal(t, []byte("credential"), grant.AccessTokenEnc)
	var got models.SocialAccount
	require.NoError(t, db.NewSelect().Model(&got).Where("id = ?", a.ID).Scan(t.Context()))
	require.True(t, got.IsActive)
	require.True(t, a.ProfileFetchedAt.Equal(got.ProfileFetchedAt))
}
func TestOldUnauthorizedResponseCannotInvalidateFreshProfile(t *testing.T) {
	s, db, a := fixture(t)
	a = attachGrant(t, s, db, a)
	platformtest.Add(&s.Adapters, "youtube", profileAdapter{err: &platform.HTTPError{StatusCode: 401}, hook: func() {
		_, err := db.NewUpdate().Model((*models.SocialAccount)(nil)).Set("profile_fetched_at = ?", s.now()).Where("id = ?", a.ID).Exec(t.Context())
		require.NoError(t, err)
	}})
	require.Error(t, s.HandleJob(t.Context(), jobregistry.TypeYouTubeProfileAccount, `{"account_id":"a"}`))
	var grant models.OAuthGrant
	require.NoError(t, db.NewSelect().Model(&grant).Where("id = ?", a.OAuthGrantID).Scan(t.Context()))
	require.Equal(t, "valid", grant.ValidationStatus)
	var got models.SocialAccount
	require.NoError(t, db.NewSelect().Model(&got).Where("id = ?", a.ID).Scan(t.Context()))
	require.True(t, got.IsActive)
	require.True(t, s.now().Equal(got.ProfileFetchedAt))
}

func TestSweepPurgesAndQueuesRefreshesAfterRetentionError(t *testing.T) {
	s, db, a := fixture(t)
	ctx := t.Context()
	now := s.now()

	for _, row := range []any{
		&models.Workspace{ID: "ws-broken", OrganizationID: "org", Name: "Broken"},
		&models.OAuthGrant{ID: "grant-broken", WorkspaceID: "ws-broken", Provider: "youtube", AccessTokenEnc: []byte{}, ValidationStatus: "revoked", RevokedAt: now},
		&models.SocialAccount{
			ID: "broken", WorkspaceID: "ws-broken", Platform: "youtube", Slug: "broken",
			AccountID: "ch-broken", AccountUsername: "Broken", OAuthGrantID: "grant-broken",
			AccessTokenEnc: []byte{}, IsActive: true, ProfileFetchedAt: now,
		},
		&models.AnalyticsAccountSnapshot{
			ID: "expired-snap", WorkspaceID: a.WorkspaceID, SocialAccountID: a.ID,
			Platform: "youtube", MetricsJSON: `{"followers":1}`, CapturedAt: now.Add(-23 * 24 * time.Hour),
		},
	} {
		_, err := db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}
	_, err := db.ExecContext(ctx, `
		CREATE FUNCTION fail_broken_yt_update() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN
			IF OLD.id = 'broken' THEN
				RAISE EXCEPTION 'forced youtube retention failure';
			END IF;
			RETURN NEW;
		END;
		$$;
		CREATE TRIGGER fail_broken_yt_update_trg
			BEFORE UPDATE ON social_accounts FOR EACH ROW EXECUTE FUNCTION fail_broken_yt_update();
	`)
	require.NoError(t, err)

	err = s.HandleJob(ctx, jobregistry.TypeYouTubeProfileSweep, "{}")
	require.ErrorContains(t, err, "forced youtube retention failure")

	snapCount, err := db.NewSelect().Model((*models.AnalyticsAccountSnapshot)(nil)).Where("id = ?", "expired-snap").Count(ctx)
	require.NoError(t, err)
	require.Zero(t, snapCount, "expired YouTube cache must still be purged after a retention error")

	var jobs []models.Job
	require.NoError(t, db.NewSelect().Model(&jobs).Where("type = ?", jobregistry.TypeYouTubeProfileAccount).Scan(ctx))
	require.Len(t, jobs, 1, "healthy YouTube profile refresh must still be enqueued")
	require.Contains(t, jobs[0].Payload, `"account_id": "a"`)
}

func TestSweepAndAccountJobSkipZernioYouTubeAccounts(t *testing.T) {
	s, db, _ := fixture(t)
	ctx := t.Context()
	_, err := db.ExecContext(ctx, "INSERT INTO publishing_connections (id, workspace_id, backend, backend_user_id, backend_workspace_id) VALUES ('pc-yt','ws','zernio','u','w')")
	require.NoError(t, err)
	zernioYT := models.SocialAccount{
		ID: "yt-zernio", WorkspaceID: "ws", Platform: "youtube", Slug: "yt-zernio",
		AccountID: "ch-zernio", AccountUsername: "Zernio Channel", AccountAvatarURL: "https://example.test/avatar.png",
		AccessTokenEnc: []byte{}, PublishingConnectionID: "pc-yt", PublishingBackend: models.PublishingBackendZernio,
		BackendAccountID: "z-yt-1", IsActive: true,
	}
	_, err = db.NewInsert().Model(&zernioYT).Exec(ctx)
	require.NoError(t, err)

	s.tokens = profileTokenSource(func(context.Context, string) (string, error) {
		t.Fatal("Zernio YouTube account must not request a direct OAuth token")
		return "", nil
	})
	platformtest.Add(&s.Adapters, "youtube", profileAdapter{profile: &platform.UserProfile{ID: "ch-zernio", Username: "Refreshed"}})

	require.NoError(t, s.HandleJob(ctx, jobregistry.TypeYouTubeProfileSweep, "{}"))
	var jobs []models.Job
	require.NoError(t, db.NewSelect().Model(&jobs).Where("type = ? AND dedupe_key = ?", jobregistry.TypeYouTubeProfileAccount, "yt-zernio").Scan(ctx))
	require.Empty(t, jobs, "Zernio YouTube account must not be queued for direct profile refresh")

	require.NoError(t, s.HandleJob(ctx, jobregistry.TypeYouTubeProfileAccount, `{"account_id":"yt-zernio"}`))

	var got models.SocialAccount
	require.NoError(t, db.NewSelect().Model(&got).Where("id = ?", "yt-zernio").Scan(ctx))
	require.True(t, got.IsActive)
	require.Equal(t, "Zernio Channel", got.AccountUsername)
	require.Equal(t, "https://example.test/avatar.png", got.AccountAvatarURL)
	require.Equal(t, "ch-zernio", got.AccountID)
}

type profileAvatarCache struct{ caller string }

func (c *profileAvatarCache) CacheAvatar(ctx context.Context, caller, _, _ string) (string, error) {
	c.caller = caller
	release, err := inflight.AcquireDownload(ctx, caller)
	if err != nil {
		return "", err
	}
	defer release()
	return "/avatars/avatar_account_new.png", nil
}
func (*profileAvatarCache) Delete(context.Context, string) error { return nil }

func TestYouTubeProfileWithoutGrantUsesWorkspaceForAvatar(t *testing.T) {
	s, db, a := fixture(t)
	s.tokens = profileTokenSource(func(context.Context, string) (string, error) { return "token", nil })
	cache := &profileAvatarCache{}
	s.SetAvatarCache(cache)
	platformtest.Add(&s.Adapters, "youtube", profileAdapter{profile: &platform.UserProfile{ID: a.AccountID, Username: "New", AvatarURL: "https://cdn.example/avatar.png"}})
	require.NoError(t, s.HandleJob(t.Context(), jobregistry.TypeYouTubeProfileAccount, `{"account_id":"a"}`))
	require.Equal(t, a.WorkspaceID, cache.caller)
	require.NoError(t, db.NewSelect().Model(&a).WherePK().Scan(t.Context()))
	require.Equal(t, "New", a.AccountUsername)
}

// brokenPhotoCache stands for a channel photo that cannot be copied.
type brokenPhotoCache struct{}

func (brokenPhotoCache) CacheAvatar(context.Context, string, string, string) (string, error) {
	return "", errors.New("profile photo URL returned HTTP 404")
}
func (brokenPhotoCache) Delete(context.Context, string) error { return nil }

func TestChannelKeepsItsNameWhenItsPhotoCannotBeCopied(t *testing.T) {
	for _, test := range []struct {
		name  string
		age   time.Duration
		photo string
		// renewed says whether the profile counts as new, which ends the retries.
		renewed bool
	}{
		{"the current photo may still be kept", dataretention.YouTubeCacheAge - 3*time.Hour, "/avatars/avatar_account_old.png", false},
		{"the current photo is about to expire", dataretention.YouTubeCacheAge - time.Hour, "", true},
	} {
		t.Run(test.name, func(t *testing.T) {
			s, db, a := fixture(t)
			fetchedAt := s.now().Add(-test.age)
			_, err := db.NewUpdate().Model(&a).Set("profile_fetched_at = ?", fetchedAt).WherePK().Exec(t.Context())
			require.NoError(t, err)
			s.tokens = profileTokenSource(func(context.Context, string) (string, error) { return "token", nil })
			s.SetAvatarCache(brokenPhotoCache{})
			platformtest.Add(&s.Adapters, "youtube", profileAdapter{profile: &platform.UserProfile{ID: a.AccountID, Username: "New", AvatarURL: "https://cdn.example/avatar.png"}})

			require.NoError(t, s.HandleJob(t.Context(), jobregistry.TypeYouTubeProfileAccount, `{"account_id":"a"}`))

			require.NoError(t, db.NewSelect().Model(&a).WherePK().Scan(t.Context()))
			require.Equal(t, "New", a.AccountUsername)
			require.Equal(t, test.photo, a.AccountAvatarURL)
			want := fetchedAt
			if test.renewed {
				want = s.now()
			}
			require.True(t, a.ProfileFetchedAt.Equal(want), "the profile counts as fetched at %s", a.ProfileFetchedAt)
			deletes, err := db.NewSelect().Model((*models.Job)(nil)).Where("type = ?", jobregistry.TypeStorageDelete).Count(t.Context())
			require.NoError(t, err)
			require.Equal(t, test.renewed, deletes == 1)
		})
	}
}

func TestAccountThatChangedMeanwhileKeepsItsPhoto(t *testing.T) {
	s, db, a := fixture(t)
	fetchedAt := s.now().Add(-RefreshAge - time.Hour)
	_, err := db.NewUpdate().Model(&a).Set("profile_fetched_at = ?", fetchedAt).WherePK().Exec(t.Context())
	require.NoError(t, err)
	a.ProfileFetchedAt = fetchedAt
	s.SetAvatarCache(brokenPhotoCache{})
	adapter := profileAdapter{
		profile: &platform.UserProfile{ID: a.AccountID, Username: "New", AvatarURL: "https://cdn.example/avatar.png"},
		hook: func() {
			_, err := db.NewUpdate().Model((*models.SocialAccount)(nil)).Set("account_username = 'Renamed'").Where("id = 'a'").Exec(t.Context())
			require.NoError(t, err)
		},
	}

	require.ErrorIs(t, s.Refresh(t.Context(), "user", a, adapter, "token"), ErrAccountChanged)

	deletes, err := db.NewSelect().Model((*models.Job)(nil)).Where("type = ?", jobregistry.TypeStorageDelete).Count(t.Context())
	require.NoError(t, err)
	require.Zero(t, deletes, "the photo the account still shows must not be removed")
}
