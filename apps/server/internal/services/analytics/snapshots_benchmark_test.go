package analytics

import (
	"testing"

	"github.com/openpost/backend/internal/testdb"
	"github.com/uptrace/bun"
)

func analyticsSnapshotTestDB(t testing.TB, _ string, _ ...any) *bun.DB {
	t.Helper()
	return testdb.NewNoFK(t)
}
