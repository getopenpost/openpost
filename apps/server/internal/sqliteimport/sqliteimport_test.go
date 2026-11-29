package sqliteimport

import (
	"compress/gzip"
	"context"
	"database/sql"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/testdb"
)

// testdata/v7.43.2.db.gz was written by OpenPost v7.43.2 itself: its server
// migrated the file and served a registration and a workspace creation, then
// its models inserted a Mastodon account with tokens encrypted under
// fixtureEncryptionKey, a scheduled publication and a job.
const fixtureEncryptionKey = "v7-fixture-encryption-key-0123456789abcd"

func fixtureFile(t *testing.T) string {
	t.Helper()
	compressed, err := os.Open(filepath.Join("testdata", "v7.43.2.db.gz"))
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
		if _, err := db.Exec(statement); err != nil {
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
	tx, err := db.Begin()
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
	ctx := context.Background()
	source := fixtureFile(t)
	// Timestamp forms v7 wrote besides Bun's own: RFC 3339 from application
	// code, Go's time.String() from the pure-Go driver, CURRENT_TIMESTAMP, and
	// integer seconds.
	execSQLite(t, source,
		`UPDATE users SET created_at = '2025-06-07T08:09:10.5Z'`,
		`UPDATE jobs SET created_at = '2025-06-07 08:09:10.25 +0200 CEST m=+0.000123' WHERE id = 'fixture-job'`,
		`UPDATE voice_profiles SET created_at = '2025-06-07 08:09:10', updated_at = 1749283750`,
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
		metadata_json::jsonb = '{"tags":["a","b"],"nested":{"k":1}}'::jsonb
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
	imported, err := ImportIfNeeded(ctx, again, target, t.Logf)
	if err != nil || imported {
		t.Fatalf("ImportIfNeeded on a migrated database = %v, %v", imported, err)
	}
}

func TestFailedImportRollsBackAndRetries(t *testing.T) {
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

	imported, err := ImportIfNeeded(ctx, source, target, t.Logf)
	if err != nil || !imported {
		t.Fatalf("retry = %v, %v", imported, err)
	}
	var jobs int64
	if err := pool.QueryRow(ctx, "SELECT count(*) FROM jobs").Scan(&jobs); err != nil || jobs == 0 {
		t.Fatalf("jobs after retry = %d, %v", jobs, err)
	}
}

func TestDryRunCommitsNothing(t *testing.T) {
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

func TestRefusesSQLiteOlderThanV740AndNonEmptyTargets(t *testing.T) {
	ctx := context.Background()
	source := fixtureFile(t)
	execSQLite(t, source, "DELETE FROM schema_migrations WHERE version >= 179")
	_, err := Import(ctx, source, testdb.NewEmptyURL(t), quietOptions(t))
	if !errors.Is(err, ErrUnsupportedSource) || !strings.Contains(err.Error(), "v7.43.2") {
		t.Fatalf("Import = %v, want a v7.43.2 hint", err)
	}

	migrated := testdb.NewURL(t)
	if _, err := Import(ctx, fixtureFile(t), migrated, quietOptions(t)); !errors.Is(err, ErrTargetNotEmpty) {
		t.Fatalf("Import into a migrated database = %v", err)
	}
}

func TestForeignKeyOrderDefersCycles(t *testing.T) {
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
		got, err := convert(tc.value, targetColumn{Name: "c", Type: tc.column}, &repairs)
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
	if _, err := convert("yesterday", targetColumn{Name: "c", Type: "timestamptz"}, &repairs); err == nil {
		t.Fatal("unparseable timestamp accepted")
	}
}
