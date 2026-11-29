package handlers

import (
	"testing"

	"github.com/openpost/backend/internal/testdb"
	"github.com/uptrace/bun"
)

// createHandlerPostgresTestDB opens an isolated schema with the complete
// production migrations applied. The listed models document the fixture.
func createHandlerPostgresTestDB(t testing.TB, _ ...any) *bun.DB {
	t.Helper()
	return testdb.New(t)
}
