package database_test

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// Tables in the v7.43.2 schema, without v7's schema_migrations.
// v8Tables is the v7 baseline's 212 tables plus those later files add:
// instance_encryption_key (0070), planning_runs (0077), publishing_connections (0079),
// scratchpad_items, scratchpad_media and scratchpad_references (0083), plus four
// management tables (0084), four analytics tables and the totals view (0085),
// decision_ai_calls (0090), two comment triage tables (0091),
// content_freshness_assessments (0092), account_connection_links (0095), review_links and
// review_link_events (0102), person_notes (0104), link_site_icons (0105), rendition_first_comments and
// former_first_comments (0111), five external post comments tables (0114),
// analytics_account_daily_reports (0115), two founder chat tables (0116), and
// nine operator tables plus inbox and organization views (0117-0120), three
// email tables (0121), the GitHub sync checkpoint (0122), four external
// analytics tables (0124), Telegram reaction totals (0125), two tables for
// upload and editor request authority (0133), the evidence for unverified
// diagnostic reports (0134) and six tables for copying new posts (0142).
const v8Tables = 278

func appliedSchemaVersions(t *testing.T, db *bun.DB) []int64 {
	t.Helper()
	var versions []int64
	require.NoError(t, db.NewRaw("SELECT version FROM schema_versions ORDER BY version").Scan(t.Context(), &versions))
	return versions
}

func latestVersions(t *testing.T) []int64 {
	t.Helper()
	versions, err := database.ShippedSchemaVersions()
	require.NoError(t, err)
	return versions
}

func nextVersion(t *testing.T) int64 {
	t.Helper()
	latest, err := database.LatestSchemaVersion()
	require.NoError(t, err)
	return latest + 1
}

func tableExists(t *testing.T, db *bun.DB, table string) bool {
	t.Helper()
	var exists bool
	require.NoError(t, db.NewRaw("SELECT to_regclass(?) IS NOT NULL", table).Scan(t.Context(), &exists))
	return exists
}

func extensionInstalled(t *testing.T, db *bun.DB, name string) bool {
	t.Helper()
	var count int
	require.NoError(t, db.NewRaw("SELECT count(*) FROM pg_extension WHERE extname = ?", name).Scan(t.Context(), &count))
	return count == 1
}

// newV7Database returns an isolated database holding the state v7.43.2 leaves
// behind: the v7 baseline schema (cloned from a one-time template) and its
// migration history at the given version.
func newV7Database(t *testing.T, latestMigration int64) *bun.DB {
	t.Helper()
	baseline := database.BaselineSQL()
	sum := sha256.Sum256([]byte(baseline))
	key := "v7base_" + hex.EncodeToString(sum[:])[:12]
	url := testdb.NewTemplateURL(t, key, func(ctx context.Context, db *bun.DB) error {
		if _, err := db.ExecContext(ctx, baseline); err != nil {
			return err
		}
		_, err := db.ExecContext(ctx, `CREATE TABLE schema_migrations (version BIGINT PRIMARY KEY, applied_at BIGINT NOT NULL)`)
		return err
	})
	db := testdb.Open(t, url)
	_, err := db.ExecContext(t.Context(), `INSERT INTO schema_migrations (version, applied_at) SELECT v, 0 FROM generate_series(1, ?::bigint) v`, latestMigration)
	require.NoError(t, err)
	return db
}

func TestMigrateCreatesTheSchemaOnAnEmptyDatabase(t *testing.T) {
	t.Parallel()
	db := testdb.Open(t, testdb.NewEmptyURL(t))

	err := database.RequireCurrentSchema(t.Context(), db)
	require.ErrorContains(t, err, "openpost migrate")

	require.NoError(t, database.Migrate(t.Context(), db))
	require.NoError(t, database.RequireCurrentSchema(t.Context(), db))
	require.Equal(t, latestVersions(t), appliedSchemaVersions(t, db))

	var tables int
	require.NoError(t, db.NewRaw("SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_name <> 'schema_versions'").Scan(t.Context(), &tables))
	require.Equal(t, v8Tables, tables)
	require.False(t, tableExists(t, db, "schema_migrations"), "fresh v8 databases carry no v7 history")
	for _, extension := range []string{"citext", "pg_trgm", "unaccent"} {
		require.True(t, extensionInstalled(t, db, extension), extension)
	}

	// The jobs trigger from the baseline is live.
	_, err = db.ExecContext(t.Context(), `INSERT INTO jobs (id, type, payload, status, run_at)
		VALUES ('job-1', 'publish_publication', '{}', 'pending', now())`)
	require.ErrorContains(t, err, "active publication jobs require scope_id")

	require.NoError(t, database.Migrate(t.Context(), db), "a second run is a no-op")
	require.Equal(t, latestVersions(t), appliedSchemaVersions(t, db))
}

