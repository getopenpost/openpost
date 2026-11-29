package feedback

import (
	"context"
	"testing"
	"time"

	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

// TestAllowSubmissionPostgres guards the ON CONFLICT DO UPDATE rate-limit
// upsert against bun's table-alias handling. Postgres rejects an unqualified
// column reference in ON CONFLICT DO UPDATE when the target table is aliased
// (bun aliases models automatically), which surfaced as a 503 on feedback
// submission in production. The window is a full day so the test cannot race
// a window boundary while asserting the limit.
func TestAllowSubmissionPostgres(t *testing.T) {
	ctx := context.Background()
	db := testdb.New(t)
	_, err := db.ExecContext(ctx, `INSERT INTO users (id, email) VALUES ('user-1', 'user-1@example.test')`)
	require.NoError(t, err)

	service := NewService(db, Config{}, nil)
	const limit = 5
	const window = 24 * time.Hour
	for attempt := 0; attempt < limit; attempt++ {
		allowed, err := service.AllowSubmission(ctx, "user-1", limit, window)
		require.NoError(t, err)
		require.True(t, allowed, "attempt %d should be allowed", attempt+1)
	}
	allowed, err := service.AllowSubmission(ctx, "user-1", limit, window)
	require.NoError(t, err)
	require.False(t, allowed, "limit must be enforced through the Postgres upsert")

	var count int
	require.NoError(t, db.NewSelect().
		Table("feedback_rate_limit_windows").
		ColumnExpr("COUNT(*)").
		Where("user_id = ?", "user-1").
		Scan(ctx, &count))
	require.Equal(t, 1, count, "rate limit must live in a single window row")
}
