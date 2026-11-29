package jobregistry_test

import (
	"testing"

	"github.com/openpost/backend/internal/testdb"
	"github.com/uptrace/bun"
)

// forEachDatabase runs a job registry test on an isolated migrated PostgreSQL
// database.
func forEachDatabase(t *testing.T, test func(t *testing.T, db *bun.DB)) {
	t.Helper()
	t.Run("postgres", func(t *testing.T) {
		t.Parallel()
		test(t, testdb.New(t))
	})
}
