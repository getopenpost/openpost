package dataretention

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestPurgeYouTubeExpiresExternalAnalytics(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	ctx := t.Context()
	now := time.Date(2026, 11, 2, 12, 0, 0, 0, time.UTC)
	for _, row := range []any{
		&models.Organization{ID: "org", Name: "Org"},
		&models.Workspace{ID: "ws", OrganizationID: "org", Name: "WS"},
		&models.SocialAccount{ID: "yt", WorkspaceID: "ws", Platform: "youtube", Slug: "yt", AccountID: "yt", AccessTokenEnc: []byte{}, IsActive: true},
		&models.SocialAccount{ID: "other", WorkspaceID: "ws", Platform: "test", Slug: "other", AccountID: "other", AccessTokenEnc: []byte{}, IsActive: true},
	} {
		_, err := db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}
	expired, fresh := now.Add(-YouTubeCacheAge), now.Add(-YouTubeCacheAge+time.Hour)
	for _, row := range []struct {
		id, account, platform string
		seen, measured        time.Time
	}{
		{"unseen", "yt", "youtube", expired, expired},
		{"old-statistics", "yt", "youtube", now, expired},
		{"current", "yt", "youtube", fresh, fresh},
		{"elsewhere", "other", "test", expired, expired},
	} {
		_, err := db.NewRaw(`INSERT INTO analytics_external_posts (id, workspace_id, social_account_id, platform, provider_post_id, status, published_at, last_seen_at, last_success_at, metrics_json)
			VALUES (?0, 'ws', ?1, ?2, ?0, 'ok', ?3, ?3, ?4, '{"views":5}')`, row.id, row.account, row.platform, row.seen, row.measured).Exec(ctx)
		require.NoError(t, err)
		_, err = db.NewRaw(`INSERT INTO analytics_external_snapshots (id, workspace_id, social_account_id, platform, external_post_id, metrics_json, captured_at)
			VALUES (?0, 'ws', ?1, ?2, ?0, '{"views":5}', ?3)`, row.id, row.account, row.platform, row.measured).Exec(ctx)
		require.NoError(t, err)
	}
	for _, id := range []string{"yt", "other"} {
		_, err := db.NewRaw(`INSERT INTO analytics_external_settings (social_account_id, workspace_id, generation, enabled, since_at, cycle_at, page_cursor, next_scan_at)
			VALUES (?0, 'ws', 'first', true, ?1, ?1, 'page-2', ?1)`, id, expired).Exec(ctx)
		require.NoError(t, err)
	}
	_, err := db.ExecContext(ctx, "INSERT INTO analytics_external_links (id,social_account_id,url) VALUES ('link','yt','https://youtu.be/H3lloWoRld1')")
	require.NoError(t, err)
	ids := func(query string) []string {
		t.Helper()
		found := []string{}
		require.NoError(t, db.NewRaw(query).Scan(ctx, &found))
		return found
	}

	require.NoError(t, PurgeYouTube(ctx, db, now, "ws", ""))
	require.Equal(t, []string{"current", "elsewhere", "old-statistics"}, ids("SELECT id FROM analytics_external_posts ORDER BY id"))
	require.Equal(t, []string{"current", "elsewhere"}, ids("SELECT id FROM analytics_external_snapshots ORDER BY id"))
	require.Equal(t, []string{"old-statistics"}, ids("SELECT id FROM analytics_external_posts WHERE metrics_json = '{}' AND last_success_at IS NULL AND status = 'pending'"))
	require.Equal(t, []string{"yt"}, ids("SELECT social_account_id FROM analytics_external_settings WHERE page_cursor = '' AND generation <> 'first' AND enabled"))

	require.NoError(t, PurgeYouTube(ctx, db, now, "ws", "yt"))
	require.Empty(t, ids("SELECT id FROM analytics_external_links"))
	require.Empty(t, ids("SELECT social_account_id FROM analytics_external_settings WHERE enabled AND social_account_id='yt'"))
	require.Equal(t, []string{"elsewhere"}, ids("SELECT id FROM analytics_external_posts"))
	require.Equal(t, []string{"elsewhere"}, ids("SELECT id FROM analytics_external_snapshots"))
	require.Equal(t, []string{"other"}, ids("SELECT social_account_id FROM analytics_external_settings WHERE page_cursor = 'page-2'"))
}
