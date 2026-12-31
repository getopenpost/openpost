// Package testdb gives each test its own migrated PostgreSQL database.
//
// OPENPOST_TEST_POSTGRES_URL names a server and a role that can create
// databases. A schema-hashed template database is migrated once, and tests
// lease isolated databases from a cross-process advisory-locked pool backed by
// that template. Before reuse, each pooled database verifies its catalog
// fingerprint matches the template (re-cloning if any DDL ran) and clears only
// tables and sequences touched by the prior test.
package testdb

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/openpost/backend/internal/database"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// URLEnv names the server tests run against.
const URLEnv = "OPENPOST_TEST_POSTGRES_URL"

// maxOpenConnections bounds each test database so parallel packages stay
// within the server's max_connections.
const maxOpenConnections = 8

// templateLockID serializes one-time schema template creation across all
// parallel `go test` package binaries.
const templateLockID int64 = 0x6f7074625f74706c

// cloneTemplateLockID serializes CREATE DATABASE ... TEMPLATE calls across
// parallel test processes so cold pool population never hits SQLSTATE 55006
// contention loops.
const cloneTemplateLockID int64 = 0x6f7074625f636c6e

// poolSlotLockBase is the base PostgreSQL advisory lock key for pooled test
// databases. Each slot k acquires poolSlotLockBase+int64(k) for the lifetime
// of one test, giving crash-safe cross-process mutual exclusion.
const poolSlotLockBase int64 = 0x6f7074625f700000

// maxPooledDirtyBytes caps table bloat in a reused pooled database. When a
// test writes more than this across public tables, the slot is re-cloned clean.
const maxPooledDirtyBytes int64 = 4 * 1024 * 1024

type templateMeta struct {
	Fingerprint  string   `json:"fingerprint"`
	SeededTables []string `json:"seeded_tables"`
}

type templateInfo struct {
	name       string
	hashPrefix string
	meta       templateMeta
	canPool    bool
}

var (
	templateOnce sync.Once
	templateData templateInfo
	templateErr  error

	databaseSequence atomic.Int64

	poolMu    sync.Mutex
	leaseConn *pgx.Conn
	leaseURL  string
	inUse     = map[int]bool{}

	// Test databases are named v8test_<pid>_<n>, legacy templates v8tpl_<pid>,
	// and in-flight template builds v8tpl_build_<pid>.
	ownedDatabaseName = regexp.MustCompile(`^v8(?:test|tpl|tpl_build)_(\d+)(?:_\d+)?$`)
)

// New returns an isolated database with the full schema and foreign keys
// enforced. It is cleaned up when the test ends.
func New(t testing.TB) *bun.DB {
	t.Helper()
	return Open(t, NewURL(t))
}

// NewNoFK returns an isolated migrated database whose sessions run with
// session_replication_role=replica, so fixtures can seed rows without their
// parents. That setting also skips ordinary triggers.
func NewNoFK(t testing.TB) *bun.DB {
	t.Helper()
	return Open(t, withParam(t, NewURL(t), "session_replication_role", "replica"))
}

// NewURL acquires an isolated migrated database and returns its URL. Use it
// with Open when a test needs several handles to one database.
func NewURL(t testing.TB) string {
	t.Helper()
	tpl, err := migratedTemplate()
	require.NoError(t, err, "build the migrated template database")
	if !tpl.canPool {
		return createEphemeralDatabase(t, tpl.name)
	}
	return acquirePooledDatabase(t, tpl)
}

// NewEmptyURL creates an isolated database without any schema and returns its
// URL, for tests of the migration runner itself.
func NewEmptyURL(t testing.TB) string {
	t.Helper()
	return createEphemeralDatabase(t, "template0")
}

// NewTemplateURL creates an isolated ephemeral database cloned from a named
// custom template built once per templateKey across processes. Use this for
// migration fixture baselines (such as the v7.43.2 schema) that are expensive
// to build from scratch on every test.
func NewTemplateURL(t testing.TB, templateKey string, initFn func(context.Context, *bun.DB) error) string {
	t.Helper()
	admin := AdminURL(t)
	tplName, err := ensureCustomTemplate(admin, templateKey, initFn)
	require.NoError(t, err, "build custom template %s", templateKey)
	return createEphemeralDatabase(t, tplName)
}

