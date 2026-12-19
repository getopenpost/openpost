package platform

import (
	"context"
	"errors"
	"net/http"
	"time"
)

// metaPropagationBackoff is the delay unit between retries; attempt n waits
// n units, so five attempts span about 20 seconds.
var metaPropagationBackoff = 2 * time.Second

// Retry only a confirmed media-readiness rejection of this operation. Reuse
// its container IDs; replaying the whole publish can duplicate earlier posts.
func doMetaPropagationForm(ctx context.Context, endpoint string, payload map[string]string, rejection metaCodeKey) ([]byte, error) {
	return retryMetaPropagation(ctx, func() ([]byte, error) {
		return DoFormURLEncoded(ctx, http.MethodPost, endpoint, payload, nil)
	}, func(err *HTTPError) bool {
		return err.StatusCode == http.StatusBadRequest && err.Code == rejection.code && err.Subcode == rejection.subcode
	})
}

func retryMetaPropagation[T any](ctx context.Context, call func() (T, error), retry func(*HTTPError) bool) (T, error) {
	var zero T
	const maxAttempts = 5
	for attempt := 1; ; attempt++ {
		if err := ctx.Err(); err != nil {
			return zero, err
		}
		body, err := call()
		var providerErr *HTTPError
		if err == nil || attempt == maxAttempts || !errors.As(err, &providerErr) || !retry(providerErr) {
			return body, err
		}
		select {
		case <-ctx.Done():
			return zero, ctx.Err()
		case <-time.After(time.Duration(attempt) * metaPropagationBackoff):
		}
	}
}
