// Package organizationguard provides the shared database fence used by
// workspace and Organization job producers. Permanent Organization deletion
// holds the same row lock before its final job scan and removal. Every
// Organization-scoped fence in the server goes through LockWorkspace or
// LockOrganization, so all writers agree on one lock and one lock order
// (Organization before Workspace, publication and job rows).
package organizationguard

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/uptrace/bun"
)

// LockWorkspace takes the Organization fence for the Workspace's
// Organization inside the caller's transaction and returns sql.ErrNoRows when
// the Workspace or its Organization no longer exists. The lock is a
// FOR NO KEY UPDATE row lock: it serializes guarded writers and Organization
// deletion without writing the row, and child inserts that only check the
// Organization key are not blocked.
func LockWorkspace(ctx context.Context, db bun.IDB, workspaceID string) error {
	return lock(ctx, db, "lock Workspace Organization", "o.id = (SELECT organization_id FROM workspaces WHERE id = ?)", workspaceID)
}

// LockPublication takes the same fence as LockWorkspace by Publication ID.
func LockPublication(ctx context.Context, db bun.IDB, publicationID string) error {
	return lock(ctx, db, "lock Publication Organization", "o.id = (SELECT w.organization_id FROM publications p JOIN workspaces w ON w.id = p.workspace_id WHERE p.id = ?)", publicationID)
}

// LockOrganization takes the same fence as LockWorkspace by Organization ID.
func LockOrganization(ctx context.Context, db bun.IDB, organizationID string) error {
	return lock(ctx, db, "lock Organization", "o.id = ?", organizationID)
}

func lock(ctx context.Context, db bun.IDB, operation, where, arg string) error {
	var id string
	err := db.NewSelect().TableExpr("organizations AS o").Column("o.id").
		Where(where, arg).For("NO KEY UPDATE OF o").Scan(ctx, &id)
	if errors.Is(err, sql.ErrNoRows) {
		return sql.ErrNoRows
	}
	if err != nil {
		return fmt.Errorf("%s: %w", operation, err)
	}
	return nil
}

// WithWorkspace runs fn in a transaction that holds the Organization row lock.
// Callers already inside a Bun transaction keep that transaction.
func WithWorkspace(ctx context.Context, db bun.IDB, workspaceID string, fn func(context.Context, bun.IDB) error) error {
	return withLockedScope(ctx, db, workspaceID, LockWorkspace, fn)
}

// WithOrganization serializes Organization-wide policy mutations. Callers
// already inside a Bun transaction keep that transaction.
func WithOrganization(ctx context.Context, db bun.IDB, organizationID string, fn func(context.Context, bun.IDB) error) error {
	return withLockedScope(ctx, db, organizationID, LockOrganization, fn)
}

func withLockedScope(
	ctx context.Context,
	db bun.IDB,
	id string,
	lock func(context.Context, bun.IDB, string) error,
	fn func(context.Context, bun.IDB) error,
) error {
	if root, ok := db.(*bun.DB); ok {
		return root.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
			if err := lock(txCtx, tx, id); err != nil {
				return err
			}
			return fn(txCtx, tx)
		})
	}
	if err := lock(ctx, db, id); err != nil {
		return err
	}
	return fn(ctx, db)
}