// Open opens a handle on a test database URL with the "all" role budget. It is
// closed when the test ends.
func Open(t testing.TB, rawURL string) *bun.DB {
	t.Helper()
	db, err := database.Open(rawURL, "all")
	require.NoError(t, err)
	db.SetMaxOpenConns(maxOpenConnections)
	db.SetMaxIdleConns(2)
	t.Cleanup(func() { _ = db.Close() })
	return db
}

// AfterQuery returns a channel that closes when db finishes its next query
// containing fragment. Tests use it to act once code in another goroutine has
// read its state, instead of sleeping. Call it before that code can query: bun
// does not synchronize its hook list.
func AfterQuery(db *bun.DB, fragment string) <-chan struct{} {
	done := make(chan struct{})
	//nolint:staticcheck // WithQueryHook returns a clone, which the services holding db never use.
	db.AddQueryHook(&queryWatch{fragment: fragment, done: done})
	return done
}

type queryWatch struct {
	fragment string
	once     sync.Once
	done     chan struct{}
}

func (*queryWatch) BeforeQuery(ctx context.Context, _ *bun.QueryEvent) context.Context { return ctx }

func (w *queryWatch) AfterQuery(_ context.Context, event *bun.QueryEvent) {
	if strings.Contains(event.Query, w.fragment) {
		w.once.Do(func() { close(w.done) })
	}
}

// AdminURL returns OPENPOST_TEST_POSTGRES_URL and fails the test when it is
// not set.
func AdminURL(t testing.TB) string {
	t.Helper()
	adminURL, err := adminURL()
	if err != nil {
		t.Fatal(err)
	}
	return adminURL
}

func adminURL() (string, error) {
	value := os.Getenv(URLEnv)
	if value == "" {
		return "", fmt.Errorf("%s is required: set it to a PostgreSQL URL whose role can create databases, for example postgres://openpost:openpost@127.0.0.1:5432/openpost?sslmode=disable", URLEnv)
	}
	return value, nil
}

func acquirePooledDatabase(t testing.TB, tpl templateInfo) string {
	t.Helper()
	admin := AdminURL(t)
	ctx := context.Background()

	slot, err := lockPoolSlot(ctx, admin)
	require.NoError(t, err, "acquire pooled test database slot")

	name := fmt.Sprintf("v8pool_%s_%d", tpl.hashPrefix, slot)
	databaseURL, err := urlForDatabase(admin, name)
	if err != nil {
		unlockPoolSlot(admin, slot, "")
		require.NoError(t, err)
	}

	if err := preparePooledDatabase(ctx, admin, tpl, name, databaseURL); err != nil {
		unlockPoolSlot(admin, slot, name)
		require.NoError(t, err, "prepare pooled test database %s", name)
	}

	t.Cleanup(func() {
		unlockPoolSlot(admin, slot, name)
	})
	return databaseURL
}

func lockPoolSlot(ctx context.Context, admin string) (int, error) {
	poolMu.Lock()
	defer poolMu.Unlock()

	conn, err := ensureLeaseConnLocked(ctx, admin)
	if err != nil {
		return -1, err
	}
	for slot := 0; ; slot++ {
		if inUse[slot] {
			continue
		}
		var acquired bool
		if err := conn.QueryRow(ctx, "SELECT pg_try_advisory_lock($1)", poolSlotLockBase+int64(slot)).Scan(&acquired); err != nil {
			resetLeaseConnLocked()
			return -1, fmt.Errorf("try advisory lock for slot %d: %w", slot, err)
		}
		if acquired {
			inUse[slot] = true
			return slot, nil
		}
	}
}

func unlockPoolSlot(admin string, slot int, dbName string) {
	poolMu.Lock()
	defer poolMu.Unlock()

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	if leaseConn != nil && !leaseConn.IsClosed() {
		if dbName != "" {
			_, _ = leaseConn.Exec(ctx,
				"SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
				dbName,
			)
		}
		if _, err := leaseConn.Exec(ctx, "SELECT pg_advisory_unlock($1)", poolSlotLockBase+int64(slot)); err != nil {
			resetLeaseConnLocked()
		}
	} else if dbName != "" {
		_ = execAdmin(ctx, admin, fmt.Sprintf(
			"SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = %s AND pid <> pg_backend_pid()",
			quoteLiteral(dbName),
		))
	}
	delete(inUse, slot)
}

