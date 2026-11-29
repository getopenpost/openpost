// Package testdb gives each test its own migrated PostgreSQL database.
//
// OPENPOST_TEST_POSTGRES_URL names a server and a role that can create
// databases. Each test binary migrates one template database, and every test
// clones it with CREATE DATABASE ... TEMPLATE, which takes milliseconds.
package testdb

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/openpost/backend/internal/database"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// URLEnv names the server tests run against.
const URLEnv = "OPENPOST_TEST_POSTGRES_URL"

// maxOpenConnections bounds each test database so parallel packages stay
// within the server's max_connections.
const maxOpenConnections = 8

var (
	templateOnce sync.Once
	templateName string
	templateErr  error

	databaseSequence atomic.Int64

	// Test databases are named v8test_<pid>_<n> and templates v8tpl_<pid>, so
	// a later run can drop what a killed process left behind.
	ownedDatabaseName = regexp.MustCompile(`^v8(?:test|tpl)_(\d+)(?:_\d+)?$`)
)

// New returns an isolated database with the full schema and foreign keys
// enforced. It is dropped when the test ends.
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

// NewURL creates an isolated migrated database and returns its URL. Use it
// with Open when a test needs several handles to one database.
func NewURL(t testing.TB) string {
	t.Helper()
	template, err := migratedTemplate()
	require.NoError(t, err, "build the migrated template database")
	return createDatabase(t, template)
}

// NewEmptyURL creates an isolated database without any schema and returns its
// URL, for tests of the migration runner itself.
func NewEmptyURL(t testing.TB) string {
	t.Helper()
	return createDatabase(t, "template0")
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

func createDatabase(t testing.TB, template string) string {
	t.Helper()
	admin := AdminURL(t)
	name := fmt.Sprintf("v8test_%d_%d", os.Getpid(), databaseSequence.Add(1))
	ctx := context.Background()
	err := execAdmin(ctx, admin, fmt.Sprintf("CREATE DATABASE %s TEMPLATE %s", pgx.Identifier{name}.Sanitize(), pgx.Identifier{template}.Sanitize()))
	require.NoError(t, err, "create test database")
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

func migratedTemplate() (string, error) {
	templateOnce.Do(func() {
		templateName, templateErr = buildTemplate()
	})
	return templateName, templateErr
}

func buildTemplate() (string, error) {
	admin, err := adminURL()
	if err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	dropAbandonedDatabases(ctx, admin)

	name := fmt.Sprintf("v8tpl_%d", os.Getpid())
	if err := dropDatabase(ctx, admin, name); err != nil {
		return "", err
	}
	if err := execAdmin(ctx, admin, fmt.Sprintf("CREATE DATABASE %s TEMPLATE template0", pgx.Identifier{name}.Sanitize())); err != nil {
		return "", fmt.Errorf("create template database: %w", err)
	}
	templateURL, err := urlForDatabase(admin, name)
	if err != nil {
		return "", err
	}
	db, err := database.Open(templateURL, "migrate")
	if err != nil {
		return "", err
	}
	migrateErr := database.Migrate(ctx, db)
	// CREATE DATABASE ... TEMPLATE refuses a template with open sessions.
	closeErr := db.Close()
	if err := errors.Join(migrateErr, closeErr); err != nil {
		return "", fmt.Errorf("migrate template database: %w", err)
	}
	return name, nil
}

// dropAbandonedDatabases removes test and template databases whose creating
// process on this host has exited.
func dropAbandonedDatabases(ctx context.Context, admin string) {
	conn, err := pgx.Connect(ctx, admin)
	if err != nil {
		return
	}
	rows, err := conn.Query(ctx, "SELECT datname FROM pg_database WHERE datname LIKE 'v8test\\_%' OR datname LIKE 'v8tpl\\_%'")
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
