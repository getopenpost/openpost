package database

import (
	"context"
	"database/sql"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func openSingleConnection(t *testing.T, options string) *bun.DB {
	t.Helper()
	url := os.Getenv("OPENPOST_TEST_POSTGRES_URL")
	if url == "" {
		t.Fatal("OPENPOST_TEST_POSTGRES_URL is required")
	}
	if options != "" {
		separator := "?"
		if strings.Contains(url, "?") {
			separator = "&"
		}
		url += separator + options
	}
	previous := preparedMode.Load()
	db, err := Open(url, "all")
	require.NoError(t, err)
	db.SetMaxOpenConns(1)
	t.Cleanup(func() {
		require.NoError(t, db.Close())
		preparedMode.Store(previous)
	})
	return db
}

func preparedStatements(t *testing.T, db bun.IDB) int {
	t.Helper()
	var count int
	require.NoError(t, db.NewRaw("SELECT count(*) FROM pg_prepared_statements").Scan(t.Context(), &count))
	return count
}

func TestOnlyFixedStatementsArePrepared(t *testing.T) {
	db := openSingleConnection(t, "")

	// Bun writes each value into the text, so these are three statements.
	for value := range 3 {
		var got int
		require.NoError(t, db.NewRaw("SELECT ?::int", value).Scan(t.Context(), &got))
		require.Equal(t, value, got)
	}
	require.Zero(t, preparedStatements(t, db))

	for _, value := range []string{"one", "two", "three"} {
		var got string
		require.NoError(t, ScanPrepared(t.Context(), db, "SELECT $1::text", []any{value}, &got))
		require.Equal(t, value, got)
	}
	require.Equal(t, 1, preparedStatements(t, db))
}

func TestDatabaseURLCanOptOutOfNamedStatements(t *testing.T) {
	for _, options := range []string{"default_query_exec_mode=exec", "statement_cache_capacity=0"} {
		t.Run(options, func(t *testing.T) {
			db := openSingleConnection(t, options)
			var got string
			require.NoError(t, ScanPrepared(t.Context(), db, "SELECT $1::text", []any{"value"}, &got))
			require.Equal(t, "value", got)
			require.Zero(t, preparedStatements(t, db))
		})
	}
}

func TestPreparedQueriesJoinTheCallersTransaction(t *testing.T) {
	db := openSingleConnection(t, "")
	require.NoError(t, db.RunInTx(t.Context(), nil, func(ctx context.Context, tx bun.Tx) error {
		_, err := tx.NewRaw("CREATE TEMPORARY TABLE pending_rows (name text) ON COMMIT DROP").Exec(ctx)
		require.NoError(t, err)
		_, err = tx.NewRaw("INSERT INTO pending_rows VALUES ('uncommitted')").Exec(ctx)
		require.NoError(t, err)

		var name string
		require.NoError(t, ScanPrepared(ctx, tx, "SELECT name FROM pending_rows WHERE name = $1", []any{"uncommitted"}, &name))
		require.Equal(t, "uncommitted", name)
		require.ErrorIs(t, ScanPrepared(ctx, tx, "SELECT name FROM pending_rows WHERE name = $1", []any{"missing"}, &name), sql.ErrNoRows)
		return nil
	}))
}

func TestDescribeModesArePassedThrough(t *testing.T) {
	config, err := pgx.ParseConfig("postgres://localhost/openpost?default_query_exec_mode=simple_protocol")
	require.NoError(t, err)
	previous := preparedMode.Load()
	t.Cleanup(func() { preparedMode.Store(previous) })
	configureQueryModes(config)
	require.Equal(t, pgx.QueryExecModeSimpleProtocol, config.DefaultQueryExecMode)
	require.Equal(t, int32(pgx.QueryExecModeSimpleProtocol), preparedMode.Load())
}
