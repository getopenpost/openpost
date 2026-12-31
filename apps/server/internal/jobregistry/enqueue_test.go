package jobregistry_test

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func TestOneAuthorizationHasOneActiveDeliveryJob(t *testing.T) {
	t.Parallel()
	forEachDatabase(t, testOneAuthorizationHasOneActiveDeliveryJob)
}

func testOneAuthorizationHasOneActiveDeliveryJob(t *testing.T, db *bun.DB) {
	ctx := t.Context()
	payload := `{"publication_id":"publication-1","rendition_id":"rendition-1","authorization_batch_id":"batch-1","authorization_scheduled_at":"2026-11-29T12:00:00Z"}`
	runAt := time.Now().UTC()

	first, created, err := jobregistry.Enqueue(ctx, db, jobregistry.Spec{Type: jobregistry.TypePublishPublication, Payload: payload, RunAt: runAt, Coalesce: true})
	require.NoError(t, err)
	require.True(t, created)
	_, created, err = jobregistry.Enqueue(ctx, db, jobregistry.Spec{Type: jobregistry.TypePublishPublication, Payload: payload, RunAt: runAt, Coalesce: true})
	require.NoError(t, err)
	require.False(t, created, "a repeated request for the same authorization coalesces")
	_, _, err = jobregistry.Enqueue(ctx, db, jobregistry.Spec{Type: jobregistry.TypePublishPublication, Payload: payload, RunAt: runAt})
	require.Error(t, err, "a second active delivery of one authorization is rejected")

	otherTarget := `{"publication_id":"publication-1","rendition_id":"rendition-2","authorization_batch_id":"batch-1"}`
	_, created, err = jobregistry.Enqueue(ctx, db, jobregistry.Spec{Type: jobregistry.TypePublishPublication, Payload: otherTarget, RunAt: runAt})
	require.NoError(t, err)
	require.True(t, created, "each destination of a batch has its own delivery")

	var jobs []models.Job
	require.NoError(t, db.NewSelect().Model(&jobs).Order("id").Scan(ctx))
	require.Len(t, jobs, 2)
	stored := jobs[0]
	if stored.ID != first.ID {
		stored = jobs[1]
	}
	require.Equal(t, "publication-1", stored.ScopeID)
	require.Equal(t, 3, stored.MaxAttempts, "retry policy comes from the registry")
	require.False(t, stored.CreatedAt.IsZero())
}

func TestPublishJobsRequireAnAuthorizationIdentity(t *testing.T) {
	t.Parallel()
	forEachDatabase(t, func(t *testing.T, db *bun.DB) {
		_, _, err := jobregistry.Enqueue(t.Context(), db, jobregistry.Spec{
			Type:    jobregistry.TypePublishPublication,
			Payload: `{"publication_id":"publication-1"}`,
			RunAt:   time.Now().UTC(),
		})
		require.True(t, jobregistry.IsInvalidPayload(err))
		count, err := db.NewSelect().Model((*models.Job)(nil)).Count(t.Context())
		require.NoError(t, err)
		require.Zero(t, count)
	})
}
