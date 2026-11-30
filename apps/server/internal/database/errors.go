package database

import (
	"errors"

	"github.com/jackc/pgx/v5/pgconn"
)

// PostgreSQL SQLSTATE codes the application classifies.
const (
	CodeUniqueViolation      = "23505"
	CodeForeignKeyViolation  = "23503"
	CodeCheckViolation       = "23514"
	CodeSerializationFailure = "40001"
	CodeDeadlockDetected     = "40P01"
	CodeLockNotAvailable     = "55P03"
	CodeQueryCanceled        = "57014"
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

// IsUniqueViolation reports a unique violation. With constraint names, it
// matches only violations of one of those constraints or unique indexes.
func IsUniqueViolation(err error, constraints ...string) bool {
	return isConstraintError(err, CodeUniqueViolation, constraints)
}

// IsRetryableConflict reports a serialization failure or deadlock: the
// transaction rolled back and can run again from the start.
func IsRetryableConflict(err error) bool {
	code := ErrorCode(err)
	return code == CodeSerializationFailure || code == CodeDeadlockDetected
}

// IsContention reports a conflict that a client can retry shortly: a
// serialization failure, a deadlock, or a lock timeout.
func IsContention(err error) bool {
	return IsRetryableConflict(err) || ErrorCode(err) == CodeLockNotAvailable
}

func isConstraintError(err error, code string, constraints []string) bool {
	var postgresError *pgconn.PgError
	if !errors.As(err, &postgresError) || postgresError.Code != code {
		return false
	}
	if len(constraints) == 0 {
		return true
	}
	for _, constraint := range constraints {
		if postgresError.ConstraintName == constraint {
			return true
		}
	}
	return false
}