func TestMigrateAdoptsAFinalV7Database(t *testing.T) {
	t.Parallel()
	// v7.43.2 stopped at 184; 185 (v7.45.0) changed data only, so both hold
	// the baseline schema.
	for _, latest := range []int64{184, database.FinalV7Migration} {
		t.Run(fmt.Sprint(latest), func(t *testing.T) {
			t.Parallel()
			db := newV7Database(t, latest)
			_, err := db.ExecContext(t.Context(), `INSERT INTO users (id, email, created_at) VALUES ('user-1', 'kept@example.test', now())`)
			require.NoError(t, err)

			// Running 0001 again would fail on the existing tables.
			require.NoError(t, database.Migrate(t.Context(), db))
			require.NoError(t, database.RequireCurrentSchema(t.Context(), db))
			require.Equal(t, latestVersions(t), appliedSchemaVersions(t, db))
			require.True(t, extensionInstalled(t, db, "citext"), "later files still run after adoption")

			var email string
			require.NoError(t, db.NewRaw("SELECT email FROM users WHERE id = 'user-1'").Scan(t.Context(), &email))
			require.Equal(t, "kept@example.test", email)
		})
	}
}

func TestMigrateRefusesADatabaseNewerThanTheFinalV7Release(t *testing.T) {
	t.Parallel()
	db := newV7Database(t, database.FinalV7Migration+1)

	err := database.Migrate(t.Context(), db)
	require.ErrorContains(t, err, "newer than OpenPost v7.45.0")
	require.Empty(t, appliedSchemaVersions(t, db))
}

func TestMigrateRefusesADatabaseFromBeforeV70(t *testing.T) {
	t.Parallel()
	db := newV7Database(t, database.OldestV7Migration-1)

	err := database.Migrate(t.Context(), db)
	require.ErrorIs(t, err, database.ErrV7SchemaTooOld)
	require.ErrorContains(t, err, "at migration 143")
	require.ErrorContains(t, err, "Start OpenPost v7.45.0 once")

	require.Empty(t, appliedSchemaVersions(t, db))
	require.False(t, extensionInstalled(t, db, "citext"), "no v8 file runs on a refused database")
	require.Error(t, database.RequireCurrentSchema(t.Context(), db))
}

func TestMigrateRollsBackAFailingFile(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	next := nextVersion(t)
	broken := map[string]string{
		formatName(next, "broken"): `CREATE TABLE v8_rollback_probe (id integer); SELECT 1 / 0;`,
	}

	err := database.MigrateWithExtraFiles(t.Context(), db, broken)
	require.ErrorContains(t, err, "division by zero")
	require.False(t, tableExists(t, db, "v8_rollback_probe"), "statements before the failure roll back")
	require.Equal(t, latestVersions(t), appliedSchemaVersions(t, db))

	fixed := map[string]string{formatName(next, "broken"): `CREATE TABLE v8_rollback_probe (id integer);`}
	require.NoError(t, database.MigrateWithExtraFiles(t.Context(), db, fixed), "the lock was released")
	require.True(t, tableExists(t, db, "v8_rollback_probe"))
	require.Equal(t, append(latestVersions(t), next), appliedSchemaVersions(t, db))
}

func TestMigrateAllowsGapsBetweenSchemaVersions(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	later := nextVersion(t) + 10
	evenLater := later + 7

	require.NoError(t, database.MigrateWithExtraFiles(t.Context(), db, map[string]string{
		formatName(evenLater, "second"): `CREATE TABLE v8_gap_second (id integer);`,
		formatName(later, "first"):      `CREATE TABLE v8_gap_first (id integer); ALTER TABLE v8_gap_first ADD COLUMN later integer;`,
	}))
	require.True(t, tableExists(t, db, "v8_gap_first"))
	require.True(t, tableExists(t, db, "v8_gap_second"))
	require.Equal(t, append(latestVersions(t), later, evenLater), appliedSchemaVersions(t, db))
}

func TestMigrateRefusesDuplicateSchemaVersions(t *testing.T) {
	t.Parallel()
	db := testdb.Open(t, testdb.NewEmptyURL(t))
	next := nextVersion(t)

	err := database.MigrateWithExtraFiles(t.Context(), db, map[string]string{
		formatName(next, "one"): `SELECT 1;`,
		formatName(next, "two"): `SELECT 1;`,
	})
	require.ErrorContains(t, err, "share version")
	require.False(t, tableExists(t, db, "schema_versions"), "nothing runs when the file set is invalid")
}

