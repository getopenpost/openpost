// Package database opens OpenPost's PostgreSQL database and owns its schema.
package database

import (
	"context"
	"errors"
	"log"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/uptrace/bun"
	"github.com/uptrace/bun/dialect/pgdialect"
)

// poolConfig sizes the connection pool for one process role. pgx has no
// per-read deadline, so a long index build or backfill in the migrate and
// maintenance roles is bounded only by the caller's context, and web or worker
// requests by their own request and job deadlines.
type poolConfig struct {
	MaxOpenConnections    int
	MaxIdleConnections    int
	ConnectionMaxLifetime time.Duration
	ConnectionMaxIdleTime time.Duration
}

func poolConfigForRole(role string) poolConfig {
	config := poolConfig{
		MaxOpenConnections:    20,
		ConnectionMaxLifetime: 30 * time.Minute,
		ConnectionMaxIdleTime: 30 * time.Minute,
	}
	switch normalizeRole(role) {
	case "web":
		config.MaxOpenConnections = 16
	case "worker":
		// About two workers per connection (jobregistry.Lanes): most of a job's
		// time goes to a network, a model or storage, not to the database.
		config.MaxOpenConnections = 16
	case "migrate", "maintenance":
		config.MaxOpenConnections = 2
	}
	// Keep every connection a burst opened. A page load fires about a dozen
	// requests at once; an idle cap below the open cap closes the extra
	// connections as each request ends, so the next page load pays a fresh
	// backend, authentication and cold catalog caches on every connection.
	config.MaxIdleConnections = config.MaxOpenConnections
	return config
}

func normalizeRole(role string) string {
	return strings.ToLower(strings.TrimSpace(role))
}

var (
	ErrDatabaseURLRequired = errors.New("OPENPOST_DATABASE_URL is required")
	ErrInvalidDatabaseURL  = errors.New("parse OPENPOST_DATABASE_URL: invalid PostgreSQL connection string")
)

// parseConnConfig parses a PostgreSQL URL or keyword/value string and pins the
// session time zone to UTC. Parse errors never echo the input, which carries
// the password.
func parseConnConfig(dsn string) (*pgx.ConnConfig, error) {
	if strings.TrimSpace(dsn) == "" {
		return nil, ErrDatabaseURLRequired
	}
	config, err := pgx.ParseConfig(dsn)
	if err != nil {
		return nil, ErrInvalidDatabaseURL
	}
	config.RuntimeParams["timezone"] = "UTC"
	return config, nil
}

// scanTimesInUTC makes the connection return timestamptz values in UTC. pgx
// otherwise converts them to the process zone, so a host whose TZ is not UTC
// would see local offsets in responses, cursors and calendar fields.
func scanTimesInUTC(_ context.Context, conn *pgx.Conn) error {
	conn.TypeMap().RegisterType(&pgtype.Type{
		Name: "timestamptz", OID: pgtype.TimestamptzOID,
		Codec: &pgtype.TimestamptzCodec{ScanLocation: time.UTC},
	})
	return nil
}

// Open returns the Bun handle for a process role, backed by pgx through its
// database/sql adapter. The connection is opened lazily.
func Open(dsn, role string) (*bun.DB, error) {
	connConfig, err := parseConnConfig(dsn)
	if err != nil {
		return nil, err
	}
	return openConfigured(connConfig, role), nil
}

func openConfigured(connConfig *pgx.ConnConfig, role string) *bun.DB {
	configureQueryModes(connConfig)
	pool := poolConfigForRole(role)
	log.Printf(
		"PostgreSQL connection pool configured: role=%s max_open=%d max_idle=%d max_lifetime=%s max_idle_time=%s",
		normalizeRole(role),
		pool.MaxOpenConnections,
		pool.MaxIdleConnections,
		pool.ConnectionMaxLifetime,
		pool.ConnectionMaxIdleTime,
	)
	sqldb := stdlib.OpenDB(*connConfig, stdlib.OptionAfterConnect(scanTimesInUTC))
	sqldb.SetMaxOpenConns(pool.MaxOpenConnections)
	sqldb.SetMaxIdleConns(pool.MaxIdleConnections)
	sqldb.SetConnMaxLifetime(pool.ConnectionMaxLifetime)
	sqldb.SetConnMaxIdleTime(pool.ConnectionMaxIdleTime)
	return bun.NewDB(sqldb, pgdialect.New()).WithQueryHook(newPoolObserverHook(log.Printf))
}

// OpenPool returns a native pgx pool for work that database/sql cannot carry,
// such as LISTEN/NOTIFY and COPY. It uses the role's connection budget and the
// same session settings as Open; the caller closes it.
func OpenPool(ctx context.Context, dsn, role string) (*pgxpool.Pool, error) {
	if strings.TrimSpace(dsn) == "" {
		return nil, ErrDatabaseURLRequired
	}
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return nil, ErrInvalidDatabaseURL
	}
	config.ConnConfig.RuntimeParams["timezone"] = "UTC"
	config.AfterConnect = scanTimesInUTC
	pool := poolConfigForRole(role)
	config.MaxConns = int32(pool.MaxOpenConnections) //nolint:gosec // Role budgets are small constants.
	config.MaxConnLifetime = pool.ConnectionMaxLifetime
	config.MaxConnIdleTime = pool.ConnectionMaxIdleTime
	return pgxpool.NewWithConfig(ctx, config)
}
