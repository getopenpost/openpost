package database_test

import (
	"context"
	"os"
	"testing"

	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// First comments used to be one more post that repeated its post's source.
// They become a setting of that post, without voiding what was approved or
// scheduled, and without losing what happened to comments already sent.
func TestMigrateMovesFirstCommentsIntoTheirPosts(t *testing.T) {
	t.Parallel()
	db := testdb.Open(t, testdb.NewEmptyURL(t))
	ctx := t.Context()
	require.NoError(t, database.Migrate(ctx, db))
	execute := func(statements ...string) {
		t.Helper()
		for _, statement := range statements {
			_, err := db.ExecContext(ctx, statement)
			require.NoError(t, err, statement)
		}
	}
	execute(
		`INSERT INTO users (id, email, created_at) VALUES ('user-1', 'owner@example.test', now())`,
		`INSERT INTO organizations (id, name, created_by) VALUES ('org-1', 'Org', 'user-1')`,
		`INSERT INTO workspaces (id, organization_id, name) VALUES ('ws-1', 'org-1', 'Studio')`,
		`INSERT INTO social_accounts (id, workspace_id, platform, account_id, access_token_encrypted, slug) VALUES
			('ig', 'ws-1', 'instagram', 'ig', '', 'ig'), ('li', 'ws-1', 'linkedin', 'li', '', 'li'), ('x', 'ws-1', 'x', 'x', '', 'x')`,
		`INSERT INTO media_attachments (id, workspace_id, file_path, mime_type, size, original_filename, file_hash, alt_text) VALUES
			('video', 'ws-1', 'video.mp4', 'video/mp4', 10, 'video.mp4', 'hash', 'Default'), ('own', 'ws-1', 'own.png', 'image/png', 10, 'own.png', 'hash-2', '')`,
		`INSERT INTO publications (id, workspace_id, created_by, title, source_content) VALUES
			('waiting', 'ws-1', 'user-1', 'Launch', 'Launch'), ('sent', 'ws-1', 'user-1', 'Sent', 'Sent'), ('thread', 'ws-1', 'user-1', 'Thread', 'One')`,
		`INSERT INTO publication_segments (id, publication_id, position, body) VALUES
			('waiting-1', 'waiting', 0, 'Launch'), ('sent-1', 'sent', 0, 'Sent'), ('thread-1', 'thread', 0, 'One'), ('thread-2', 'thread', 1, 'Two')`,
		`INSERT INTO renditions (id, publication_id, social_account_id, platform, profile, output_profile, target_key, status, title, body, external_id, settings_json) VALUES
			('reel', 'waiting', 'ig', 'instagram', 'short_video', 'instagram.reel', 'instagram', 'scheduled', 'Reel', 'Launch', '', '{"share_to_feed":true}'),
			('live', 'sent', 'li', 'linkedin', 'short_text', 'linkedin.post', 'linkedin', 'published', '', 'Sent', 'post-1', '{}'),
			('retry', 'sent', 'ig', 'instagram', 'feed_media', 'instagram.feed', 'instagram', 'failed', '', 'Sent', '', '{}'),
			('posts', 'thread', 'x', 'x', 'thread', 'x.thread', 'x', 'draft', '', 'One', '', '{}'),
			('joined', 'thread', 'li', 'linkedin', 'short_text', 'linkedin.post', 'linkedin', 'draft', '', 'One', '', '{}')`,
		`INSERT INTO rendition_segments (id, rendition_id, publication_segment_id, position, body, body_override, title, status, external_id, error_message, error_code, settings_json, media_inherited) VALUES
			('reel-post', 'reel', 'waiting-1', 0, 'Launch', NULL, '', 'scheduled', '', '', '', '{"b":2,"a":[1.0]}', true),
			('reel-comment', 'reel', 'waiting-1', 1, ' Link in bio ', ' Link in bio ', 'Own', 'scheduled', '', '', '', '{"c":true}', true),
			('live-post', 'live', 'sent-1', 0, 'Sent', NULL, '', 'published', 'post-1', '', '', '{}', true),
			('live-comment', 'live', 'sent-1', 1, 'Read more', NULL, '', 'failed', '', 'LinkedIn refused it.', 'linkedin:1', '{}', false),
			('retry-post', 'retry', 'sent-1', 0, 'Sent', NULL, '', 'failed', '', '', '', '{}', true),
			('retry-comment', 'retry', 'sent-1', 1, 'Later', NULL, '', 'failed', '', 'Never sent', '', '{}', false),
			('posts-1', 'posts', 'thread-1', 0, 'One', NULL, '', 'draft', '', '', '', '{}', true),
			('posts-2', 'posts', 'thread-1', 1, 'Again', 'Again', '', 'draft', '', '', '', '{}', false),
			('joined-post', 'joined', 'thread-1', 0, E'One\n\nTwo', NULL, '', 'draft', '', '', '', '{}', true),
			('joined-comment', 'joined', 'thread-1', 1, 'Source', 'Source', '', 'draft', '', '', '', '{}', false)`,
		`INSERT INTO rendition_segment_media (rendition_segment_id, media_id, role, display_order, alt_text, thumbnail_timestamp_ms, settings_json) VALUES
			('reel-post', 'video', 'attachment', 0, 'Shown', 1500, '{"z":1}'), ('reel-comment', 'video', 'attachment', 0, '', 0, '{"y":2}'), ('reel-comment', 'own', 'attachment', 1, '', 0, '{}')`,
		`INSERT INTO rendition_media (rendition_id, media_id, role, display_order) VALUES ('reel', 'video', 'attachment', 0), ('reel', 'own', 'attachment', 1)`,
		`INSERT INTO publication_authorizations (id, batch_id, workspace_id, publication_id, rendition_id, action, actor_origin, actor_user_id, publication_revision, social_account_id, target_key, scheduled_at, content_hash, media_hash, settings_hash, policy_mode, confirmed_at)
			VALUES ('receipt', 'batch', 'ws-1', 'sent', 'live', 'publish', 'legacy', 'user-1', 1, 'li', 'linkedin', now(), 'sha256:' || repeat('a', 64), 'sha256:' || repeat('b', 64), 'sha256:' || repeat('c', 64), 'scheduled', now())`,
	)
	execute(
		`INSERT INTO provider_write_attempts (id, operation_id, attempt_number, authorization_id, workspace_id, publication_id, rendition_id, social_account_id, target_key, provider, operation, payload_fingerprint, status, submission_state, retry_safety, external_id, created_at) VALUES
			('accepted', 'authorization:receipt:live-post:publish', 1, 'receipt', 'ws-1', 'sent', 'live', 'li', 'linkedin', 'linkedin', 'publish', 'sha256:1', 'accepted', 'accepted', 'never', 'post-1', '2026-01-01'),
			('refused', 'authorization:receipt:live-comment:publish', 1, 'receipt', 'ws-1', 'sent', 'live', 'li', 'linkedin', 'linkedin', 'publish', 'sha256:2', 'definite_failure', 'rejected', 'safe', '', '2026-01-02')`,
		`INSERT INTO provider_deliveries (id, workspace_id, publication_id, rendition_id, social_account_id, target_key, provider, state, current_attempt_id, current_attempt_number, current_attempt_created_at)
			VALUES ('delivery', 'ws-1', 'sent', 'live', 'li', 'linkedin', 'linkedin', 'rejected', 'refused', 1, '2026-01-02')`,
		`INSERT INTO publication_reviews (id, publication_id, workspace_id, requested_by, reviewer_id, epoch, includes_schedule, snapshot_json, fingerprints_json, note, created_at) VALUES ('review', 'waiting', 'ws-1', 'user-1', 'user-1', 1, false,
			'{"title":"Launch","renditions":[{"id":"reel","segments":[{"id":"reel-post","body":"Launch","settings":{"a":1}},{"id":"reel-comment","body":"Link in bio"}]}]}', '[]', '', now())`,
	)

	snapshots := func() map[string]publicationauth.Snapshot {
		all := map[string]publicationauth.Snapshot{}
		for rendition, publication := range map[string]string{"reel": "waiting", "live": "sent", "retry": "sent", "posts": "thread", "joined": "thread"} {
			snapshot, err := publicationauth.SnapshotForRendition(ctx, db, publication, rendition)
			require.NoError(t, err)
			all[rendition] = snapshot
		}
		return all
	}
	before := snapshots()
	migration, err := os.ReadFile("schema/0111_first_comments.sql")
	require.NoError(t, err)
	require.NoError(t, db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if _, err := tx.ExecContext(ctx, `DROP TABLE rendition_first_comments, former_first_comments`); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, string(migration))
		return err
	}))
	require.Equal(t, before, snapshots(), "approvals and queued jobs stay valid")

	rows := func(query string) []string {
		t.Helper()
		var values []string
		require.NoError(t, db.NewRaw(query).Scan(ctx, &values))
		return values
	}
	require.Equal(t, []string{"joined-post", "live-post", "posts-1", "posts-2", "reel-post", "retry-post"}, rows(`SELECT id FROM rendition_segments ORDER BY id`),
		"X has no first comment, so its second post stays a post")
	require.Equal(t, []string{"joined-post Source", "live-post Read more", "reel-post Link in bio", "retry-post Later"},
		rows(`SELECT id || ' ' || (settings_json ->> 'first_comment') FROM rendition_segments WHERE settings_json ? 'first_comment' ORDER BY id`))
	require.Equal(t, []string{"live-post failed LinkedIn refused it. linkedin:1"},
		rows(`SELECT rendition_segment_id || ' ' || status || ' ' || error_message || ' ' || error_code FROM rendition_first_comments`),
		"a comment whose post never went out is still to be sent")
	require.Equal(t, []string{"video"}, rows(`SELECT media_id FROM rendition_media`))
	require.Equal(t, []string{"live accepted post-1"}, rows(`SELECT state || ' ' || current_attempt_id || ' ' || external_id FROM provider_deliveries`),
		"the post is live, whatever happened to its comment")
	var review string
	require.NoError(t, db.NewRaw(`SELECT snapshot_json::text FROM publication_reviews`).Scan(ctx, &review))
	require.JSONEq(t, `{"title":"Launch","renditions":[{"id":"reel","segments":[{"id":"reel-post","body":"Launch","settings":{"a":1,"first_comment":"Link in bio"}}]}]}`, review)
}
