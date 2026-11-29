package idempotency

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type testResult struct {
	ID string `json:"id"`
}

func newStoreTestDB(t *testing.T) *bun.DB {
	t.Helper()
	db := testdb.New(t)
	_, err := db.ExecContext(t.Context(), `CREATE TABLE effects (id TEXT PRIMARY KEY)`)
	require.NoError(t, err)
	return db
}

func requestFor(key string) Request {
	return Request{
		PrincipalID: "token:token-1",
		WorkspaceID: "workspace-1",
		OperationID: "create-publication",
		Key:         key,
		RequestHash: "hash-a",
		HTTPStatus:  201,
		ExpiresAt:   time.Now().UTC().Add(time.Hour),
	}
}

func TestExecuteReplaysTheOriginalResultWithoutRepeatingTheMutation(t *testing.T) {
	t.Parallel()
	db := newStoreTestDB(t)
	mutations := 0
	execute := func(ctx context.Context, tx bun.Tx) (testResult, error) {
		mutations++
		id := fmt.Sprintf("publication-%d", mutations)
		_, err := tx.ExecContext(ctx, "INSERT INTO effects (id) VALUES (?)", id)
		return testResult{ID: id}, err
	}

	first, err := Execute(t.Context(), db, requestFor("event-1"), execute)
	require.NoError(t, err)
	require.False(t, first.Replayed)
	require.Equal(t, testResult{ID: "publication-1"}, first.Value)

	replay, err := Execute(t.Context(), db, requestFor("event-1"), execute)
	require.NoError(t, err)
	require.True(t, replay.Replayed)
	require.Equal(t, first.Value, replay.Value)
	require.Equal(t, 1, mutations)
}

func TestExecuteRejectsKeyReuseWithDifferentInput(t *testing.T) {
	t.Parallel()
	db := newStoreTestDB(t)
	_, err := Execute(t.Context(), db, requestFor("event-2"), func(context.Context, bun.Tx) (testResult, error) {
		return testResult{ID: "publication-1"}, nil
	})
	require.NoError(t, err)

	changed := requestFor("event-2")
	changed.RequestHash = "hash-b"
	_, err = Execute(t.Context(), db, changed, func(context.Context, bun.Tx) (testResult, error) {
		return testResult{ID: "publication-2"}, nil
	})
	require.ErrorIs(t, err, ErrConflict)
}

func TestExecuteRollsBackTheClaimAndMutationTogether(t *testing.T) {
	t.Parallel()
	db := newStoreTestDB(t)
	request := requestFor("event-3")
	_, err := Execute(t.Context(), db, request, func(ctx context.Context, tx bun.Tx) (testResult, error) {
		_, insertErr := tx.ExecContext(ctx, "INSERT INTO effects (id) VALUES ('rolled-back')")
		require.NoError(t, insertErr)
		return testResult{}, errors.New("mutation failed")
	})
	require.EqualError(t, err, "mutation failed")

	result, err := Execute(t.Context(), db, request, func(ctx context.Context, tx bun.Tx) (testResult, error) {
		_, insertErr := tx.ExecContext(ctx, "INSERT INTO effects (id) VALUES ('committed')")
		return testResult{ID: "committed"}, insertErr
	})
	require.NoError(t, err)
	require.False(t, result.Replayed)

	var count int
	require.NoError(t, db.NewRaw("SELECT COUNT(*) FROM effects").Scan(t.Context(), &count))
	require.Equal(t, 1, count)
}

func TestExecuteScopesKeysByPrincipalWorkspaceAndOperation(t *testing.T) {
	t.Parallel()
	db := newStoreTestDB(t)
	requests := []Request{
		requestFor("shared-key"),
		requestFor("shared-key"),
		requestFor("shared-key"),
		requestFor("shared-key"),
	}
	requests[1].PrincipalID = "token:token-2"
	requests[2].WorkspaceID = "workspace-2"
	requests[3].OperationID = "publish-publication"
	for index, request := range requests {
		result, err := Execute(t.Context(), db, request, func(context.Context, bun.Tx) (testResult, error) {
			return testResult{ID: fmt.Sprintf("publication-%d", index+1)}, nil
		})
		require.NoError(t, err)
		require.False(t, result.Replayed)
		require.Equal(t, fmt.Sprintf("publication-%d", index+1), result.Value.ID)
	}
}

func TestExecuteSerializesConcurrentDuplicates(t *testing.T) {
	t.Parallel()
	db := newStoreTestDB(t)
	start := make(chan struct{})
	results := make([]Result[testResult], 2)
	errorsByCall := make([]error, 2)
	var mutationCount atomic.Int32
	var wait sync.WaitGroup
	for index := range results {
		wait.Add(1)
		go func() {
			defer wait.Done()
			<-start
			results[index], errorsByCall[index] = Execute(t.Context(), db, requestFor("concurrent"), func(context.Context, bun.Tx) (testResult, error) {
				mutationCount.Add(1)
				return testResult{ID: "publication-only"}, nil
			})
		}()
	}
	close(start)
	wait.Wait()

	require.NoError(t, errorsByCall[0])
	require.NoError(t, errorsByCall[1])
	require.Equal(t, int32(1), mutationCount.Load())
	require.Equal(t, results[0].Value, results[1].Value)
	require.NotEqual(t, results[0].Replayed, results[1].Replayed)
}

func TestExecuteTakesOverAnExpiredRecord(t *testing.T) {
	t.Parallel()
	db := newStoreTestDB(t)
	mutations := 0
	execute := func(ctx context.Context, tx bun.Tx) (testResult, error) {
		mutations++
		return testResult{ID: fmt.Sprintf("publication-%d", mutations)}, nil
	}
	_, err := Execute(t.Context(), db, requestFor("event-1"), execute)
	require.NoError(t, err)
	_, err = db.ExecContext(t.Context(), "UPDATE idempotency_records SET expires_at = now() - interval '1 minute'")
	require.NoError(t, err)

	// An expired key runs again, even with different input, and stores the new result.
	request := requestFor("event-1")
	request.RequestHash = "hash-b"
	second, err := Execute(t.Context(), db, request, execute)
	require.NoError(t, err)
	require.False(t, second.Replayed)
	require.Equal(t, testResult{ID: "publication-2"}, second.Value)
	replay, err := Execute(t.Context(), db, request, execute)
	require.NoError(t, err)
	require.True(t, replay.Replayed)
	require.Equal(t, second.Value, replay.Value)
	require.Equal(t, 2, mutations)
	var count int
	require.NoError(t, db.NewRaw("SELECT count(*) FROM idempotency_records").Scan(t.Context(), &count))
	require.Equal(t, 1, count)
}
