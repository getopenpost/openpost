package sqliteimport

import (
	"compress/gzip"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/services/auth"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/encryptionrotation"
	"github.com/openpost/backend/internal/testdb"
)

// testdata/v7.43.2.db.gz was written by OpenPost v7.43.2 itself: its server
// migrated the file and served a registration and a workspace creation, then
// its models inserted a Mastodon account with tokens encrypted under
// fixtureEncryptionKey, a scheduled publication and a job.
const fixtureEncryptionKey = "v7-fixture-encryption-key-0123456789abcd"

func fixtureFile(t *testing.T) string {
	t.Helper()
	return releaseFixtureFile(t, "v7.43.2")
}

// releaseFixtureFile unpacks testdata/<tag>.db.gz. The v7.0.0 and v7.39.0
// files were written by those releases' servers: a registration (password
// olderFixturePassword), a workspace, a media upload, a draft and a scheduled
// Publication, and a Mastodon account with tokens encrypted by that release
// under fixtureEncryptionKey, inserted between two starts.
func releaseFixtureFile(t *testing.T, tag string) string {
	t.Helper()
	compressed, err := os.Open(filepath.Join("testdata", tag+".db.gz"))
	if err != nil {
		t.Fatal(err)
	}
	defer compressed.Close()
	reader, err := gzip.NewReader(compressed)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "db", "openpost.db")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	out, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.Copy(out, reader); err != nil {
		t.Fatal(err)
	}
	if err := out.Close(); err != nil {
		t.Fatal(err)
	}
	return path
}

