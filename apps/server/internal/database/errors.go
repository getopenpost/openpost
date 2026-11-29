package database

import (
	"errors"

	"github.com/jackc/pgx/v5/pgconn"
)

// ErrorCode returns the PostgreSQL SQLSTATE carried by err, or "" when err
// did not come from the server.
func ErrorCode(err error) string {
	var postgresError *pgconn.PgError
	if errors.As(err, &postgresError) {
		return postgresError.Code
	}
	return ""
}
