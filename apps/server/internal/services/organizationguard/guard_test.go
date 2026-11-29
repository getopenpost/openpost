package organizationguard

import (
	"context"
	"database/sql"
	"testing"
	"time"

	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func seedGuardedWorkspace(t *testing.T) *bun.DB {
	t.Helper()
	db := testdb.New(t)
	db.SetMaxOpenConns(4)
	for _, statement := range []string{
		`INSERT INTO users (id, email) VALUES ('admin-1', 'admin@example.test')`,
		`INSERT INTO organizations (id, name, created_by) VALUES ('org-1', 'OpenPost', 'admin-1')`,
		`INSERT INTO workspaces (id, organization_id, name) VALUES ('workspace-1', 'org-1', 'Main'), ('workspace-2', 'org-1', 'Second')`,
	} {
		_, err := db.ExecContext(t.Context(), statement)
		require.NoError(t, err)
	}
	return db
}

func TestWorkspaceLocksOfOneOrganizationExcludeEachOther(t *testing.T) {
	db := seedGuardedWorkspace(t)
	ctx := t.Context()

	holder, err := db.BeginTx(ctx, &sql.TxOptions{})
	require.NoError(t, err)
	defer func() { _ = holder.Rollback() }()
	require.NoError(t, LockWorkspace(ctx, holder, "workspace-1"))

	// A sibling Workspace shares the Organization fence, and so does a direct
	// Organization lock. Both wait for the holder.
	for _, lock := range []func(context.Context, bun.IDB) error{
		func(ctx context.Context, tx bun.IDB) error { return LockWorkspace(ctx, tx, "workspace-2") },
		func(ctx context.Context, tx bun.IDB) error { return LockOrganization(ctx, tx, "org-1") },
	} {
		err := db.RunInTx(ctx, &sql.TxOptions{}, func(ctx context.Context, tx bun.Tx) error {
			if _, err := tx.ExecContext(ctx, "SET LOCAL lock_timeout = '100ms'"); err != nil {
				return err
			}
			return lock(ctx, tx)
		})
		require.Equal(t, database.CodeLockNotAvailable, database.ErrorCode(err), "%v", err)
	}

	waiterDone := make(chan error, 1)
	go func() {
		waiterDone <- WithWorkspace(context.Background(), db, "workspace-2", func(context.Context, bun.IDB) error { return nil })
	}()
	select {
	case err := <-waiterDone:
		t.Fatalf("second writer passed the fence while the first held it: %v", err)
	case <-time.After(200 * time.Millisecond):
	}
	require.NoError(t, holder.Commit())
	select {
	case err := <-waiterDone:
		require.NoError(t, err)
	case <-time.After(5 * time.Second):
		t.Fatal("second writer did not acquire the fence after the first committed")
	}
}

func TestLockDoesNotWriteTheOrganizationRow(t *testing.T) {
	db := seedGuardedWorkspace(t)
	ctx := t.Context()
	var before, after string
	require.NoError(t, db.NewRaw("SELECT xmin::text FROM organizations WHERE id = 'org-1'").Scan(ctx, &before))
	require.NoError(t, WithWorkspace(ctx, db, "workspace-1", func(context.Context, bun.IDB) error { return nil }))
	require.NoError(t, WithOrganization(ctx, db, "org-1", func(context.Context, bun.IDB) error { return nil }))
	require.NoError(t, db.NewRaw("SELECT xmin::text FROM organizations WHERE id = 'org-1'").Scan(ctx, &after))
	require.Equal(t, before, after, "a guarded write must not create a new organizations row version")
}

func TestLockReportsMissingScopes(t *testing.T) {
	db := seedGuardedWorkspace(t)
	ctx := t.Context()
	require.ErrorIs(t, WithWorkspace(ctx, db, "missing", func(context.Context, bun.IDB) error { return nil }), sql.ErrNoRows)
	require.ErrorIs(t, WithOrganization(ctx, db, "missing", func(context.Context, bun.IDB) error { return nil }), sql.ErrNoRows)
}