func ensureLeaseConnLocked(ctx context.Context, admin string) (*pgx.Conn, error) {
	if leaseConn != nil && !leaseConn.IsClosed() && leaseURL == admin {
		return leaseConn, nil
	}
	resetLeaseConnLocked()
	conn, err := pgx.Connect(ctx, admin)
	if err != nil {
		return nil, fmt.Errorf("connect to %s: %w", URLEnv, err)
	}
	leaseConn = conn
	leaseURL = admin
	return conn, nil
}

func resetLeaseConnLocked() {
	if leaseConn != nil {
		_ = leaseConn.Close(context.Background())
		leaseConn = nil
		leaseURL = ""
	}
}

func preparePooledDatabase(ctx context.Context, admin string, tpl templateInfo, name, dbURL string) error {
	conn, err := pgx.Connect(ctx, dbURL)
	if err != nil {
		if isDatabaseNotFoundErr(err) {
			return cloneDatabase(ctx, admin, name, tpl.name)
		}
		return fmt.Errorf("connect to pooled database %s: %w", name, err)
	}
	needsReclone, resetErr := resetPooledDatabase(ctx, conn, tpl.meta)
	closeErr := conn.Close(context.WithoutCancel(ctx))
	if resetErr != nil || closeErr != nil || needsReclone {
		if err := dropDatabase(ctx, admin, name); err != nil {
			return fmt.Errorf("drop dirty pooled database %s: %w", name, err)
		}
		return cloneDatabase(ctx, admin, name, tpl.name)
	}
	return nil
}

const inspectPooledDBQuery = `
SELECT
  md5(
    (SELECT count(*)::text || ':' || coalesce(md5(string_agg(
        c.oid::text || ':' || c.relname || ':' || c.relnamespace::text || ':' || c.relkind::text || ':' ||
        c.relpersistence::text || ':' || c.relnatts::text || ':' || c.relhastriggers::text || ':' || c.relrowsecurity::text,
        ',' ORDER BY c.oid)), '')
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema') || '|' ||
    (SELECT count(*)::text || ':' || coalesce(md5(string_agg(
        a.attrelid::text || ':' || a.attnum::text || ':' || a.attname || ':' || a.atttypid::text || ':' ||
        a.atttypmod::text || ':' || a.attnotnull::text || ':' || a.atthasdef::text || ':' || a.attisdropped::text,
        ',' ORDER BY a.attrelid, a.attnum)), '')
     FROM pg_attribute a
     JOIN pg_class c ON c.oid = a.attrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema' AND a.attnum > 0) || '|' ||
    (SELECT count(*)::text || ':' || coalesce(md5(string_agg(
        d.adrelid::text || ':' || d.adnum::text || ':' || pg_get_expr(d.adbin, d.adrelid),
        ',' ORDER BY d.adrelid, d.adnum)), '')
     FROM pg_attrdef d
     JOIN pg_class c ON c.oid = d.adrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema') || '|' ||
    (SELECT count(*)::text || ':' || coalesce(md5(string_agg(
        co.conname || ':' || co.conrelid::text || ':' || co.contype::text || ':' || co.convalidated::text,
        ',' ORDER BY co.oid)), '')
     FROM pg_constraint co
     JOIN pg_namespace n ON n.oid = co.connamespace
     WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema') || '|' ||
    (SELECT count(*)::text || ':' || coalesce(md5(string_agg(
        t.tgname || ':' || t.tgrelid::text || ':' || t.tgenabled::text || ':' || t.tgfoid::text,
        ',' ORDER BY t.oid)), '')
     FROM pg_trigger t
     JOIN pg_class c ON c.oid = t.tgrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema' AND NOT t.tgisinternal) || '|' ||
    (SELECT count(*)::text || ':' || coalesce(md5(string_agg(
        p.proname || ':' || p.proargtypes::text || ':' || md5(p.prosrc),
        ',' ORDER BY p.oid)), '')
     FROM pg_proc p
     JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema') || '|' ||
    (SELECT count(*)::text || ':' || coalesce(string_agg(extname || ':' || extversion, ',' ORDER BY extname), '')
     FROM pg_extension) || '|' ||
    (SELECT count(*)::text || ':' || coalesce(string_agg(nspname, ',' ORDER BY nspname), '')
     FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname <> 'information_schema') || '|' ||
    (SELECT coalesce(string_agg(s.setrole::text || ':' || array_to_string(s.setconfig, ','), ';' ORDER BY s.setrole), '')
     FROM pg_db_role_setting s JOIN pg_database d ON d.oid = s.setdatabase WHERE d.datname = current_database()) || '|' ||
    (SELECT count(*)::text FROM pg_largeobject_metadata) || '|' ||
    (SELECT count(*)::text || ':' || coalesce(string_agg(version::text || ':' || name, ',' ORDER BY version), '')
     FROM schema_versions)
  ) AS fingerprint,
  coalesce((
    SELECT array_agg(c.relname ORDER BY c.relname)
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> 'schema_versions'
      AND pg_relation_size(c.oid, 'main') > 0
  ), '{}'::text[]) AS dirty_tables,
  coalesce((
    SELECT sum(pg_relation_size(c.oid, 'main'))::bigint
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> 'schema_versions'
      AND pg_relation_size(c.oid, 'main') > 0
  ), 0::bigint) AS dirty_bytes,
  coalesce((
    SELECT array_agg(sequencename || ':' || start_value::text ORDER BY sequencename)
    FROM pg_sequences
    WHERE schemaname = 'public' AND last_value IS NOT NULL
  ), '{}'::text[]) AS dirty_sequences
`

