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

	t.Run("active Zernio YouTube accounts stay untouched while disconnected ones are retired and purged", func(t *testing.T) {
		t.Parallel()
		db := testdb.New(t)
		ctx := t.Context()
		for _, row := range []any{
			&models.Organization{ID: "org-z", Name: "Org"},
			&models.Workspace{ID: "ws-z", OrganizationID: "org-z", Name: "WS"},
		} {
			_, err := db.NewInsert().Model(row).Exec(ctx)
			require.NoError(t, err)
		}
		_, err := db.ExecContext(ctx, "INSERT INTO publishing_connections (id, workspace_id, backend, backend_user_id, backend_workspace_id) VALUES ('pc-z','ws-z','zernio','u','w')")
		require.NoError(t, err)
		_, err = db.NewInsert().Model(&models.SocialAccount{
			ID: "acc-zernio-yt-active", WorkspaceID: "ws-z", Platform: "youtube", Slug: "zernio-yt-active",
			AccountID: "ch-zernio-active", AccountUsername: "Creator Channel", AccountAvatarURL: "https://example.test/yt.png",
			AccessTokenEnc: []byte{}, PublishingConnectionID: "pc-z", PublishingBackend: models.PublishingBackendZernio,
			BackendAccountID: "z-yt-1", IsActive: true,
		}).Exec(ctx)
		require.NoError(t, err)
		_, err = db.NewInsert().Model(&models.SocialAccount{
			ID: "acc-zernio-yt-off", WorkspaceID: "ws-z", Platform: "youtube", Slug: "zernio-yt-off",
			AccountID: "ch-zernio-off", AccountUsername: "Disconnected Channel", AccountAvatarURL: "https://example.test/yt-off.png",
			AccessTokenEnc: []byte{}, PublishingConnectionID: "pc-z", PublishingBackend: models.PublishingBackendZernio,
			BackendAccountID: "z-yt-2", IsActive: true,
		}).Exec(ctx)
		require.NoError(t, err)
		_, err = db.NewUpdate().Model((*models.SocialAccount)(nil)).Set("is_active = ?", false).Where("id = ?", "acc-zernio-yt-off").Exec(ctx)
		require.NoError(t, err)

		for _, row := range []any{
			&models.ExternalPostEngagementSyncState{
				ID: "ext-z-active", WorkspaceID: "ws-z", SocialAccountID: "acc-zernio-yt-active",
				Platform: "youtube", ExternalPostID: "vid-active",
				MetadataFetchedAt: now.Add(-time.Hour), CreatedAt: now.Add(-time.Hour), UpdatedAt: now,
			},
			&models.ExternalPostEngagementSyncState{
				ID: "ext-z-off", WorkspaceID: "ws-z", SocialAccountID: "acc-zernio-yt-off",
				Platform: "youtube", ExternalPostID: "vid-off",
				MetadataFetchedAt: now.Add(-time.Hour), CreatedAt: now.Add(-time.Hour), UpdatedAt: now,
			},
			&models.ZernioWebhookReceipt{
				ID: "rcpt-z-active", EventID: "evt-z-active", EventType: "comment.received",
				PublishingConnectionID: "pc-z", SocialAccountID: "acc-zernio-yt-active",
				PayloadEncrypted: []byte("enc"), CreatedAt: now.Add(-time.Hour), NextAttemptAt: now,
			},
			&models.ZernioWebhookReceipt{
				ID: "rcpt-z-off", EventID: "evt-z-off", EventType: "comment.received",
				PublishingConnectionID: "pc-z", SocialAccountID: "acc-zernio-yt-off",
				PayloadEncrypted: []byte("enc"), CreatedAt: now.Add(-time.Hour), NextAttemptAt: now,
			},
		} {
			_, err = db.NewInsert().Model(row).Exec(ctx)
			require.NoError(t, err)
		}

		require.NoError(t, ClearRevokedYouTubeMetadata(ctx, db, now, ""))
		require.NoError(t, RetireYouTubeAccount(ctx, db, now, "ws-z", "acc-zernio-yt-active"))

		var active models.SocialAccount
		require.NoError(t, db.NewSelect().Model(&active).Where("id = ?", "acc-zernio-yt-active").Scan(ctx))
		require.True(t, active.IsActive)
		require.Equal(t, "Creator Channel", active.AccountUsername)
		require.Equal(t, "https://example.test/yt.png", active.AccountAvatarURL)
		require.Equal(t, "ch-zernio-active", active.AccountID)

		var off models.SocialAccount
		require.NoError(t, db.NewSelect().Model(&off).Where("id = ?", "acc-zernio-yt-off").Scan(ctx))
		require.False(t, off.IsActive)
		require.Empty(t, off.AccountUsername)
		require.Empty(t, off.AccountAvatarURL)
		require.Equal(t, RetiredYouTubeIdentity("ws-z", "ch-zernio-off"), off.AccountID)

		var extRows []models.ExternalPostEngagementSyncState
		require.NoError(t, db.NewSelect().Model(&extRows).Scan(ctx))
		require.Len(t, extRows, 1)
		require.Equal(t, "ext-z-active", extRows[0].ID)

		var rcptRows []models.ZernioWebhookReceipt
		require.NoError(t, db.NewSelect().Model(&rcptRows).Scan(ctx))
		require.Len(t, rcptRows, 1)
		require.Equal(t, "rcpt-z-active", rcptRows[0].ID)
	})
}

