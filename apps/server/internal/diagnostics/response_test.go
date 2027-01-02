package diagnostics

import (
	"context"
	"errors"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/stretchr/testify/require"
)

func TestRequestReportKeepsOnlyFailuresOfOpenPost(t *testing.T) {
	t.Parallel()
	const route = "/api/v1/accounts"
	left, leave := context.WithCancel(WithResponseTracking(t.Context()))
	leave()
	announced := WithResponseTracking(t.Context())
	ExpectStatus(announced, 503)
	for _, tc := range []struct {
		name      string
		ctx       context.Context
		status    int
		err       error
		operation string
	}{
		{name: "outside service failed", status: 424},
		{name: "rate limit", status: 429},
		{name: "feature not set up", status: 501},
		{name: "announced by the handler", ctx: announced, status: 503},
		{name: "nobody waited", ctx: left, status: 500},

		{name: "own failure", status: 500, operation: route},
		{name: "gateway answer we wrote", status: 502, operation: route},
		{name: "another status than the announced one", ctx: announced, status: 500, operation: route},
		{name: "database away", status: 503, err: errors.Join(errors.New("load"), &pgconn.PgError{Code: "57P03"}), operation: operationDatabase},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			ctx := tc.ctx
			if ctx == nil {
				ctx = WithResponseTracking(t.Context())
			}
			report, reported := RequestReport(ctx, "GET", route, tc.status, tc.err)
			require.Equal(t, tc.operation != "", reported)
			require.Equal(t, tc.operation, report.Operation)
			require.True(t, !reported || operationPattern.MatchString(report.Operation))
		})
	}
}