func resetPooledDatabase(ctx context.Context, conn *pgx.Conn, expected templateMeta) (bool, error) {
	var (
		fingerprint    string
		dirtyTables    []string
		dirtyBytes     int64
		dirtySequences []string
	)
	if err := conn.QueryRow(ctx, inspectPooledDBQuery).Scan(&fingerprint, &dirtyTables, &dirtyBytes, &dirtySequences); err != nil {
		return true, err
	}
	if fingerprint != expected.Fingerprint || dirtyBytes > maxPooledDirtyBytes {
		return true, nil
	}
	if len(dirtyTables) == 0 && len(dirtySequences) == 0 {
		return false, nil
	}

	var script strings.Builder
	script.WriteString("BEGIN; SET LOCAL session_replication_role = 'replica';")
	for _, table := range dirtyTables {
		script.WriteString(" DELETE FROM ")
		script.WriteString(pgx.Identifier{"public", table}.Sanitize())
		script.WriteByte(';')
	}
	for _, seq := range dirtySequences {
		seqName, startVal, ok := strings.Cut(seq, ":")
		if !ok {
			return true, fmt.Errorf("malformed sequence entry %q", seq)
		}
		script.WriteString(" ALTER SEQUENCE ")
		script.WriteString(pgx.Identifier{"public", seqName}.Sanitize())
		script.WriteString(" RESTART WITH ")
		script.WriteString(startVal)
		script.WriteByte(';')
	}
	script.WriteString(" COMMIT;")

	if _, err := conn.Exec(ctx, script.String()); err != nil {
		return true, err
	}
	return false, nil
}

func createEphemeralDatabase(t testing.TB, template string) string {
	t.Helper()
	admin := AdminURL(t)
	name := fmt.Sprintf("v8test_%d_%d", os.Getpid(), databaseSequence.Add(1))
	ctx := context.Background()
	require.NoError(t, cloneDatabase(ctx, admin, name, template), "create test database")
	t.Cleanup(func() {
		dropCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if err := dropDatabase(dropCtx, admin, name); err != nil {
			t.Errorf("drop test database %s: %v", name, err)
		}
	})
	databaseURL, err := urlForDatabase(admin, name)
	require.NoError(t, err)
	return databaseURL
}

func cloneDatabase(ctx context.Context, admin, name, template string) error {
	conn, err := pgx.Connect(ctx, admin)
	if err != nil {
		return fmt.Errorf("connect to %s: %w", URLEnv, err)
	}
	defer func() { _ = conn.Close(context.WithoutCancel(ctx)) }()

	if _, err := conn.Exec(ctx, "SELECT pg_advisory_lock($1)", cloneTemplateLockID); err != nil {
		return fmt.Errorf("acquire template clone lock: %w", err)
	}
	defer func() {
		_, _ = conn.Exec(context.WithoutCancel(ctx), "SELECT pg_advisory_unlock($1)", cloneTemplateLockID)
	}()

	statement := fmt.Sprintf("CREATE DATABASE %s TEMPLATE %s STRATEGY FILE_COPY", pgx.Identifier{name}.Sanitize(), pgx.Identifier{template}.Sanitize())
	for attempt := range 20 {
		_, err = conn.Exec(ctx, statement)
		if err == nil || !isTemplateBusyErr(err) {
			break
		}
		time.Sleep(time.Duration(25+attempt*15) * time.Millisecond)
	}
	return err
}

