package testdb

import (
	"fmt"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestPooledDatabaseIsolationAndReset(t *testing.T) {
	ctx := t.Context()

	t.Run("writes rows, advances sequence, and resets cleanly on the same slot", func(t *testing.T) {
		admin := AdminURL(t)
		tpl, err := migratedTemplate()
		require.NoError(t, err)
		require.True(t, tpl.canPool, "migrated schema should support pooled reuse")

		slot, err := lockPoolSlot(ctx, admin)
		require.NoError(t, err)
		name := fmt.Sprintf("v8pool_%s_%d", tpl.hashPrefix, slot)
		dbURL, err := urlForDatabase(admin, name)
		require.NoError(t, err)
		defer unlockPoolSlot(admin, slot, name)

		require.NoError(t, preparePooledDatabase(ctx, admin, tpl, name, dbURL))

		// Dirty the slot with rows, an append-only table entry, and a sequence bump.
		db := Open(t, dbURL)
		_, err = db.ExecContext(ctx, `INSERT INTO users (id, email) VALUES ('u-1', 'u1@example.test')`)
		require.NoError(t, err)
		_, err = db.ExecContext(ctx, `INSERT INTO organizations (id, name, created_by) VALUES ('o-1', 'Org 1', 'u-1')`)
		require.NoError(t, err)
		_, err = db.ExecContext(ctx, `INSERT INTO workspaces (id, organization_id, name) VALUES ('w-1', 'o-1', 'WS 1')`)
		require.NoError(t, err)
		_, err = db.ExecContext(ctx, `INSERT INTO provider_runtime_control_events (id, provider, state, reason_code, starts_at, operator_ref) VALUES ('ev-1', 'x', 'disabled', 'maintenance', now(), 'op-1')`)
		require.NoError(t, err)
		var seqVal int64
		require.NoError(t, db.NewRaw("SELECT nextval('tracked_link_events_id_seq')").Scan(ctx, &seqVal))
		require.Equal(t, int64(1), seqVal)
		require.NoError(t, db.Close())

		// Re-prepare the exact same slot and verify rows are cleared & sequence restarted.
		require.NoError(t, preparePooledDatabase(ctx, admin, tpl, name, dbURL))
		db2 := Open(t, dbURL)
		var users, orgs, events int
		require.NoError(t, db2.NewRaw("SELECT count(*) FROM users").Scan(ctx, &users))
		require.NoError(t, db2.NewRaw("SELECT count(*) FROM organizations").Scan(ctx, &orgs))
		require.NoError(t, db2.NewRaw("SELECT count(*) FROM provider_runtime_control_events").Scan(ctx, &events))
		require.Zero(t, users)
		require.Zero(t, orgs)
		require.Zero(t, events)
		require.NoError(t, db2.NewRaw("SELECT nextval('tracked_link_events_id_seq')").Scan(ctx, &seqVal))
		require.Equal(t, int64(1), seqVal, "sequence must restart at 1")

		// Mutate DDL on the same slot, close, and verify preparePooledDatabase re-clones cleanly.
		_, err = db2.ExecContext(ctx, `CREATE TABLE testdb_extra_probe (id text PRIMARY KEY)`)
		require.NoError(t, err)
		_, err = db2.ExecContext(ctx, `DROP TABLE auth_rate_limits`)
		require.NoError(t, err)
		require.NoError(t, db2.Close())

		require.NoError(t, preparePooledDatabase(ctx, admin, tpl, name, dbURL))
		db3 := Open(t, dbURL)
		var extraExists, restoredExists bool
		require.NoError(t, db3.NewRaw("SELECT to_regclass('public.testdb_extra_probe') IS NOT NULL").Scan(ctx, &extraExists))
		require.NoError(t, db3.NewRaw("SELECT to_regclass('public.auth_rate_limits') IS NOT NULL").Scan(ctx, &restoredExists))
		require.False(t, extraExists, "extra table from prior test must be gone")
		require.True(t, restoredExists, "dropped table from prior test must be restored")
	})
}

func TestPooledDatabaseParallelIsolation(t *testing.T) {
	t.Parallel()
	for i := range 8 {
		t.Run(fmt.Sprintf("worker-%d", i), func(t *testing.T) {
			t.Parallel()
			db := New(t)
			ctx := t.Context()
			id := fmt.Sprintf("user-%d", i)
			email := fmt.Sprintf("user-%d@example.test", i)
			_, err := db.ExecContext(ctx, `INSERT INTO users (id, email) VALUES (?, ?)`, id, email)
			require.NoError(t, err)
			var count int
			require.NoError(t, db.NewRaw("SELECT count(*) FROM users").Scan(ctx, &count))
			require.Equal(t, 1, count, "parallel tests must never share a database")
		})
	}
}