func execSQLite(t *testing.T, path string, statements ...string) {
	t.Helper()
	db, err := sql.Open("sqlite", sqliteDSN(path, "_pragma=busy_timeout(5000)"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, statement := range statements {
		if _, err := db.ExecContext(t.Context(), statement); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
}

func sqliteCounts(t *testing.T, path string) map[string]int64 {
	t.Helper()
	db, err := openSource(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	tx, err := db.BeginTx(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	tables, err := sqliteTables(context.Background(), tx)
	if err != nil {
		t.Fatal(err)
	}
	counts := map[string]int64{}
	for lower, name := range tables {
		count, err := sqliteCount(context.Background(), tx, name)
		if err != nil {
			t.Fatal(err)
		}
		counts[lower] = count
	}
	return counts
}

func openPool(t *testing.T, url string) *pgxpool.Pool {
	t.Helper()
	pool, err := database.OpenPool(context.Background(), url, "migrate")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return pool
}

func quietOptions(t *testing.T) Options {
	return Options{Logf: t.Logf}
}

func TestImportV7SQLiteDatabase(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	source := fixtureFile(t)
	// Timestamp forms v7 wrote besides Bun's own: RFC 3339 from application
	// code, Go's time.String() from the pure-Go driver, CURRENT_TIMESTAMP, and
	// integer seconds.
	execSQLite(t, source,
		`UPDATE users SET created_at = '2025-06-07T08:09:10.5Z'`,
		`UPDATE jobs SET created_at = '2025-06-07 08:09:10.25 +0200 CEST m=+0.000123' WHERE id = 'fixture-job'`,
		`UPDATE voice_profiles SET created_at = '2025-06-07 08:09:10', updated_at = 1749283750`,
		// SQLite accepts JSON strings with adjacent NULs. A literal
		// backslash followed by u0000 must survive the conversion.
		`UPDATE publications SET metadata_json=json_set(metadata_json, '$.text', json('"a\u0000\u0000b\\u0000"')) WHERE id='fixture-publication'`,
		// v7.45.0's final migration only changed data; its files import too.
		`INSERT INTO schema_migrations (version, applied_at) VALUES (185, 0)`,
	)
	want := sqliteCounts(t, source)
	target := testdb.NewEmptyURL(t)

	result, err := Import(ctx, source, target, quietOptions(t))
	if err != nil {
		t.Fatal(err)
	}
	if result.SourceVersion != MaxSourceVersion || !result.Committed {
		t.Fatalf("result = %+v", result)
	}
	if _, err := os.Stat(source); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("source still at %s: %v", source, err)
	}
	if _, err := os.Stat(source + MigratedSuffix); err != nil {
		t.Fatalf("renamed file: %v", err)
	}
	if _, err := os.Stat(source + BackupSuffix); err != nil {
		t.Fatalf("backup: %v", err)
	}

	pool := openPool(t, target)
	if len(result.Tables) < 150 {
		t.Fatalf("copied %d tables, want every v7 table", len(result.Tables))
	}
	for _, table := range result.Tables {
		var rows int64
		if err := pool.QueryRow(ctx, "SELECT count(*) FROM "+pgx.Identifier{table.Table}.Sanitize()).Scan(&rows); err != nil {
			t.Fatal(err)
		}
		if rows != want[table.Table] || table.Rows != rows {
			t.Fatalf("table %s: PostgreSQL %d, reported %d, SQLite %d", table.Table, rows, table.Rows, want[table.Table])
		}
	}
	for _, table := range []string{"users", "workspaces", "workspace_members", "organizations", "user_sessions", "social_accounts", "publications", "jobs"} {
		if want[table] == 0 {
			t.Fatalf("fixture table %s is empty", table)
		}
	}

	// Encrypted tokens survive as bytes and still decrypt.
	var access, refresh []byte
	var expires time.Time
	var capabilityKept bool
	// Later migrations may turn JSON text into jsonb, so compare as JSON.
	if err := pool.QueryRow(ctx, `SELECT access_token_encrypted, refresh_token_encrypted, token_expires_at,
		capability_state_json::jsonb = '{"text":{"max":500},"unicode":"café 😀"}'::jsonb
		FROM social_accounts WHERE id = 'fixture-account'`).Scan(&access, &refresh, &expires, &capabilityKept); err != nil {
		t.Fatal(err)
	}
	encryptor := crypto.NewTokenEncryptor(fixtureEncryptionKey)
	if plain, err := encryptor.Decrypt(access); err != nil || plain != "fixture-access-token" {
		t.Fatalf("access token = %q, %v", plain, err)
	}
	if plain, err := encryptor.Decrypt(refresh); err != nil || plain != "fixture-refresh-token" {
		t.Fatalf("refresh token = %q, %v", plain, err)
	}
	if !expires.Equal(time.Date(2027, 3, 4, 5, 6, 7, 123456000, time.UTC)) {
		t.Fatalf("token_expires_at = %s", expires)
	}
	if !capabilityKept {
		t.Fatal("capability_state_json changed")
	}

	var explicit bool
	var scheduled time.Time
	var metadataKept bool
	if err := pool.QueryRow(ctx, `SELECT random_delay_explicit, scheduled_at,
		metadata_json::jsonb = '{"tags":["a","b"],"nested":{"k":1},"text":"ab\\u0000"}'::jsonb
		FROM publications WHERE id = 'fixture-publication'`).Scan(&explicit, &scheduled, &metadataKept); err != nil {
		t.Fatal(err)
	}
	if !explicit || !scheduled.Equal(time.Date(2027, 1, 2, 3, 4, 5, 0, time.UTC)) || !metadataKept {
		t.Fatalf("publication = %v %s %v", explicit, scheduled, metadataKept)
	}

	var userCreated, jobCreated time.Time
	var isAdmin bool
	if err := pool.QueryRow(ctx, `SELECT created_at, is_admin FROM users`).Scan(&userCreated, &isAdmin); err != nil {
		t.Fatal(err)
	}
	if !userCreated.Equal(time.Date(2025, 6, 7, 8, 9, 10, 500000000, time.UTC)) || !isAdmin {
		t.Fatalf("user created_at = %s admin = %v", userCreated, isAdmin)
	}
	if err := pool.QueryRow(ctx, `SELECT created_at FROM jobs WHERE id = 'fixture-job'`).Scan(&jobCreated); err != nil {
		t.Fatal(err)
	}
	if !jobCreated.Equal(time.Date(2025, 6, 7, 6, 9, 10, 250000000, time.UTC)) {
		t.Fatalf("job created_at = %s", jobCreated)
	}
	var voiceCreated, voiceUpdated time.Time
	var isDefault bool
	if err := pool.QueryRow(ctx, `SELECT created_at, updated_at, is_default FROM voice_profiles`).Scan(&voiceCreated, &voiceUpdated, &isDefault); err != nil {
		t.Fatal(err)
	}
	if !voiceCreated.Equal(time.Date(2025, 6, 7, 8, 9, 10, 0, time.UTC)) || !voiceUpdated.Equal(time.Unix(1749283750, 0)) {
		t.Fatalf("voice profile times = %s, %s", voiceCreated, voiceUpdated)
	}

	// The remaining migrations ran after the import.
	shipped, err := database.SchemaVersions()
	if err != nil {
		t.Fatal(err)
	}
	var applied int
	if err := pool.QueryRow(ctx, "SELECT count(*) FROM schema_versions").Scan(&applied); err != nil {
		t.Fatal(err)
	}
	if applied != len(shipped) {
		t.Fatalf("applied %d schema versions, shipped %d", applied, len(shipped))
	}

	// Startup never imports into a database that has a schema.
	again := fixtureFile(t)
	pending, err := Pending(ctx, again, target)
	if err != nil || pending {
		t.Fatalf("Pending on a migrated database = %v, %v", pending, err)
	}
}

// v7 stored an account connected through an OAuth grant with zero-length token
// BLOBs and kept its tokens on the grant (issue #556). The empty BLOBs must
// arrive as empty bytea, not NULL, and the account must still reach its tokens.
func TestImportsGrantBackedAccountWithEmptyTokenBlobs(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	source := fixtureFile(t)
	grantToken, err := crypto.NewTokenEncryptor(fixtureEncryptionKey).Encrypt("grant-access-token")
	if err != nil {
		t.Fatal(err)
	}
	execSQLite(t, source,
		fmt.Sprintf(`INSERT INTO oauth_grants (id, workspace_id, provider, access_token_encrypted, refresh_token_encrypted)
			SELECT 'grant-556', workspace_id, 'youtube', X'%x', X'' FROM social_accounts WHERE id = 'fixture-account'`, grantToken),
		`INSERT INTO social_accounts (id, workspace_id, slug, platform, account_id, oauth_grant_id, access_token_encrypted, refresh_token_encrypted)
			SELECT 'grant-account', workspace_id, 'grant-youtube', 'youtube', 'channel-556', 'grant-556', X'', X''
			FROM social_accounts WHERE id = 'fixture-account'`,
	)
	target := testdb.NewEmptyURL(t)
	if _, err := Import(ctx, source, target, quietOptions(t)); err != nil {
		t.Fatal(err)
	}

	pool := openPool(t, target)
	var access, refresh, grantAccess, grantRefresh []byte
	if err := pool.QueryRow(ctx, `SELECT a.access_token_encrypted, a.refresh_token_encrypted,
			g.access_token_encrypted, g.refresh_token_encrypted
		FROM social_accounts a JOIN oauth_grants g ON g.id = a.oauth_grant_id
		WHERE a.id = 'grant-account'`).Scan(&access, &refresh, &grantAccess, &grantRefresh); err != nil {
		t.Fatal(err)
	}
	if access == nil || len(access) != 0 || refresh == nil || len(refresh) != 0 {
		t.Fatalf("account tokens = %#v, %#v, want empty bytea", access, refresh)
	}
	if grantRefresh == nil || len(grantRefresh) != 0 {
		t.Fatalf("grant refresh token = %#v, want empty bytea", grantRefresh)
	}
	if plain, err := crypto.NewTokenEncryptor(fixtureEncryptionKey).Decrypt(grantAccess); err != nil || plain != "grant-access-token" {
		t.Fatalf("grant access token = %q, %v", plain, err)
	}
}

// A v7.0.0 file lacks tables that later releases encrypt secrets in; the key
// probe skips them and still reads the Mastodon tokens it has.
func TestReadSourceProbesTheSecretsOfAnOlderFile(t *testing.T) {
	t.Parallel()
	path := releaseFixtureFile(t, "v7.0.0")
	probe := func(key string) (int, error) {
		var probed int
		err := ReadSource(t.Context(), path, func(ctx context.Context, source *sql.Tx, has func(table, column string) bool) error {
			if has("x_messaging_grants", "access_token_encrypted") {
				t.Error("v7.0.0 has no X messaging grants")
			}
			var err error
			probed, err = encryptionrotation.ProbeExisting(ctx, source, crypto.NewTokenEncryptor(key), has)
			return err
		})
		return probed, err
	}

	probed, err := probe(fixtureEncryptionKey)
	if err != nil || probed == 0 {
		t.Fatalf("probe with the v7 key = %d, %v", probed, err)
	}
	if _, err := probe("another-strong-encryption-key-0123456789"); err == nil || !strings.Contains(err.Error(), "decrypt") {
		t.Fatalf("probe with another key = %v, want a decryption failure", err)
	}
}

const olderFixturePassword = "Upgrade-Password-123!"

// olderReleaseRows adds rows that the v7 migrations after 144 rewrite: a
// Rendition authored before the fixture's one (149 orders by creation), the
// synthetic "All channels" Social Set older releases created (180 removes it
// unless edited), and engagement items without a native identity (172).
const olderReleaseRows = `
CREATE TEMP TABLE earlier_rendition AS SELECT * FROM renditions;
UPDATE earlier_rendition SET id = 'earlier-rendition', target_key = 'mastodon:earlier', created_at = datetime(created_at, '-1 hour');
INSERT INTO renditions SELECT * FROM earlier_rendition;
INSERT INTO social_sets (id, workspace_id, name, is_default, created_at, updated_at)
	SELECT 'default:' || id, id, 'All channels', 1, '2026-01-01 00:00:00', '2026-01-01 00:00:00' FROM workspaces
	UNION ALL SELECT 'team-set', id, 'Team', 0, '2026-01-01 00:00:00', '2026-01-01 00:00:00' FROM workspaces;
INSERT INTO social_set_accounts (social_set_id, social_account_id, display_order, default_output_profile, created_at)
	SELECT id, 'up-account', 0, '', '2026-01-01 00:00:00' FROM social_sets;
INSERT INTO engagement_items (id, workspace_id, rendition_id, social_account_id, platform, remote_id, last_seen_at)
	SELECT 'bluesky-item', p.workspace_id, r.id, r.social_account_id, 'bluesky', '{"uri":"at://did:plc:fixture/app.bsky.feed.post/1","cid":"c"}', '2026-01-01 00:00:00'
	FROM renditions r JOIN publications p ON p.id = r.publication_id WHERE r.id <> 'earlier-rendition'
	UNION ALL SELECT 'mastodon-item', p.workspace_id, r.id, r.social_account_id, 'mastodon', '109876', '2026-01-01 00:00:00'
	FROM renditions r JOIN publications p ON p.id = r.publication_id WHERE r.id <> 'earlier-rendition';
`

func TestImportsSQLiteFromOlderV7Releases(t *testing.T) {
	t.Parallel()
	for tag, want := range map[string]struct {
		version   int64
		positions map[string]int
	}{
		// 149 orders a v7.0.0 file's Renditions by creation.
		"v7.0.0": {144, map[string]int{"earlier-rendition": 0, "later": 1}},
		// v7.39.0 (the Umbrel pin) already has positions; the copy keeps its own.
		"v7.39.0": {179, map[string]int{"earlier-rendition": 0, "later": 0}},
	} {
		t.Run(tag, func(t *testing.T) {
			t.Parallel()
			ctx := context.Background()
			source := releaseFixtureFile(t, tag)
			execSQLite(t, source, olderReleaseRows)
			target := testdb.NewEmptyURL(t)

			result, err := Import(ctx, source, target, quietOptions(t))
			if err != nil {
				t.Fatal(err)
			}
			if result.SourceVersion != want.version || !result.Committed {
				t.Fatalf("result = %+v", result)
			}
			pool := openPool(t, target)

			var passwordHash string
			if err := pool.QueryRow(ctx, "SELECT password_hash FROM users").Scan(&passwordHash); err != nil {
				t.Fatal(err)
			}
			if !auth.NewService("").CheckPassword(olderFixturePassword, passwordHash) {
				t.Fatal("the v7 password no longer signs in")
			}
			var access, refresh []byte
			if err := pool.QueryRow(ctx, "SELECT access_token_encrypted, refresh_token_encrypted FROM social_accounts WHERE id = 'up-account'").Scan(&access, &refresh); err != nil {
				t.Fatal(err)
			}
			encryptor := crypto.NewTokenEncryptor(fixtureEncryptionKey)
			if plain, err := encryptor.Decrypt(access); err != nil || plain != "up-access-token" {
				t.Fatalf("access token = %q, %v", plain, err)
			}
			if plain, err := encryptor.Decrypt(refresh); err != nil || plain != "up-refresh-token" {
				t.Fatalf("refresh token = %q, %v", plain, err)
			}
			var publications, media int
			if err := pool.QueryRow(ctx, "SELECT (SELECT count(*) FROM publications WHERE status IN ('draft', 'scheduled')), (SELECT count(*) FROM media_attachments)").Scan(&publications, &media); err != nil {
				t.Fatal(err)
			}
			if publications != 2 || media != 1 {
				t.Fatalf("publications = %d, media = %d", publications, media)
			}

			rows, err := pool.Query(ctx, "SELECT id, position FROM renditions")
			if err != nil {
				t.Fatal(err)
			}
			positions := map[string]int{}
			for rows.Next() {
				var id string
				var position int
				if err := rows.Scan(&id, &position); err != nil {
					t.Fatal(err)
				}
				if id != "earlier-rendition" {
					id = "later"
				}
				positions[id] = position
			}
			if err := rows.Err(); err != nil {
				t.Fatal(err)
			}
			if len(positions) != 2 || positions["earlier-rendition"] != want.positions["earlier-rendition"] || positions["later"] != want.positions["later"] {
				t.Fatalf("rendition positions = %v, want %v", positions, want.positions)
			}

			var sets, setAccounts int
			var teamKept bool
			if err := pool.QueryRow(ctx, "SELECT (SELECT count(*) FROM social_sets), EXISTS (SELECT 1 FROM social_sets WHERE id = 'team-set'), (SELECT count(*) FROM social_set_accounts)").Scan(&sets, &teamKept, &setAccounts); err != nil {
				t.Fatal(err)
			}
			if sets != 1 || !teamKept || setAccounts != 1 {
				t.Fatalf("social sets = %d (team kept %v), set accounts = %d; want only the Team set", sets, teamKept, setAccounts)
			}
			var bluesky, mastodon string
			if err := pool.QueryRow(ctx, "SELECT (SELECT native_remote_id FROM engagement_items WHERE id = 'bluesky-item'), (SELECT native_remote_id FROM engagement_items WHERE id = 'mastodon-item')").Scan(&bluesky, &mastodon); err != nil {
				t.Fatal(err)
			}
			if bluesky != "at://did:plc:fixture/app.bsky.feed.post/1" || mastodon != "109876" {
				t.Fatalf("native identities = %q, %q", bluesky, mastodon)
			}
			var leftover bool
			if err := pool.QueryRow(ctx, "SELECT to_regclass('schema_migrations') IS NOT NULL").Scan(&leftover); err != nil || leftover {
				t.Fatalf("v7 history left behind = %v, %v", leftover, err)
			}
		})
	}
}

func TestFailedImportRollsBackAndRetries(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	source := fixtureFile(t)
	before, err := os.ReadFile(source)
	if err != nil {
		t.Fatal(err)
	}
	target := testdb.NewEmptyURL(t)
	pool := openPool(t, target)

	options := quietOptions(t)
	options.beforeVerify = func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, "DELETE FROM jobs WHERE id = 'fixture-job'")
		return err
	}
	if _, err := Import(ctx, source, target, options); !errors.Is(err, errCountMismatch) || !strings.Contains(err.Error(), "jobs") {
		t.Fatalf("Import = %v, want a jobs count mismatch", err)
	}
	if empty, err := isEmpty(ctx, pool); err != nil || !empty {
		t.Fatalf("target empty after failure = %v, %v", empty, err)
	}
	after, err := os.ReadFile(source)
	if err != nil {
		t.Fatalf("source after failure: %v", err)
	}
	if string(after) != string(before) {
		t.Fatal("failed import changed the SQLite file")
	}

	if pending, err := Pending(ctx, source, target); err != nil || !pending {
		t.Fatalf("pending after failure = %v, %v", pending, err)
	}
	if _, err := Import(ctx, source, target, quietOptions(t)); err != nil {
		t.Fatalf("retry: %v", err)
	}
	var jobs int64
	if err := pool.QueryRow(ctx, "SELECT count(*) FROM jobs").Scan(&jobs); err != nil || jobs == 0 {
		t.Fatalf("jobs after retry = %d, %v", jobs, err)
	}
}

func TestDryRunCommitsNothing(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	source := fixtureFile(t)
	target := testdb.NewEmptyURL(t)
	options := quietOptions(t)
	options.DryRun = true
	result, err := Import(ctx, source, target, options)
	if err != nil {
		t.Fatal(err)
	}
	if result.Committed {
		t.Fatal("dry run committed")
	}
	counts := map[string]int64{}
	for _, table := range result.Tables {
		counts[table.Table] = table.Rows
	}
	if counts["users"] != 1 || counts["social_accounts"] != 1 {
		t.Fatalf("dry run counts = users %d, social_accounts %d", counts["users"], counts["social_accounts"])
	}
	if empty, err := isEmpty(ctx, openPool(t, target)); err != nil || !empty {
		t.Fatalf("target empty after dry run = %v, %v", empty, err)
	}
	if _, err := os.Stat(source); err != nil {
		t.Fatalf("dry run moved the source: %v", err)
	}
}

func TestRefusesSQLiteOlderThanV70AndNonEmptyTargets(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	source := fixtureFile(t)
	execSQLite(t, source, "DELETE FROM schema_migrations WHERE version >= 144")
	_, err := Import(ctx, source, testdb.NewEmptyURL(t), quietOptions(t))
	if !errors.Is(err, ErrUnsupportedSource) || !strings.Contains(err.Error(), "v7.45.0") {
		t.Fatalf("Import = %v, want a v7.45.0 hint", err)
	}

	newer := fixtureFile(t)
	execSQLite(t, newer, fmt.Sprintf("INSERT INTO schema_migrations (version, applied_at) VALUES (%d, 0)", MaxSourceVersion+1))
	if _, err := Import(ctx, newer, testdb.NewEmptyURL(t), quietOptions(t)); !errors.Is(err, ErrUnsupportedSource) || !strings.Contains(err.Error(), "newer than OpenPost v7.45.0") {
		t.Fatalf("Import of a newer file = %v", err)
	}

	migrated := testdb.NewURL(t)
	if _, err := Import(ctx, fixtureFile(t), migrated, quietOptions(t)); !errors.Is(err, ErrTargetNotEmpty) {
		t.Fatalf("Import into a migrated database = %v", err)
	}
}

func TestForeignKeyOrderDefersCycles(t *testing.T) {
	t.Parallel()
	tables := map[string][]targetColumn{"a": nil, "b": nil, "c": nil, "d": nil, "e": nil}
	keys := []foreignKey{
		{Name: "b_a", Table: "b", References: "a"},
		{Name: "c_b", Table: "c", References: "b"},
		{Name: "d_e", Table: "d", References: "e"},
		{Name: "e_d", Table: "e", References: "d"},
		{Name: "a_a", Table: "a", References: "a"},
	}
	order, deferred := foreignKeyOrder(tables, keys)
	position := map[string]int{}
	for i, name := range order {
		position[name] = i
	}
	if len(order) != 5 || position["a"] > position["b"] || position["b"] > position["c"] {
		t.Fatalf("order = %v", order)
	}
	names := map[string]bool{}
	for _, key := range deferred {
		names[key.Name] = true
	}
	if len(deferred) != 3 || !names["d_e"] || !names["e_d"] || !names["a_a"] {
		t.Fatalf("deferred = %v", deferred)
	}
}

func TestResetSequencesMovesPastCopiedIDs(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	pool := openPool(t, testdb.NewEmptyURL(t))
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, "CREATE TABLE counters (id bigserial PRIMARY KEY, note text)"); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, "INSERT INTO counters (id, note) VALUES (7, 'a'), (41, 'b')"); err != nil {
		t.Fatal(err)
	}
	if err := database.ResetSequencesTx(ctx, tx); err != nil {
		t.Fatal(err)
	}
	var next int64
	if err := tx.QueryRow(ctx, "INSERT INTO counters (note) VALUES ('c') RETURNING id").Scan(&next); err != nil {
		t.Fatal(err)
	}
	if next != 42 {
		t.Fatalf("next id = %d, want 42", next)
	}
}