func TestMigrateRefusesADatabaseWithAnUnknownSchemaVersion(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	removed, kept := nextVersion(t), nextVersion(t)+5
	require.NoError(t, database.MigrateWithExtraFiles(t.Context(), db, map[string]string{
		formatName(removed, "other_build"): `SELECT 1;`,
		formatName(kept, "shared"):         `SELECT 1;`,
	}))

	// A binary without the file refuses the database, whether the version is
	// above its latest or inside a gap of its range.
	err := database.Migrate(t.Context(), db)
	require.ErrorContains(t, err, "does not know")
	err = database.MigrateWithExtraFiles(t.Context(), db, map[string]string{formatName(kept, "shared"): `SELECT 1;`})
	require.ErrorContains(t, err, fmt.Sprintf("schema version %d, which this OpenPost binary does not know", removed))
}

func TestConcurrentMigrationsSerializeOnTheAdvisoryLock(t *testing.T) {
	t.Parallel()
	url := testdb.NewEmptyURL(t)
	first, second := testdb.Open(t, url), testdb.Open(t, url)

	// A runner waits while another session holds the lock.
	holder, err := first.Conn(t.Context())
	require.NoError(t, err)
	_, err = holder.ExecContext(t.Context(), "SELECT pg_advisory_lock(?)", int64(0x4f70656e506f7374))
	require.NoError(t, err)
	blocked := make(chan error, 1)
	go func() { blocked <- database.Migrate(context.WithoutCancel(t.Context()), second) }()
	select {
	case err := <-blocked:
		t.Fatalf("migration ran while the lock was held: %v", err)
	case <-time.After(300 * time.Millisecond):
	}
	require.False(t, tableExists(t, first, "schema_versions"))
	_, err = holder.ExecContext(t.Context(), "SELECT pg_advisory_unlock(?)", int64(0x4f70656e506f7374))
	require.NoError(t, err)
	require.NoError(t, holder.Close())
	select {
	case err := <-blocked:
		require.NoError(t, err)
	case <-time.After(time.Minute):
		t.Fatal("migration did not resume after the lock was released")
	}

	// Two runners racing on a fresh database apply each file once.
	raced := testdb.NewEmptyURL(t)
	runners := []*bun.DB{testdb.Open(t, raced), testdb.Open(t, raced)}
	var wait sync.WaitGroup
	errs := make([]error, len(runners))
	for i, db := range runners {
		wait.Go(func() { errs[i] = database.Migrate(t.Context(), db) })
	}
	wait.Wait()
	for _, err := range errs {
		require.NoError(t, err)
	}
	require.Equal(t, latestVersions(t), appliedSchemaVersions(t, runners[0]))
}

func formatName(version int64, name string) string {
	return fmt.Sprintf("%04d_%s.sql", version, name)
}

func TestMigrationExpiresUnboundUploadTickets(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := newV7Database(t, database.FinalV7Migration)
	for _, statement := range []string{
		`INSERT INTO users (id, email, created_at) VALUES ('user-1', 'user@example.test', now())`,
		`INSERT INTO organizations (id, name, created_by) VALUES ('org-1', 'Org', 'user-1')`,
		`INSERT INTO workspaces (id, organization_id, name) VALUES ('ws-1', 'org-1', 'Studio')`,
		`INSERT INTO mcp_media_upload_tickets (id, ticket_hash, workspace_id, user_id, filename, size, expires_at)
         VALUES ('outstanding','hash','ws-1','user-1','photo.png',256,now()+interval '10 minutes')`,
		`INSERT INTO idempotency_records (id,principal_id,workspace_id,operation_id,idempotency_key,request_hash,state,response_json,expires_at)
         VALUES ('upload','user-1','ws-1','create-local-media-upload-ticket','key','hash','completed','{}',now()+interval '1 hour'),
                ('other','user-1','ws-1','create-post','key','hash','completed','{}',now()+interval '1 hour')`,
	} {
		_, err := db.ExecContext(ctx, statement)
		require.NoError(t, err)
	}
	require.NoError(t, database.Migrate(ctx, db))
	count, err := db.NewSelect().Table("mcp_media_upload_tickets").Count(ctx)
	require.NoError(t, err)
	require.Zero(t, count)
	var receipts []string
	require.NoError(t, db.NewSelect().Table("idempotency_records").Column("id").Scan(ctx, &receipts))
	require.Equal(t, []string{"other"}, receipts)
}