func isTemplateBusyErr(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "55006"
}

func isDatabaseNotFoundErr(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "3D000"
}

func ensureCustomTemplate(admin, key string, initFn func(context.Context, *bun.DB) error) (string, error) {
	name := "v8tpl_c_" + key
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()

	if exists, _, _, err := readTemplateComment(ctx, admin, name); err == nil && exists {
		return name, nil
	}

	lockConn, err := pgx.Connect(ctx, admin)
	if err != nil {
		return "", fmt.Errorf("connect to %s: %w", URLEnv, err)
	}
	defer func() { _ = lockConn.Close(context.WithoutCancel(ctx)) }()

	if _, err := lockConn.Exec(ctx, "SELECT pg_advisory_lock($1)", templateLockID); err != nil {
		return "", fmt.Errorf("acquire template advisory lock: %w", err)
	}
	defer func() {
		_, _ = lockConn.Exec(context.WithoutCancel(ctx), "SELECT pg_advisory_unlock($1)", templateLockID)
	}()

	if exists, _, _, err := readTemplateComment(ctx, admin, name); err == nil && exists {
		return name, nil
	}

	buildName := fmt.Sprintf("v8tpl_build_%d", os.Getpid())
	if err := dropDatabase(ctx, admin, buildName); err != nil {
		return "", err
	}
	if err := cloneDatabase(ctx, admin, buildName, "template0"); err != nil {
		return "", fmt.Errorf("create custom template database: %w", err)
	}
	templateURL, err := urlForDatabase(admin, buildName)
	if err != nil {
		return "", err
	}
	db, err := database.Open(templateURL, "migrate")
	if err != nil {
		_ = dropDatabase(context.WithoutCancel(ctx), admin, buildName)
		return "", err
	}
	initErr := initFn(ctx, db)
	closeErr := db.Close()
	if err := errors.Join(initErr, closeErr); err != nil {
		_ = dropDatabase(context.WithoutCancel(ctx), admin, buildName)
		return "", fmt.Errorf("initialize custom template database: %w", err)
	}
	if err := execAdmin(ctx, admin, fmt.Sprintf("ALTER DATABASE %s RENAME TO %s", pgx.Identifier{buildName}.Sanitize(), pgx.Identifier{name}.Sanitize())); err != nil {
		_ = dropDatabase(context.WithoutCancel(ctx), admin, buildName)
		return "", fmt.Errorf("publish custom template database: %w", err)
	}
	return name, nil
}

func migratedTemplate() (templateInfo, error) {
	templateOnce.Do(func() {
		templateData, templateErr = buildTemplate()
	})
	return templateData, templateErr
}

func buildTemplate() (templateInfo, error) {
	admin, err := adminURL()
	if err != nil {
		return templateInfo{}, err
	}
	schemaHash, err := database.SchemaHash()
	if err != nil {
		return templateInfo{}, fmt.Errorf("hash schema: %w", err)
	}
	hashPrefix := schemaHash[:12]
	name := "v8tpl_s_" + hashPrefix

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()

	// Fast path: check existence and cached template metadata without taking
	// the advisory lock or opening any session on the template database.
	if exists, meta, ok, err := readTemplateComment(ctx, admin, name); err == nil && exists && ok {
		return newTemplateInfo(name, hashPrefix, meta), nil
	}

	// Serialize template creation across all parallel `go test` package binaries
	// so the full baseline migration runs once per schema hash instead of N times.
	lockConn, err := pgx.Connect(ctx, admin)
	if err != nil {
		return templateInfo{}, fmt.Errorf("connect to %s: %w", URLEnv, err)
	}
	defer func() { _ = lockConn.Close(context.WithoutCancel(ctx)) }()

	if _, err := lockConn.Exec(ctx, "SELECT pg_advisory_lock($1)", templateLockID); err != nil {
		return templateInfo{}, fmt.Errorf("acquire template advisory lock: %w", err)
	}
	defer func() {
		_, _ = lockConn.Exec(context.WithoutCancel(ctx), "SELECT pg_advisory_unlock($1)", templateLockID)
	}()

	if exists, meta, ok, err := readTemplateComment(ctx, admin, name); err == nil && exists {
		if ok {
			return newTemplateInfo(name, hashPrefix, meta), nil
		}
		computed, err := backfillTemplateComment(ctx, lockConn, admin, name)
		if err != nil {
			return templateInfo{}, err
		}
		return newTemplateInfo(name, hashPrefix, computed), nil
	}

	dropAbandonedDatabases(ctx, admin, name, "v8pool_"+hashPrefix+"_")

	meta, err := createAndPublishTemplate(ctx, lockConn, admin, name)
	if err != nil {
		return templateInfo{}, err
	}
	return newTemplateInfo(name, hashPrefix, meta), nil
}

