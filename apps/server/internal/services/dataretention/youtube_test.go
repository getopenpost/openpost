package dataretention

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func TestClearRevokedYouTubeMetadataIsolatesFailures(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 11, 2, 12, 0, 0, 0, time.UTC)

	t.Run("a failing account does not stop the others", func(t *testing.T) {
		t.Parallel()
		db := testdb.New(t)
		ctx := t.Context()
		for _, row := range []any{
			&models.User{ID: "u1", Email: "yt@example.test", PasswordHash: "hash", CreatedAt: now},
			&models.Organization{ID: "org", Name: "Org"},
			&models.Workspace{ID: "ws-fail", OrganizationID: "org", Name: "Fail"},
			&models.Workspace{ID: "ws-ok", OrganizationID: "org", Name: "OK"},
			&models.OAuthGrant{ID: "grant-fail", WorkspaceID: "ws-fail", Provider: "youtube", AccessTokenEnc: []byte{}, ValidationStatus: "revoked", RevokedAt: now},
			&models.OAuthGrant{ID: "grant-ok", WorkspaceID: "ws-ok", Provider: "youtube", AccessTokenEnc: []byte{}, ValidationStatus: "revoked", RevokedAt: now},
			&models.SocialAccount{
				ID: "acc-fail", WorkspaceID: "ws-fail", Platform: "youtube", Slug: "fail",
				AccountID: "ch-fail", AccountUsername: "Fail", OAuthGrantID: "grant-fail",
				AccessTokenEnc: []byte("tok"), IsActive: true, ProfileFetchedAt: now,
			},
			&models.SocialAccount{
				ID: "acc-ok", WorkspaceID: "ws-ok", Platform: "youtube", Slug: "ok",
				AccountID: "ch-ok", AccountUsername: "Revoked", AccountAvatarURL: "/avatars/avatar_ok.png",
				OAuthGrantID: "grant-ok", AccessTokenEnc: []byte("tok"), IsActive: true, ProfileFetchedAt: now,
			},
			&models.OAuthAccountSelection{
				ID: "sel-expired", UserID: "u1", WorkspaceID: "ws-ok", Platform: "youtube",
				AccessTokenEnc: []byte("secret"), OptionsJSON: `[]`, ExpiresAt: now.Add(-time.Minute),
			},
		} {
			_, err := db.NewInsert().Model(row).Exec(ctx)
			require.NoError(t, err)
		}
		_, err := db.ExecContext(ctx, `
			CREATE FUNCTION fail_acc_update() RETURNS trigger LANGUAGE plpgsql AS $$
			BEGIN
				IF OLD.id = 'acc-fail' THEN
					RAISE EXCEPTION 'forced retention error';
				END IF;
				RETURN NEW;
			END;
			$$;
			CREATE TRIGGER fail_acc_update_trg
				BEFORE UPDATE ON social_accounts FOR EACH ROW EXECUTE FUNCTION fail_acc_update();
		`)
		require.NoError(t, err)

		err = ClearRevokedYouTubeMetadata(ctx, db, now, "")
		require.ErrorContains(t, err, "forced retention error", "retention errors must be returned, never swallowed")

		var ok models.SocialAccount
		require.NoError(t, db.NewSelect().Model(&ok).Where("id = ?", "acc-ok").Scan(ctx))
		require.False(t, ok.IsActive, "later revoked account must still be retired after an earlier account errors")
		require.Empty(t, ok.AccountUsername)
		require.Equal(t, RetiredYouTubeIdentity("ws-ok", "ch-ok"), ok.AccountID)

		selCount, err := db.NewSelect().Model((*models.OAuthAccountSelection)(nil)).Where("id = ?", "sel-expired").Count(ctx)
		require.NoError(t, err)
		require.Zero(t, selCount, "authorization cache cleanup must still run after a per-account error")
	})

	t.Run("deleted workspace is treated as nothing to do", func(t *testing.T) {
		t.Parallel()
		// NewNoFK lets us seed an account whose workspace no longer exists,
		// reproducing a workspace deleted between the account scan and WithWorkspace.
		db := testdb.NewNoFK(t)
		ctx := t.Context()
		for _, row := range []any{
			&models.Organization{ID: "org", Name: "Org"},
			&models.Workspace{ID: "ws-live", OrganizationID: "org", Name: "Live"},
			&models.SocialAccount{
				ID: "acc-gone-ws", WorkspaceID: "ws-deleted", Platform: "youtube", Slug: "gone",
				AccountID: "ch-gone", AccountUsername: "Gone", AccessTokenEnc: []byte{}, ProfileFetchedAt: now.Add(-30 * 24 * time.Hour),
			},
			&models.SocialAccount{
				ID: "acc-live", WorkspaceID: "ws-live", Platform: "youtube", Slug: "live",
				AccountID: "ch-live", AccountUsername: "Stale", AccessTokenEnc: []byte{}, ProfileFetchedAt: now.Add(-30 * 24 * time.Hour),
			},
		} {
			_, err := db.NewInsert().Model(row).Exec(ctx)
			require.NoError(t, err)
		}
		_, err := db.NewUpdate().Model((*models.SocialAccount)(nil)).Set("is_active = ?", false).Where("id IN (?)", bun.List([]string{"acc-gone-ws", "acc-live"})).Exec(ctx)
		require.NoError(t, err)

		require.NoError(t, ClearRevokedYouTubeMetadata(ctx, db, now, ""))

		var live models.SocialAccount
		require.NoError(t, db.NewSelect().Model(&live).Where("id = ?", "acc-live").Scan(ctx))
		require.Empty(t, live.AccountUsername)
		require.Equal(t, RetiredYouTubeIdentity("ws-live", "ch-live"), live.AccountID)
	})
}
