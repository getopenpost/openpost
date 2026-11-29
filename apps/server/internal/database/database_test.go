package database_test

import (
	"testing"

	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestOpenRequiresADatabaseURL(t *testing.T) {
	db, err := database.Open("  ", "all")
	require.Nil(t, db)
	require.ErrorContains(t, err, "OPENPOST_DATABASE_URL is required")
}

func TestOpenDoesNotExposeMalformedCredentials(t *testing.T) {
	const password = "do-not-log-this-password"
	db, err := database.Open("postgres://openpost:"+password+"%@localhost/openpost", "all")
	require.Nil(t, db)
	require.Error(t, err)
	require.NotContains(t, err.Error(), password)

	pool, err := database.OpenPool(t.Context(), "postgres://openpost:"+password+"%@localhost/openpost", "all")
	require.Nil(t, pool)
	require.Error(t, err)
	require.NotContains(t, err.Error(), password)
}

func TestPoolBudgetsFollowProcessRole(t *testing.T) {
	dsn := "postgres://openpost:secret@localhost:5432/openpost?sslmode=disable"
	expected := map[string]int{
		"all":         20,
		"web":         16,
		"worker":      8,
		"migrate":     2,
		"maintenance": 2,
	}
	for role, maxOpen := range expected {
		t.Run(role, func(t *testing.T) {
			db, err := database.Open(dsn, role)
			require.NoError(t, err)
			t.Cleanup(func() { require.NoError(t, db.Close()) })
			require.Equal(t, maxOpen, db.Stats().MaxOpenConnections)

			pool, err := database.OpenPool(t.Context(), dsn, role)
			require.NoError(t, err)
			t.Cleanup(pool.Close)
			require.EqualValues(t, maxOpen, pool.Config().MaxConns)
		})
	}
}

func TestConnectionsUseUTCWithoutAStatementTimeout(t *testing.T) {
	db := testdb.Open(t, testdb.AdminURL(t))
	var timezone, statementTimeout string
	require.NoError(t, db.NewRaw("SELECT current_setting('TimeZone'), current_setting('statement_timeout')").Scan(t.Context(), &timezone, &statementTimeout))
	require.Equal(t, "UTC", timezone)
	require.Equal(t, "0", statementTimeout, "long migrations are bounded by their context, not the session")

	pool, err := database.OpenPool(t.Context(), testdb.AdminURL(t), "worker")
	require.NoError(t, err)
	t.Cleanup(pool.Close)
	require.NoError(t, pool.QueryRow(t.Context(), "SELECT current_setting('TimeZone')").Scan(&timezone))
	require.Equal(t, "UTC", timezone)
}

func TestJSONTextExprReadsOneKey(t *testing.T) {
	require.Equal(t, "(job.payload::jsonb ->> 'post_id')", database.JSONTextExpr(nil, "job.payload", "post_id"))
	require.Panics(t, func() { database.JSONTextExpr(nil, "payload; DROP", "post_id") })
	require.Panics(t, func() { database.JSONTextExpr(nil, "payload", "a'b") })
}
