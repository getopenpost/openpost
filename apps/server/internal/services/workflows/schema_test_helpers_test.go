package workflows

import (
	"testing"

	"github.com/openpost/backend/internal/testdb"
	"github.com/uptrace/bun"
)

func newWorkflowSchemaTestDB(t testing.TB) *bun.DB {
	t.Helper()
	return testdb.New(t)
}
