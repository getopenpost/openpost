package database_test

import (
	"encoding/json"
	"os"
	"os/exec"
	"sync"
	"testing"
	"time"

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
		"all":         24,
		"web":         16,
		"worker":      24,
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

// A page load fires a burst of concurrent requests. Connections opened for
// one burst must stay open for the next instead of being closed and reopened.
func TestConcurrentBurstsReuseTheirConnections(t *testing.T) {
	db, err := database.Open(testdb.AdminURL(t), "web")
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, db.Close()) })
	const burst = 12
	run := func() {
		var group sync.WaitGroup
		for range burst {
			group.Go(func() {
				_, err := db.ExecContext(t.Context(), "SELECT pg_sleep(0.05)")
				require.NoError(t, err)
			})
		}
		group.Wait()
	}
	run()
	opened := db.Stats().OpenConnections
	require.GreaterOrEqual(t, opened, burst)
	run()
	stats := db.Stats()
	require.Zero(t, stats.MaxIdleClosed, "burst connections were closed as idle")
	require.Equal(t, opened, stats.OpenConnections, "the second burst opened new connections")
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

// Times read from the database come back in UTC whatever the process zone,
// so callers need not normalize them. Run the non-UTC check in a subprocess so
// time.Local is set once before any pgxpool goroutine starts and never mutated
// again, avoiding a data race under `go test -race`.
func TestScannedTimesAreUTCWhateverTheProcessZone(t *testing.T) {
	if os.Getenv("OPENPOST_TEST_UTC_SCAN_SUBPROCESS") != "1" {
		cmd := exec.CommandContext(t.Context(), os.Args[0], "-test.run=^TestScannedTimesAreUTCWhateverTheProcessZone$")
		cmd.Env = append(os.Environ(), "OPENPOST_TEST_UTC_SCAN_SUBPROCESS=1")
		output, err := cmd.CombinedOutput()
		require.NoError(t, err, "%s", string(output))
		return
	}

	time.Local = time.FixedZone("UTC+9", 9*60*60)
	_, offset := time.Now().Zone()
	require.Equal(t, 9*60*60, offset, "subprocess must run with a non-UTC process zone")

	db := testdb.Open(t, testdb.AdminURL(t))
	var scanned time.Time
	require.NoError(t, db.NewRaw("SELECT TIMESTAMPTZ '2026-01-02 03:04:05+00'").Scan(t.Context(), &scanned))
	require.Equal(t, time.UTC, scanned.Location())
	require.Equal(t, time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC), scanned)

	pool, err := database.OpenPool(t.Context(), testdb.AdminURL(t), "worker")
	require.NoError(t, err)
	t.Cleanup(pool.Close)
	require.NoError(t, pool.QueryRow(t.Context(), "SELECT TIMESTAMPTZ '2026-01-02 03:04:05+00'").Scan(&scanned))
	require.Equal(t, time.UTC, scanned.Location())
}

func TestStripJSONNULKeepsEscapedBackslashes(t *testing.T) {
	t.Parallel()
	encoded, err := json.Marshal(map[string]string{"nul": "a\x00b", "text": `\u0000`, "both": "\\\x00"})
	require.NoError(t, err)
	var decoded map[string]string
	require.NoError(t, json.Unmarshal(database.StripJSONNUL(encoded), &decoded))
	require.Equal(t, map[string]string{"nul": "ab", "text": `\u0000`, "both": `\`}, decoded)
	plain := []byte(`{"a":1}`)
	require.Equal(t, plain, database.StripJSONNUL(plain))
}