func TestPurgeYouTubeExternalPostCommentsRetention(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)
	expiredAt := now.Add(-YouTubeCacheAge - time.Hour)
	freshAt := now.Add(-YouTubeCacheAge + time.Hour)

	seedAccounts := func(t *testing.T, db *bun.DB) {
		t.Helper()
		ctx := t.Context()
		for _, row := range []any{
			&models.Organization{ID: "org-ext", Name: "Org"},
			&models.Workspace{ID: "ws-ext", OrganizationID: "org-ext", Name: "WS"},
			&models.SocialAccount{
				ID: "acc-yt-1", WorkspaceID: "ws-ext", Platform: "youtube", Slug: "yt-1",
				AccountID: "ch-1", AccessTokenEnc: []byte("tok"), IsActive: true,
			},
			&models.SocialAccount{
				ID: "acc-yt-2", WorkspaceID: "ws-ext", Platform: "youtube", Slug: "yt-2",
				AccountID: "ch-2", AccessTokenEnc: []byte("tok"), IsActive: true,
			},
			&models.SocialAccount{
				ID: "acc-ig-1", WorkspaceID: "ws-ext", Platform: "instagram", Slug: "ig-1",
				AccountID: "ig-1", AccessTokenEnc: []byte("tok"), IsActive: true,
			},
		} {
			_, err := db.NewInsert().Model(row).Exec(ctx)
			require.NoError(t, err)
		}
		_, err := db.ExecContext(ctx, "INSERT INTO publishing_connections (id, workspace_id, backend, backend_user_id, backend_workspace_id) VALUES ('pc-ext','ws-ext','zernio','u','w')")
		require.NoError(t, err)
	}

	t.Run("expires YouTube external post sync states, external_comments cursors, and webhook receipts past 22-day window", func(t *testing.T) {
		t.Parallel()
		db := testdb.New(t)
		ctx := t.Context()
		seedAccounts(t, db)

		for _, row := range []any{
			&models.ExternalPostEngagementSyncState{
				ID: "ext-yt-expired-meta", WorkspaceID: "ws-ext", SocialAccountID: "acc-yt-1",
				Platform: "youtube", ExternalPostID: "vid-old-meta",
				MetadataFetchedAt: expiredAt, CreatedAt: freshAt, UpdatedAt: now,
			},
			&models.ExternalPostEngagementSyncState{
				ID: "ext-yt-expired-created", WorkspaceID: "ws-ext", SocialAccountID: "acc-yt-1",
				Platform: "youtube", ExternalPostID: "vid-old-created",
				CreatedAt: expiredAt, UpdatedAt: now,
			},
			&models.ExternalPostEngagementSyncState{
				ID: "ext-yt-fresh", WorkspaceID: "ws-ext", SocialAccountID: "acc-yt-1",
				Platform: "youtube", ExternalPostID: "vid-fresh",
				MetadataFetchedAt: freshAt, CreatedAt: expiredAt, UpdatedAt: now,
			},
			&models.ExternalPostEngagementSyncState{
				ID: "ext-ig-old", WorkspaceID: "ws-ext", SocialAccountID: "acc-ig-1",
				Platform: "instagram", ExternalPostID: "ig-post-1",
				MetadataFetchedAt: expiredAt, CreatedAt: expiredAt, UpdatedAt: now,
			},
			&models.EngagementAccountSyncState{
				SocialAccountID: "acc-yt-1", Feed: "external_comments", WorkspaceID: "ws-ext",
				Platform: "youtube", Generation: "1", Cursor: "yt-old-cursor",
				CycleStartedAt: expiredAt, Watermark: freshAt, PendingWatermark: expiredAt,
				Status: "ok", ErrorCode: "rate_limited", ErrorMessage: "retry", NextSyncAt: now.Add(time.Hour),
				CreatedAt: expiredAt, UpdatedAt: now,
			},
			&models.EngagementAccountSyncState{
				SocialAccountID: "acc-yt-2", Feed: "external_comments", WorkspaceID: "ws-ext",
				Platform: "youtube", Generation: "1", Cursor: "yt-fresh-cursor",
				CycleStartedAt: freshAt, PendingWatermark: freshAt, CreatedAt: expiredAt, UpdatedAt: now,
			},
			&models.EngagementAccountSyncState{
				SocialAccountID: "acc-yt-1", Feed: "mentions", WorkspaceID: "ws-ext",
				Platform: "youtube", Generation: "1", Cursor: "yt-mentions-cursor",
				CycleStartedAt: expiredAt, CreatedAt: expiredAt, UpdatedAt: now,
			},
			&models.EngagementAccountSyncState{
				SocialAccountID: "acc-ig-1", Feed: "external_comments", WorkspaceID: "ws-ext",
				Platform: "instagram", Generation: "1", Cursor: "ig-cursor",
				CycleStartedAt: expiredAt, CreatedAt: expiredAt, UpdatedAt: now,
			},
			&models.ZernioWebhookReceipt{
				ID: "rcpt-yt-expired", EventID: "evt-yt-expired", EventType: "comment.received",
				PublishingConnectionID: "pc-ext", SocialAccountID: "acc-yt-1",
				PayloadEncrypted: []byte("enc"), CreatedAt: expiredAt, NextAttemptAt: expiredAt,
			},
			&models.ZernioWebhookReceipt{
				ID: "rcpt-yt-fresh", EventID: "evt-yt-fresh", EventType: "comment.received",
				PublishingConnectionID: "pc-ext", SocialAccountID: "acc-yt-1",
				PayloadEncrypted: []byte("enc"), CreatedAt: freshAt, NextAttemptAt: freshAt,
			},
			&models.ZernioWebhookReceipt{
				ID: "rcpt-ig-expired", EventID: "evt-ig-expired", EventType: "comment.received",
				PublishingConnectionID: "pc-ext", SocialAccountID: "acc-ig-1",
				PayloadEncrypted: []byte("enc"), CreatedAt: expiredAt, NextAttemptAt: expiredAt,
			},
		} {
			_, err := db.NewInsert().Model(row).Exec(ctx)
			require.NoError(t, err)
		}

		require.NoError(t, PurgeYouTube(ctx, db, now, "ws-ext", ""))

		var remaining []models.ExternalPostEngagementSyncState
		require.NoError(t, db.NewSelect().Model(&remaining).Order("id ASC").Scan(ctx))
		require.Len(t, remaining, 2)
		require.Equal(t, []string{"ext-ig-old", "ext-yt-fresh"}, []string{remaining[0].ID, remaining[1].ID})

		var ytExpired models.EngagementAccountSyncState
		require.NoError(t, db.NewSelect().Model(&ytExpired).Where("social_account_id = ? AND feed = ?", "acc-yt-1", "external_comments").Scan(ctx))
		require.NotEmpty(t, ytExpired.Generation)
		require.NotEqual(t, "1", ytExpired.Generation, "generation must rotate to fence in-flight workers")
		require.Empty(t, ytExpired.Cursor)
		require.True(t, ytExpired.CycleStartedAt.IsZero())
		require.True(t, ytExpired.PendingWatermark.IsZero())
		require.False(t, ytExpired.Watermark.IsZero(), "routine cursor expiry preserves steady-state watermark")
		require.Equal(t, "ok", ytExpired.Status)

		var ytFresh models.EngagementAccountSyncState
		require.NoError(t, db.NewSelect().Model(&ytFresh).Where("social_account_id = ? AND feed = ?", "acc-yt-2", "external_comments").Scan(ctx))
		require.Equal(t, "1", ytFresh.Generation)
		require.Equal(t, "yt-fresh-cursor", ytFresh.Cursor)
		require.False(t, ytFresh.CycleStartedAt.IsZero())
		require.False(t, ytFresh.PendingWatermark.IsZero())

		var ytMentions models.EngagementAccountSyncState
		require.NoError(t, db.NewSelect().Model(&ytMentions).Where("social_account_id = ? AND feed = ?", "acc-yt-1", "mentions").Scan(ctx))
		require.Equal(t, "yt-mentions-cursor", ytMentions.Cursor)

		var igExt models.EngagementAccountSyncState
		require.NoError(t, db.NewSelect().Model(&igExt).Where("social_account_id = ? AND feed = ?", "acc-ig-1", "external_comments").Scan(ctx))
		require.Equal(t, "ig-cursor", igExt.Cursor)

		var receipts []models.ZernioWebhookReceipt
		require.NoError(t, db.NewSelect().Model(&receipts).Order("id ASC").Scan(ctx))
		require.Len(t, receipts, 2)
		require.Equal(t, []string{"rcpt-ig-expired", "rcpt-yt-fresh"}, []string{receipts[0].ID, receipts[1].ID})
	})

	t.Run("disconnect purges fresh YouTube external post sync states, resets sync state, and deletes webhook receipts for that account only", func(t *testing.T) {
		t.Parallel()
		db := testdb.New(t)
		ctx := t.Context()
		seedAccounts(t, db)

		for _, row := range []any{
			&models.ExternalPostEngagementSyncState{
				ID: "ext-yt-1-fresh", WorkspaceID: "ws-ext", SocialAccountID: "acc-yt-1",
				Platform: "youtube", ExternalPostID: "vid-1",
				MetadataFetchedAt: freshAt, CreatedAt: freshAt, UpdatedAt: now,
			},
			&models.ExternalPostEngagementSyncState{
				ID: "ext-yt-2-fresh", WorkspaceID: "ws-ext", SocialAccountID: "acc-yt-2",
				Platform: "youtube", ExternalPostID: "vid-2",
				MetadataFetchedAt: freshAt, CreatedAt: freshAt, UpdatedAt: now,
			},
			&models.EngagementAccountSyncState{
				SocialAccountID: "acc-yt-1", Feed: "external_comments", WorkspaceID: "ws-ext",
				Platform: "youtube", Generation: "1", Cursor: "yt-1-cursor",
				CycleStartedAt: freshAt, Watermark: freshAt, PendingWatermark: freshAt,
				Status: "error", ErrorCode: "forbidden", ErrorMessage: "revoked", NextSyncAt: now.Add(time.Hour),
				CreatedAt: freshAt, UpdatedAt: now,
			},
			&models.EngagementAccountSyncState{
				SocialAccountID: "acc-yt-2", Feed: "external_comments", WorkspaceID: "ws-ext",
				Platform: "youtube", Generation: "1", Cursor: "yt-2-cursor",
				CycleStartedAt: freshAt, Watermark: freshAt, PendingWatermark: freshAt,
				Status: "ok", CreatedAt: freshAt, UpdatedAt: now,
			},
			&models.ZernioWebhookReceipt{
				ID: "rcpt-yt-1-fresh", EventID: "evt-yt-1-fresh", EventType: "comment.received",
				PublishingConnectionID: "pc-ext", SocialAccountID: "acc-yt-1",
				PayloadEncrypted: []byte("enc"), CreatedAt: freshAt, NextAttemptAt: freshAt,
			},
			&models.ZernioWebhookReceipt{
				ID: "rcpt-yt-2-fresh", EventID: "evt-yt-2-fresh", EventType: "comment.received",
				PublishingConnectionID: "pc-ext", SocialAccountID: "acc-yt-2",
				PayloadEncrypted: []byte("enc"), CreatedAt: freshAt, NextAttemptAt: freshAt,
			},
		} {
			_, err := db.NewInsert().Model(row).Exec(ctx)
			require.NoError(t, err)
		}

		require.NoError(t, PurgeYouTube(ctx, db, now, "ws-ext", "acc-yt-1"))

		var remaining []models.ExternalPostEngagementSyncState
		require.NoError(t, db.NewSelect().Model(&remaining).Scan(ctx))
		require.Len(t, remaining, 1)
		require.Equal(t, "ext-yt-2-fresh", remaining[0].ID)

		var yt1 models.EngagementAccountSyncState
		require.NoError(t, db.NewSelect().Model(&yt1).Where("social_account_id = ? AND feed = ?", "acc-yt-1", "external_comments").Scan(ctx))
		require.NotEmpty(t, yt1.Generation)
		require.NotEqual(t, "1", yt1.Generation)
		require.Empty(t, yt1.Cursor)
		require.True(t, yt1.CycleStartedAt.IsZero())
		require.True(t, yt1.PendingWatermark.IsZero())
		require.True(t, yt1.Watermark.IsZero())
		require.Equal(t, "pending", yt1.Status)
		require.Empty(t, yt1.ErrorCode)
		require.Empty(t, yt1.ErrorMessage)
		require.True(t, yt1.NextSyncAt.IsZero())

		var yt2 models.EngagementAccountSyncState
		require.NoError(t, db.NewSelect().Model(&yt2).Where("social_account_id = ? AND feed = ?", "acc-yt-2", "external_comments").Scan(ctx))
		require.Equal(t, "1", yt2.Generation)
		require.Equal(t, "yt-2-cursor", yt2.Cursor)
		require.False(t, yt2.CycleStartedAt.IsZero())
		require.False(t, yt2.Watermark.IsZero())
		require.Equal(t, "ok", yt2.Status)

		var receipts []models.ZernioWebhookReceipt
		require.NoError(t, db.NewSelect().Model(&receipts).Scan(ctx))
		require.Len(t, receipts, 1)
		require.Equal(t, "rcpt-yt-2-fresh", receipts[0].ID)
	})
}

