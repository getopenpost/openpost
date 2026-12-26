package database

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"sync/atomic"

	"github.com/jackc/pgx/v5"
	"github.com/uptrace/bun"
)

// Bun writes argument values into the SQL text, so nearly every statement it
// sends is new text. Preparing those costs an extra round trip and fills each
// connection's statement cache with plans nothing reuses, so Open runs them
// unprepared. QueryPrepared is for the few fixed statements that nearly every
// request runs: PostgreSQL plans them once per connection.

var errUnsupportedHandle = errors.New("prepared queries need a Bun database, connection or transaction")

// preparedMode is how QueryPrepared runs. A database URL that opts out of named
// statements, as a transaction-pooling proxy requires, opts these out too.
var preparedMode atomic.Int32

func configureQueryModes(config *pgx.ConnConfig) {
	mode := pgx.QueryExecModeExec
	if config.DefaultQueryExecMode == pgx.QueryExecModeCacheStatement {
		if config.StatementCacheCapacity > 0 {
			mode = pgx.QueryExecModeCacheStatement
		}
		config.DefaultQueryExecMode = pgx.QueryExecModeExec
	} else {
		mode = config.DefaultQueryExecMode
	}
	preparedMode.Store(int32(mode))
}

type sqlQuerier interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
}

// QueryPrepared runs a fixed statement with $1-style parameters. The text must
// not vary between calls: build it from constants, never from values.
func QueryPrepared(ctx context.Context, db bun.IDB, query string, args ...any) (*sql.Rows, error) {
	var handle sqlQuerier
	switch typed := db.(type) {
	case *bun.DB:
		handle = typed.DB
	case bun.Tx:
		handle = typed.Tx
	case *bun.Tx:
		handle = typed.Tx
	case bun.Conn:
		handle = typed.Conn
	case *bun.Conn:
		handle = typed.Conn
	default:
		return nil, fmt.Errorf("%w: %T", errUnsupportedHandle, db)
	}
	mode := pgx.QueryExecMode(preparedMode.Load())
	return handle.QueryContext(ctx, query, append([]any{mode}, args...)...)
}

// ScanPrepared runs a fixed statement and scans its first row. It returns
// sql.ErrNoRows when there is none.
func ScanPrepared(ctx context.Context, db bun.IDB, query string, args []any, dest ...any) error {
	rows, err := QueryPrepared(ctx, db, query, args...)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	if !rows.Next() {
		if err := rows.Err(); err != nil {
			return err
		}
		return sql.ErrNoRows
	}
	if err := rows.Scan(dest...); err != nil {
		return err
	}
	return rows.Close()
}

// SelectPrepared loads one Bun model by a fixed condition with $1-style
// parameters. It returns sql.ErrNoRows when nothing matches.
func SelectPrepared(ctx context.Context, db bun.IDB, model any, where string, args ...any) error {
	bunDB := db.NewSelect().DB()
	table := bunDB.Table(reflect.TypeOf(model).Elem())
	columns := make([]string, 0, len(table.Fields))
	for _, field := range table.Fields {
		columns = append(columns, string(field.SQLName))
	}
	rows, err := QueryPrepared(ctx, db,
		"SELECT "+strings.Join(columns, ", ")+" FROM "+string(table.SQLName)+" WHERE "+where, args...)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	if !rows.Next() {
		if err := rows.Err(); err != nil {
			return err
		}
		return sql.ErrNoRows
	}
	if err := bunDB.ScanRow(ctx, rows, model); err != nil {
		return err
	}
	return rows.Close()
}
