package deliveryfailure

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

func TestOutsideSeparatesOtherServicesFromOpenPost(t *testing.T) {
	t.Parallel()
	refusedConnection := &net.OpError{Op: "dial", Err: errors.New("connection refused")}
	for _, tc := range []struct {
		name string
		err  error
		want OutsideFailure
		ours bool
	}{
		{name: "no connection", err: platform.SanitizeTransportError(refusedConnection), want: OutsideFailure{Reason: OutsideUnreachable}},
		{name: "unwrapped connection error", err: fmt.Errorf("discover server: %w", refusedConnection), want: OutsideFailure{Reason: OutsideUnreachable}},
		{name: "outage", err: &platform.HTTPError{StatusCode: 502}, want: OutsideFailure{Reason: OutsideFailing}},
		{name: "rate limit", err: &platform.HTTPError{StatusCode: 429, RetryAfter: time.Minute}, want: OutsideFailure{Reason: OutsideLimited, RetryAfter: time.Minute}},
		{name: "sign-in", err: &platform.HTTPError{StatusCode: 401}, want: OutsideFailure{Reason: OutsideSignIn}},
		{name: "sign-in that cannot be renewed", err: &platform.HTTPError{StatusCode: 400, Code: "invalid_grant"}, want: OutsideFailure{Reason: OutsideSignIn}},
		{name: "permission", err: &platform.HTTPError{StatusCode: 403}, want: OutsideFailure{Reason: OutsideRefused}},
		{name: "gone", err: &platform.HTTPError{StatusCode: 410}, want: OutsideFailure{Reason: OutsideMissing}},
		{name: "AI outage", err: fmt.Errorf("caption: %w", &ai.ProviderError{StatusCode: 503}), want: OutsideFailure{Reason: OutsideFailing}},
		{name: "AI key", err: &ai.ProviderError{StatusCode: 401}, want: OutsideFailure{Reason: OutsideSignIn}},

		{name: "no failure", ours: true},
		{name: "request the service called invalid", err: &platform.HTTPError{StatusCode: 400}, ours: true},
		{name: "answer OpenPost could not read", err: errors.New("decode comments: unexpected end of JSON input"), ours: true},
		{name: "missing row", err: sql.ErrNoRows, ours: true},
		{name: "query", err: &pgconn.PgError{Code: "42703"}, ours: true},
		{name: "database connection", err: fmt.Errorf("load account: %w", &pgconn.PgError{Code: "57P01"}), ours: true},
		{name: "person left", err: platform.SanitizeTransportError(context.Canceled), ours: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			failure, outside := Outside(tc.err)
			require.Equal(t, !tc.ours, outside)
			if outside {
				require.Equal(t, tc.want, failure)
			}
		})
	}
}
