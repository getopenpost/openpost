package reposts

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/lifecycle"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func storedExecution(t *testing.T, db *bun.DB, id string) models.RepostExecution {
	t.Helper()
	var execution models.RepostExecution
	require.NoError(t, db.NewSelect().Model(&execution).Where("id = ?", id).Scan(t.Context()))
	return execution
}

func repostFailures(t *testing.T, db *bun.DB) int64 {
	t.Helper()
	count, err := db.NewSelect().Model((*models.PublicationLifecycleEvent)(nil)).
		Where("type = 'repost' AND status = ?", lifecycle.StatusFailed).Count(t.Context())
	require.NoError(t, err)
	return count
}

func TestRepostFailureSaysWhatIsKnown(t *testing.T) {
	for _, tc := range []struct {
		name     string
		err      error
		code     string
		message  string
		failures int64
	}{
		{"refused", &platform.HTTPError{StatusCode: 403}, "provider_write_failed", "X refused", 1},
		{"server error", &platform.HTTPError{StatusCode: 502}, "ambiguous_provider_result", "may already be reposted", 0},
		{"lost answer", context.DeadlineExceeded, "ambiguous_provider_result", "may already be reposted", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db, service, adapter, execution := preparedRepostExecution(t, []Stage{{}}, time.Now().UTC().Add(-time.Minute), 86400)
			adapter.repostErr = tc.err
			require.NoError(t, service.evaluate(t.Context(), execution.ID))
			require.Error(t, service.execute(t.Context(), execution.ID))
			// Nothing sends it again, whatever became of it.
			require.NoError(t, service.sweepDue(t.Context(), time.Now().UTC()))
			require.NoError(t, service.execute(t.Context(), execution.ID))
			require.Len(t, adapter.requests, 1)

			execution = storedExecution(t, db, execution.ID)
			require.Equal(t, StatusFailed, execution.Status)
			require.Equal(t, tc.code, execution.ErrorCode)
			require.Contains(t, execution.ErrorMessage, tc.message)
			require.Equal(t, tc.failures, repostFailures(t, db))
		})
	}
}

func TestRepostThatWasNeverSentSaysSo(t *testing.T) {
	db, service, adapter, execution := preparedRepostExecution(t, []Stage{{}}, time.Now().UTC().Add(-time.Minute), 86400)
	require.NoError(t, service.evaluate(t.Context(), execution.ID))
	_, err := db.NewUpdate().Model((*models.Publication)(nil)).Set("review_id = 'review-1'").Where("id = ?", execution.PublicationID).Exec(t.Context())
	require.NoError(t, err)

	require.Error(t, service.execute(t.Context(), execution.ID))
	require.Empty(t, adapter.requests)
	execution = storedExecution(t, db, execution.ID)
	require.Equal(t, "provider_write_failed", execution.ErrorCode)
	require.Contains(t, execution.ErrorMessage, "did not send")
}

// The network accepted the repost and the worker stopped before recording it.
func TestStoppedWorkerDoesNotLoseAnAcceptedRepost(t *testing.T) {
	db, service, adapter, execution := preparedRepostExecution(t, []Stage{{}}, time.Now().UTC().Add(-time.Minute), 86400)
	require.NoError(t, service.evaluate(t.Context(), execution.ID))
	ready := storedExecution(t, db, execution.ID)
	require.NoError(t, service.execute(t.Context(), execution.ID))
	_, err := db.NewUpdate().Model(&ready).Column("status", "external_id", "external_url", "stage_history_json", "next_check_at", "completed_at").WherePK().Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewUpdate().Model((*models.Job)(nil)).Set("status = 'failed'").Where("type = ?", JobTypeExecute).Exec(t.Context())
	require.NoError(t, err)

	service.MarkAmbiguousWrite(t.Context(), fmt.Sprintf(`{"execution_id":%q}`, execution.ID))
	require.Equal(t, StatusReady, storedExecution(t, db, execution.ID).Status)

	require.NoError(t, service.sweepDue(t.Context(), time.Now().UTC()))
	pending, err := db.NewSelect().Model((*models.Job)(nil)).Where("type = ? AND status = 'pending'", JobTypeExecute).Count(t.Context())
	require.NoError(t, err)
	require.EqualValues(t, 1, pending)
	require.NoError(t, service.execute(t.Context(), execution.ID))
	require.Len(t, adapter.requests, 1, "the receipt answers, the network is not asked again")
	require.Equal(t, StatusSucceeded, storedExecution(t, db, execution.ID).Status)
}

func TestStoppedWorkerLeavesAnUnknownRepostUnconfirmed(t *testing.T) {
	db, service, _, execution := preparedRepostExecution(t, []Stage{{}}, time.Now().UTC().Add(-time.Minute), 86400)
	require.NoError(t, service.evaluate(t.Context(), execution.ID))
	service.MarkAmbiguousWrite(t.Context(), fmt.Sprintf(`{"execution_id":%q}`, execution.ID))
	execution = storedExecution(t, db, execution.ID)
	require.Equal(t, StatusFailed, execution.Status)
	require.Equal(t, "ambiguous_provider_result", execution.ErrorCode)
	require.Zero(t, repostFailures(t, db))
}

func TestUnrepostIsRefusedOnlyWithProof(t *testing.T) {
	for _, tc := range []struct {
		name          string
		err           error
		code, message string
	}{
		{"refused", &platform.HTTPError{StatusCode: 400}, "provider_unrepost_failed", "refused to remove"},
		{"unreadable answer", fmt.Errorf("decode answer"), "provider_unrepost_deadline", "could not confirm"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db, service, adapter, execution := preparedAtSecondStage(t)
			adapter.unrepostErr = tc.err
			err := service.execute(t.Context(), execution.ID)
			if _, again := IsExecutionContinuation(err); again {
				// An unknown removal is repeated safely until the window ends.
				_, err = db.NewUpdate().Model((*models.RepostExecution)(nil)).Set("deadline_at = ?", time.Now().UTC().Add(time.Second)).Where("id = ?", execution.ID).Exec(t.Context())
				require.NoError(t, err)
				err = service.execute(t.Context(), execution.ID)
			}
			require.NoError(t, err)
			execution = storedExecution(t, db, execution.ID)
			require.Equal(t, StatusFailed, execution.Status)
			require.Equal(t, tc.code, execution.ErrorCode)
			require.Contains(t, execution.ErrorMessage, tc.message)
			require.Len(t, adapter.requests, 1)
		})
	}
}