func TestPurgeYouTubeAccountDailyReportsRetention(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)
	expiredAt := now.Add(-YouTubeCacheAge - time.Hour)
	freshAt := now.Add(-YouTubeCacheAge + time.Hour)

	db := testdb.New(t)
	ctx := t.Context()
	for _, row := range []any{
		&models.Organization{ID: "org-daily", Name: "Org"},
		&models.Workspace{ID: "ws-daily", OrganizationID: "org-daily", Name: "WS"},
		&models.SocialAccount{ID: "acc-yt-1", WorkspaceID: "ws-daily", Platform: "youtube", Slug: "yt-1", AccountID: "ch-1", AccessTokenEnc: []byte("tok"), IsActive: true},
		&models.SocialAccount{ID: "acc-yt-2", WorkspaceID: "ws-daily", Platform: "youtube", Slug: "yt-2", AccountID: "ch-2", AccessTokenEnc: []byte("tok"), IsActive: true},
		&models.SocialAccount{ID: "acc-ig-1", WorkspaceID: "ws-daily", Platform: "instagram", Slug: "ig-1", AccountID: "ig-1", AccessTokenEnc: []byte("tok"), IsActive: true},
		&models.AnalyticsAccountDailyReport{
			ID: "daily-yt-1-expired", WorkspaceID: "ws-daily", SocialAccountID: "acc-yt-1",
			Platform: "youtube", ReportDate: time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC),
			MetricsJSON: `{"report_views":10}`, CapturedAt: expiredAt,
		},
		&models.AnalyticsAccountDailyReport{
			ID: "daily-yt-1-fresh", WorkspaceID: "ws-daily", SocialAccountID: "acc-yt-1",
			Platform: "youtube", ReportDate: time.Date(2026, 10, 2, 0, 0, 0, 0, time.UTC),
			MetricsJSON: `{"report_views":20}`, CapturedAt: freshAt,
		},
		&models.AnalyticsAccountDailyReport{
			ID: "daily-yt-2-fresh", WorkspaceID: "ws-daily", SocialAccountID: "acc-yt-2",
			Platform: "youtube", ReportDate: time.Date(2026, 10, 2, 0, 0, 0, 0, time.UTC),
			MetricsJSON: `{"report_views":30}`, CapturedAt: freshAt,
		},
		&models.AnalyticsAccountDailyReport{
			ID: "daily-ig-1-old", WorkspaceID: "ws-daily", SocialAccountID: "acc-ig-1",
			Platform: "instagram", ReportDate: time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC),
			MetricsJSON: `{"report_views":40}`, CapturedAt: expiredAt,
		},
	} {
		_, err := db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}

	// Scheduled / read expiry deletes only expired YouTube daily reports.
	require.NoError(t, PurgeYouTube(ctx, db, now, "ws-daily", ""))
	var remaining []models.AnalyticsAccountDailyReport
	require.NoError(t, db.NewSelect().Model(&remaining).Order("id ASC").Scan(ctx))
	require.Len(t, remaining, 3)
	require.Equal(t, []string{"daily-ig-1-old", "daily-yt-1-fresh", "daily-yt-2-fresh"}, []string{remaining[0].ID, remaining[1].ID, remaining[2].ID})

	// Disconnect purge removes fresh daily reports for that YouTube account only.
	require.NoError(t, PurgeYouTube(ctx, db, now, "ws-daily", "acc-yt-1"))
	remaining = nil
	require.NoError(t, db.NewSelect().Model(&remaining).Order("id ASC").Scan(ctx))
	require.Len(t, remaining, 2)
	require.Equal(t, []string{"daily-ig-1-old", "daily-yt-2-fresh"}, []string{remaining[0].ID, remaining[1].ID})
}