func backfillTemplateComment(ctx context.Context, lockConn *pgx.Conn, admin, name string) (templateMeta, error) {
	tplURL, err := urlForDatabase(admin, name)
	if err != nil {
		return templateMeta{}, err
	}
	computed, err := computeTemplateMeta(ctx, tplURL)
	if err != nil {
		return templateMeta{}, fmt.Errorf("inspect template database: %w", err)
	}
	if err := writeTemplateComment(ctx, lockConn, name, computed); err != nil {
		return templateMeta{}, fmt.Errorf("record template metadata: %w", err)
	}
	return computed, nil
}

func createAndPublishTemplate(ctx context.Context, lockConn *pgx.Conn, admin, name string) (templateMeta, error) {
	buildName := fmt.Sprintf("v8tpl_build_%d", os.Getpid())
	if err := dropDatabase(ctx, admin, buildName); err != nil {
		return templateMeta{}, err
	}
	if err := execAdmin(ctx, admin, fmt.Sprintf("CREATE DATABASE %s TEMPLATE template0 STRATEGY FILE_COPY", pgx.Identifier{buildName}.Sanitize())); err != nil {
		return templateMeta{}, fmt.Errorf("create template database: %w", err)
	}
	templateURL, err := urlForDatabase(admin, buildName)
	if err != nil {
		return templateMeta{}, err
	}
	db, err := database.Open(templateURL, "migrate")
	if err != nil {
		_ = dropDatabase(context.WithoutCancel(ctx), admin, buildName)
		return templateMeta{}, err
	}
	migrateErr := database.Migrate(ctx, db)
	// CREATE DATABASE ... TEMPLATE and ALTER DATABASE RENAME refuse open sessions.
	closeErr := db.Close()
	if err := errors.Join(migrateErr, closeErr); err != nil {
		_ = dropDatabase(context.WithoutCancel(ctx), admin, buildName)
		return templateMeta{}, fmt.Errorf("migrate template database: %w", err)
	}
	meta, err := computeTemplateMeta(ctx, templateURL)
	if err != nil {
		_ = dropDatabase(context.WithoutCancel(ctx), admin, buildName)
		return templateMeta{}, fmt.Errorf("inspect template database: %w", err)
	}
	if err := writeTemplateComment(ctx, lockConn, buildName, meta); err != nil {
		_ = dropDatabase(context.WithoutCancel(ctx), admin, buildName)
		return templateMeta{}, fmt.Errorf("record template metadata: %w", err)
	}
	if err := execAdmin(ctx, admin, fmt.Sprintf("ALTER DATABASE %s RENAME TO %s", pgx.Identifier{buildName}.Sanitize(), pgx.Identifier{name}.Sanitize())); err != nil {
		_ = dropDatabase(context.WithoutCancel(ctx), admin, buildName)
		return templateMeta{}, fmt.Errorf("publish template database: %w", err)
	}
	return meta, nil
}

func newTemplateInfo(name, hashPrefix string, meta templateMeta) templateInfo {
	canPool := meta.Fingerprint != "" && len(meta.SeededTables) == 0
	return templateInfo{
		name:       name,
		hashPrefix: hashPrefix,
		meta:       meta,
		canPool:    canPool,
	}
}

func computeTemplateMeta(ctx context.Context, dbURL string) (templateMeta, error) {
	conn, err := pgx.Connect(ctx, dbURL)
	if err != nil {
		return templateMeta{}, err
	}
	defer func() { _ = conn.Close(context.WithoutCancel(ctx)) }()

	var (
		fingerprint    string
		dirtyTables    []string
		dirtyBytes     int64
		dirtySequences []string
	)
	if err := conn.QueryRow(ctx, inspectPooledDBQuery).Scan(&fingerprint, &dirtyTables, &dirtyBytes, &dirtySequences); err != nil {
		return templateMeta{}, err
	}
	slices.Sort(dirtyTables)
	return templateMeta{
		Fingerprint:  fingerprint,
		SeededTables: dirtyTables,
	}, nil
}

