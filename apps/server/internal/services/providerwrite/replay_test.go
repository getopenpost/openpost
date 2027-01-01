package providerwrite

import (
	"context"
	"errors"
	"net/http"
	"testing"
	"time"

	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

// A replay repeats a write whose first answer was lost. Whatever goes wrong
// with the replay, the first post may still be live.
func TestAFailedReplayLeavesTheFirstWriteUnknown(t *testing.T) {
	limited := &platform.HTTPError{StatusCode: http.StatusTooManyRequests, RetryAfter: 5 * time.Minute}
	for _, tc := range []struct {
		name    string
		replay  func(*Control, platform.PublishResult) (platform.PublishResult, error)
		waiting time.Duration
	}{
		{"rate limited", func(control *Control, prepared platform.PublishResult) (platform.PublishResult, error) {
			return prepared, errors.Join(control.Begin(prepared), limited)
		}, 5 * time.Minute},
		{"refused with proof", func(control *Control, prepared platform.PublishResult) (platform.PublishResult, error) {
			return platform.RefusedResult(prepared), errors.Join(control.Begin(prepared), &platform.HTTPError{StatusCode: http.StatusUnprocessableEntity})
		}, 30 * time.Second},
		{"failed before sending", func(*Control, platform.PublishResult) (platform.PublishResult, error) {
			return platform.PublishResult{}, errors.New("instance is unreachable")
		}, 30 * time.Second},
	} {
		t.Run(tc.name, func(t *testing.T) {
			service := New(newProviderWriteTestDB(t))
			input := providerWriteTestInput(t, "replay")
			prepared := platform.PublishResult{ProviderState: "create_post", RetrySafety: platform.PublishRetryIdempotent, IdempotencyTTL: time.Hour}
			_, err := service.Execute(t.Context(), input, func(_ context.Context, control *Control) (platform.PublishResult, error) {
				require.NoError(t, control.Begin(prepared))
				return prepared, context.DeadlineExceeded
			}, nil)
			require.True(t, IsAmbiguous(err))

			_, err = service.Execute(t.Context(), input, func(_ context.Context, control *Control) (platform.PublishResult, error) {
				return tc.replay(control, prepared)
			}, nil)
			require.True(t, IsAmbiguous(err), "got %v", err)
			waiting, retryable := IsRetryable(err)
			require.True(t, retryable, "the same key is still safe to repeat")
			require.Equal(t, tc.waiting, waiting)
			attempt := latestProviderWriteAttempt(t, service.db, input.OperationID)
			require.Equal(t, 2, attempt.AttemptNumber)
			require.Equal(t, StatusAmbiguous, attempt.Status)
			require.Equal(t, string(platform.PublishRetryIdempotent), attempt.RetrySafety)
		})
	}
}

func TestReplaysEndWithTheFirstWritesKey(t *testing.T) {
	service := New(newProviderWriteTestDB(t))
	started := time.Now().UTC().Truncate(time.Second)
	now := started
	service.now = func() time.Time { return now }
	input := providerWriteTestInput(t, "replay-window")
	sends := 0
	send := func(_ context.Context, control *Control) (platform.PublishResult, error) {
		sends++
		prepared := platform.PublishResult{ProviderState: "create_post", RetrySafety: platform.PublishRetryIdempotent, IdempotencyTTL: time.Hour}
		require.NoError(t, control.Begin(prepared))
		return prepared, context.DeadlineExceeded
	}
	for _, minutes := range []int{0, 30, 59} {
		now = started.Add(time.Duration(minutes) * time.Minute)
		_, err := service.Execute(t.Context(), input, send, nil)
		require.True(t, IsAmbiguous(err))
	}
	require.Equal(t, 3, sends)

	now = started.Add(61 * time.Minute)
	_, err := service.Execute(t.Context(), input, send, nil)
	require.True(t, IsAmbiguous(err))
	_, retryable := IsRetryable(err)
	require.False(t, retryable)
	require.Equal(t, 3, sends, "the network forgot the key, so another send would be a second post")
}

func TestAReplayInterruptedBeforeSendingKeepsItsDeadline(t *testing.T) {
	service := New(newProviderWriteTestDB(t))
	started := time.Now().UTC().Truncate(time.Second)
	now := started
	service.now = func() time.Time { return now }
	input := providerWriteTestInput(t, "replay-interrupted")
	prepared := platform.PublishResult{ProviderState: "create_post", RetrySafety: platform.PublishRetryIdempotent, IdempotencyTTL: time.Hour}
	_, err := service.Execute(t.Context(), input, func(_ context.Context, control *Control) (platform.PublishResult, error) {
		require.NoError(t, control.Begin(prepared))
		return prepared, context.DeadlineExceeded
	}, nil)
	require.True(t, IsAmbiguous(err))
	// The worker stopped after storing the replay and before sending it.
	require.Panics(t, func() {
		_, _ = service.Execute(t.Context(), input, func(context.Context, *Control) (platform.PublishResult, error) { panic("stopped") }, nil)
	})
	require.Equal(t, StatusPrepared, latestProviderWriteAttempt(t, service.db, input.OperationID).Status)

	now = started.Add(2 * time.Hour)
	_, err = service.Execute(t.Context(), input, func(context.Context, *Control) (platform.PublishResult, error) {
		t.Fatal("sent again after the network forgot the key")
		return platform.PublishResult{}, nil
	}, nil)
	require.True(t, IsAmbiguous(err))
	_, retryable := IsRetryable(err)
	require.False(t, retryable)
}
