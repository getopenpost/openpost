package credentialguard

import (
	"context"
	"database/sql"
	"testing"
	"time"

	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func TestLockUserMutationDoesNotSerializeDifferentUsersPostgres(t *testing.T) {
	db := testdb.New(t)
	db.SetMaxOpenConns(4)
	_, err := db.ExecContext(t.Context(), `
		INSERT INTO users (id, email) VALUES
			('user-1', 'one@example.test'),
			('user-2', 'two@example.test')
	`)
	require.NoError(t, err)

	firstLocked := make(chan struct{})
	releaseFirst := make(chan struct{})
	firstDone := make(chan error, 1)
	go func() {
		firstDone <- db.RunInTx(context.Background(), &sql.TxOptions{}, func(ctx context.Context, tx bun.Tx) error {
			if _, lockErr := LockUserMutation(ctx, tx, "user-1"); lockErr != nil {
				return lockErr
			}
			close(firstLocked)
			<-releaseFirst
			return nil
		})
	}()

	select {
	case <-firstLocked:
	case err := <-firstDone:
		require.NoError(t, err)
		t.Fatal("first user lock completed before the test could hold it")
	case <-time.After(5 * time.Second):
		t.Fatal("timed out acquiring the first user lock")
	}

	secondDone := make(chan error, 1)
	go func() {
		secondDone <- db.RunInTx(context.Background(), &sql.TxOptions{}, func(ctx context.Context, tx bun.Tx) error {
			_, lockErr := LockUserMutation(ctx, tx, "user-2")
			return lockErr
		})
	}()

	select {
	case err := <-secondDone:
		require.NoError(t, err)
	case <-time.After(2 * time.Second):
		close(releaseFirst)
		require.NoError(t, <-firstDone)
		t.Fatal("a different user's row lock was serialized behind the first user")
	}

	close(releaseFirst)
	require.NoError(t, <-firstDone)
}
