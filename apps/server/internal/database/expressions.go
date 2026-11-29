package database

import (
	"fmt"
	"regexp"

	"github.com/uptrace/bun"
)

var (
	safeSQLIdentifierExpr = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$`)
	safeJSONKeyExpr       = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)
)

// JSONTextExpr reads one top-level key of a JSON text column as text.
func JSONTextExpr(_ *bun.DB, column, key string) string {
	if !safeSQLIdentifierExpr.MatchString(column) {
		panic(fmt.Sprintf("unsafe SQL column expression %q", column))
	}
	if !safeJSONKeyExpr.MatchString(key) {
		panic(fmt.Sprintf("unsafe JSON key %q", key))
	}
	return fmt.Sprintf("(%s::jsonb ->> '%s')", column, key)
}
