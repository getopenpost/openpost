package instancebackup

import (
	"context"
	"time"

	"github.com/uptrace/bun"
)

// lockID is the session advisory lock that serializes backup operations
// across every OpenPost process on the database.
const lockID int64 = 0x4f50426b7570 // "OPBkup"

// TryLock takes the backup lock on a dedicated connection, held until release
// is called. ok is false when another process holds it.
func TryLock(ctx context.Context, db *bun.DB) (release func(), ok bool, err error) {
	conn, err := db.DB.Conn(ctx)
	if err != nil {
		return nil, false, err
	}
	if err := conn.QueryRowContext(ctx, "SELECT pg_try_advisory_lock($1)", lockID).Scan(&ok); err != nil || !ok {
		_ = conn.Close()
		return nil, false, err
	}
	return func() {
		unlockCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		_, _ = conn.ExecContext(unlockCtx, "SELECT pg_advisory_unlock($1)", lockID)
		_ = conn.Close()
	}, true, nil
}
