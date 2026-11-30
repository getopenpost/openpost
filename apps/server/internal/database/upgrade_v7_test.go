package database_test

import (
	"compress/gzip"
	"io"
	"os"
	"path/filepath"
	"testing"

	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/services/auth"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// testdata/<tag>-pg.sql.gz are pg_dump --column-inserts dumps of databases
// that the v7.0.0 and v7.39.0 servers created on PostgreSQL. Each server
// served a registration (password v7FixturePassword), a workspace, a media
// upload, a draft and a scheduled Publication; a Mastodon account with
// tokens encrypted by that release under v7FixtureEncryptionKey was inserted
// between two starts. The dumps' \restrict lines and search_path reset are
// removed so they run as one statement batch.
const (
	v7FixturePassword      = "Upgrade-Password-123!"
	v7FixtureEncryptionKey = "v7-fixture-encryption-key-0123456789abcd"
)

func restoreV7Dump(t *testing.T, db *bun.DB, tag string) {
	t.Helper()
	compressed, err := os.Open(filepath.Join("testdata", tag+"-pg.sql.gz"))
	require.NoError(t, err)
	defer compressed.Close()
	reader, err := gzip.NewReader(compressed)
	require.NoError(t, err)
	dump, err := io.ReadAll(reader)
	require.NoError(t, err)
	_, err = db.ExecContext(t.Context(), string(dump))
	require.NoError(t, err)
}

// v7CatchUpRows adds rows that the v7 migrations after 144 rewrite: a
// Rendition authored before the fixture's one (149 orders by creation), the
// synthetic "All channels" Social Set older releases created (180 removes it
// unless edited), and engagement items without a native identity (172).
var v7CatchUpRows = []string{
	`CREATE TEMP TABLE earlier_rendition AS SELECT * FROM renditions`,
	`UPDATE earlier_rendition SET id = 'earlier-rendition', target_key = 'mastodon:earlier', created_at = created_at - interval '1 hour'`,
	`INSERT INTO renditions SELECT * FROM earlier_rendition`,
	`INSERT INTO social_sets (id, workspace_id, name, is_default, created_at, updated_at)
		SELECT 'default:' || id, id, 'All channels', true, '2026-01-01 00:00:00', '2026-01-01 00:00:00' FROM workspaces`,
	`INSERT INTO social_sets (id, workspace_id, name, is_default, created_at, updated_at)
		SELECT 'team-set', id, 'Team', false, '2026-01-01 00:00:00', '2026-01-01 00:00:00' FROM workspaces`,
	`INSERT INTO social_set_accounts (social_set_id, social_account_id, display_order, default_output_profile, created_at)
		SELECT id, 'up-account', 0, '', '2026-01-01 00:00:00' FROM social_sets`,
	`INSERT INTO engagement_items (id, workspace_id, rendition_id, social_account_id, platform, remote_id, last_seen_at)
		SELECT 'bluesky-item', p.workspace_id, r.id, r.social_account_id, 'bluesky', '{"uri":"at://did:plc:fixture/app.bsky.feed.post/1","cid":"c"}', '2026-01-01 00:00:00'
		FROM renditions r JOIN publications p ON p.id = r.publication_id WHERE r.id <> 'earlier-rendition'`,
	`INSERT INTO engagement_items (id, workspace_id, rendition_id, social_account_id, platform, remote_id, last_seen_at)
		SELECT 'mastodon-item', p.workspace_id, r.id, r.social_account_id, 'mastodon', '109876', '2026-01-01 00:00:00'
		FROM renditions r JOIN publications p ON p.id = r.publication_id WHERE r.id <> 'earlier-rendition'`,
}

func TestMigrateUpgradesV7PostgresDatabasesFromV70(t *testing.T) {
	t.Parallel()
	fresh := testdb.Open(t, testdb.NewEmptyURL(t))
	require.NoError(t, database.Migrate(t.Context(), fresh))
	want := catalogLines(t, fresh)

	for tag, wantPositions := range map[string]map[string]int{
		// 149 orders a v7.0.0 database's Renditions by creation.
		"v7.0.0": {"earlier-rendition": 0, "later": 1},
		// v7.39.0 already has positions; the copied row keeps its own.
		"v7.39.0": {"earlier-rendition": 0, "later": 0},
	} {
		t.Run(tag, func(t *testing.T) {
			t.Parallel()
			db := testdb.Open(t, testdb.NewEmptyURL(t))
			restoreV7Dump(t, db, tag)
			for _, statement := range v7CatchUpRows {
				_, err := db.ExecContext(t.Context(), statement)
				require.NoError(t, err, statement)
			}

			require.NoError(t, database.Migrate(t.Context(), db))

			require.Equal(t, want, catalogLines(t, db), "the upgraded schema is the fresh schema")
			require.False(t, tableExists(t, db, "schema_migrations"))

			var passwordHash string
			require.NoError(t, db.NewRaw("SELECT password_hash FROM users").Scan(t.Context(), &passwordHash))
			require.True(t, auth.NewService("").CheckPassword(v7FixturePassword, passwordHash), "the v7 password still signs in")

			var access, refresh []byte
			require.NoError(t, db.QueryRowContext(t.Context(), "SELECT access_token_encrypted, refresh_token_encrypted FROM social_accounts WHERE id = 'up-account'").
				Scan(&access, &refresh))
			encryptor := crypto.NewTokenEncryptor(v7FixtureEncryptionKey)
			plain, err := encryptor.Decrypt(access)
			require.NoError(t, err)
			require.Equal(t, "up-access-token", plain)
			plain, err = encryptor.Decrypt(refresh)
			require.NoError(t, err)
			require.Equal(t, "up-refresh-token", plain)

			var statuses []string
			require.NoError(t, db.NewRaw("SELECT status FROM publications ORDER BY status").Scan(t.Context(), &statuses))
			require.Equal(t, []string{"draft", "scheduled"}, statuses)
			var media int
			require.NoError(t, db.NewRaw("SELECT count(*) FROM media_attachments").Scan(t.Context(), &media))
			require.Equal(t, 1, media)

			var positions []struct {
				ID       string
				Position int
			}
			require.NoError(t, db.NewRaw("SELECT id, position FROM renditions").Scan(t.Context(), &positions))
			require.Len(t, positions, 2)
			for _, row := range positions {
				key := row.ID
				if key != "earlier-rendition" {
					key = "later"
				}
				require.Equal(t, wantPositions[key], row.Position, row.ID)
			}

			var sets []string
			require.NoError(t, db.NewRaw("SELECT id FROM social_sets").Scan(t.Context(), &sets))
			require.Equal(t, []string{"team-set"}, sets, "the unedited All channels set is removed")
			var setAccounts int
			require.NoError(t, db.NewRaw("SELECT count(*) FROM social_set_accounts").Scan(t.Context(), &setAccounts))
			require.Equal(t, 1, setAccounts)

			var native []string
			require.NoError(t, db.NewRaw("SELECT native_remote_id FROM engagement_items ORDER BY id").Scan(t.Context(), &native))
			require.Equal(t, []string{"at://did:plc:fixture/app.bsky.feed.post/1", "109876"}, native)
		})
	}
}