func TestConvert(t *testing.T) {
	t.Parallel()
	var repairs textRepairs
	cases := []struct {
		value  any
		column string
		want   any
	}{
		{int64(1), "bool", true},
		{int64(0), "bool", false},
		{"2026-01-02 03:04:05.123456+00:00", "timestamptz", time.Date(2026, 1, 2, 3, 4, 5, 123456000, time.UTC)},
		{"2026-01-02 05:04:05+02:00", "timestamp", time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)},
		{"", "timestamptz", nil},
		{"a\x00b", "text", "ab"},
		{[]byte{0, 1, 2}, "bytea", []byte{0, 1, 2}},
		{"12", "int8", int64(12)},
	}
	for _, tc := range cases {
		got, err := convert(tc.value, targetColumn{Name: "c", Type: tc.column, Nullable: true}, &repairs)
		if err != nil {
			t.Fatalf("convert(%q, %s): %v", tc.value, tc.column, err)
		}
		switch want := tc.want.(type) {
		case time.Time:
			if got.(time.Time).Compare(want) != 0 {
				t.Fatalf("convert(%q) = %v, want %v", tc.value, got, want)
			}
		case []byte:
			if string(got.([]byte)) != string(want) {
				t.Fatalf("convert(%q) = %v", tc.value, got)
			}
		default:
			if got != tc.want {
				t.Fatalf("convert(%q, %s) = %#v, want %#v", tc.value, tc.column, got, tc.want)
			}
		}
	}
	if _, err := convert("yesterday", targetColumn{Name: "c", Type: "timestamptz", Nullable: true}, &repairs); err == nil {
		t.Fatal("unparseable timestamp accepted")
	}
	// The driver reads a zero-length BLOB as a nil []byte, and pgx sends a nil
	// []byte as NULL; only an untyped nil is SQLite NULL.
	for _, value := range []any{[]byte(nil), []byte{}, ""} {
		got, err := convert(value, targetColumn{Name: "c", Type: "bytea"}, &repairs)
		if blob, ok := got.([]byte); err != nil || !ok || blob == nil || len(blob) != 0 {
			t.Fatalf("convert(%#v, bytea) = %#v, %v, want empty bytea", value, got, err)
		}
	}
	if got, err := convert([]byte(nil), targetColumn{Name: "c", Type: "text"}, &repairs); err != nil || got != "" {
		t.Fatalf("convert(nil []byte, text) = %#v, %v", got, err)
	}
	if got, err := convert(nil, targetColumn{Name: "c", Type: "bytea", Nullable: true}, &repairs); err != nil || got != nil {
		t.Fatalf("convert(NULL, bytea) = %#v, %v", got, err)
	}
	if _, err := convert("", targetColumn{Name: "c", Type: "timestamptz"}, &repairs); err == nil {
		t.Fatal("empty timestamp converted to NULL for a NOT NULL column")
	}
}