func readTemplateComment(ctx context.Context, admin, name string) (bool, templateMeta, bool, error) {
	conn, err := pgx.Connect(ctx, admin)
	if err != nil {
		return false, templateMeta{}, false, err
	}
	defer func() { _ = conn.Close(context.WithoutCancel(ctx)) }()

	var comment *string
	err = conn.QueryRow(ctx, "SELECT shobj_description(oid, 'pg_database') FROM pg_database WHERE datname = $1", name).Scan(&comment)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, templateMeta{}, false, nil
	}
	if err != nil {
		return false, templateMeta{}, false, err
	}
	if comment == nil || *comment == "" {
		return true, templateMeta{}, false, nil
	}
	var meta templateMeta
	if err := json.Unmarshal([]byte(*comment), &meta); err != nil || meta.Fingerprint == "" {
		return true, templateMeta{}, false, nil
	}
	return true, meta, true, nil
}

func writeTemplateComment(ctx context.Context, conn *pgx.Conn, name string, meta templateMeta) error {
	payload, err := json.Marshal(meta)
	if err != nil {
		return err
	}
	_, err = conn.Exec(ctx, fmt.Sprintf("COMMENT ON DATABASE %s IS %s", pgx.Identifier{name}.Sanitize(), quoteLiteral(string(payload))))
	return err
}

func quoteLiteral(value string) string {
	return "'" + strings.ReplaceAll(value, "'", "''") + "'"
}

// dropAbandonedDatabases removes test and legacy template databases whose
// creating process on this host has exited, plus stale schema templates and
// stale pooled databases from prior schema hashes.
func dropAbandonedDatabases(ctx context.Context, admin, currentTemplate, currentPoolPrefix string) {
	conn, err := pgx.Connect(ctx, admin)
	if err != nil {
		return
	}
	rows, err := conn.Query(ctx, "SELECT datname FROM pg_database WHERE datname LIKE 'v8test\\_%' OR datname LIKE 'v8tpl\\_%' OR datname LIKE 'v8pool\\_%'")
	if err != nil {
		_ = conn.Close(ctx)
		return
	}
	names, err := pgx.CollectRows(rows, pgx.RowTo[string])
	_ = conn.Close(ctx)
	if err != nil {
		return
	}
	for _, name := range names {
		if name == currentTemplate {
			continue
		}
		if strings.HasPrefix(name, "v8tpl_s_") {
			_ = execAdmin(ctx, admin, fmt.Sprintf("DROP DATABASE IF EXISTS %s", pgx.Identifier{name}.Sanitize()))
			continue
		}
		if strings.HasPrefix(name, "v8pool_") {
			if !strings.HasPrefix(name, currentPoolPrefix) {
				_ = dropDatabase(ctx, admin, name)
			}
			continue
		}
		match := ownedDatabaseName.FindStringSubmatch(name)
		if match == nil {
			continue
		}
		pid, err := strconv.Atoi(match[1])
		if err != nil || processAlive(pid) {
			continue
		}
		_ = dropDatabase(ctx, admin, name)
	}
}

func processAlive(pid int) bool {
	err := syscall.Kill(pid, 0)
	return err == nil || errors.Is(err, syscall.EPERM)
}

func dropDatabase(ctx context.Context, admin, name string) error {
	return execAdmin(ctx, admin, fmt.Sprintf("DROP DATABASE IF EXISTS %s WITH (FORCE)", pgx.Identifier{name}.Sanitize()))
}

func execAdmin(ctx context.Context, admin, statement string) error {
	conn, err := pgx.Connect(ctx, admin)
	if err != nil {
		return fmt.Errorf("connect to %s: %w", URLEnv, err)
	}
	defer func() { _ = conn.Close(context.WithoutCancel(ctx)) }()
	_, err = conn.Exec(ctx, statement)
	return err
}

func urlForDatabase(admin, name string) (string, error) {
	parsed, err := url.Parse(admin)
	if err != nil || parsed.Scheme == "" {
		return "", fmt.Errorf("%s must be a postgres:// URL", URLEnv)
	}
	parsed.Path = "/" + name
	return parsed.String(), nil
}

func withParam(t testing.TB, rawURL, key, value string) string {
	t.Helper()
	parsed, err := url.Parse(rawURL)
	require.NoError(t, err)
	query := parsed.Query()
	query.Set(key, value)
	parsed.RawQuery = query.Encode()
	return parsed.String()
}
