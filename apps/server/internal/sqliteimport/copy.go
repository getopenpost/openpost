package sqliteimport

import (
	"context"
	"database/sql"
	"fmt"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"
)

type tablePlan struct {
	Name       string
	Columns    []targetColumn
	SourceRows int64
}

type foreignKey struct {
	Name       string
	Table      string
	References string
	Definition string
}

type copyPlan struct {
	// tables are the tables present in both databases, parents first.
	tables []tablePlan
	// empty are PostgreSQL tables the SQLite file does not have.
	empty []string
	// deferred are foreign keys inside a cycle or on their own table, dropped
	// for the copy and validated again before commit.
	deferred []foreignKey
	skipped  []TableCount
}

func planCopy(ctx context.Context, tx pgx.Tx, source *sql.Tx) (copyPlan, error) {
	targets, err := targetColumns(ctx, tx)
	if err != nil {
		return copyPlan{}, err
	}
	keys, err := foreignKeys(ctx, tx)
	if err != nil {
		return copyPlan{}, err
	}
	sourceTables, err := sqliteTables(ctx, source)
	if err != nil {
		return copyPlan{}, err
	}

	var plan copyPlan
	order, deferred := foreignKeyOrder(targets, keys)
	plan.deferred = deferred
	for _, name := range order {
		sourceName, ok := sourceTables[name]
		if !ok {
			plan.empty = append(plan.empty, name)
			continue
		}
		sourceColumns, err := sqliteColumns(ctx, source, sourceName)
		if err != nil {
			return copyPlan{}, err
		}
		var columns []targetColumn
		for _, column := range targets[name] {
			if sourceColumns[column.Name] {
				columns = append(columns, column)
			}
		}
		rows, err := sqliteCount(ctx, source, sourceName)
		if err != nil {
			return copyPlan{}, err
		}
		plan.tables = append(plan.tables, tablePlan{Name: name, Columns: columns, SourceRows: rows})
	}
	for name, sourceName := range sourceTables {
		if _, ok := targets[name]; ok {
			continue
		}
		rows, err := sqliteCount(ctx, source, sourceName)
		if err != nil {
			return copyPlan{}, err
		}
		plan.skipped = append(plan.skipped, TableCount{Table: sourceName, Rows: rows})
	}
	slices.SortFunc(plan.skipped, func(a, b TableCount) int { return strings.Compare(a.Table, b.Table) })
	return plan, nil
}

// targetColumns reads the current schema's tables and their insertable
// columns from information_schema; types are never assumed.
func targetColumns(ctx context.Context, tx pgx.Tx) (map[string][]targetColumn, error) {
	rows, err := tx.Query(ctx, `
		SELECT c.table_name, c.column_name, c.udt_name, c.is_nullable = 'YES'
		FROM information_schema.columns c
		JOIN information_schema.tables t
			ON t.table_schema = c.table_schema AND t.table_name = c.table_name
		WHERE c.table_schema = current_schema()
			AND t.table_type = 'BASE TABLE'
			AND c.is_generated = 'NEVER'
			AND c.table_name <> 'schema_versions'
		ORDER BY c.table_name, c.ordinal_position`)
	if err != nil {
		return nil, fmt.Errorf("read target columns: %w", err)
	}
	defer rows.Close()
	tables := map[string][]targetColumn{}
	for rows.Next() {
		var table string
		var column targetColumn
		if err := rows.Scan(&table, &column.Name, &column.Type, &column.Nullable); err != nil {
			return nil, fmt.Errorf("read target columns: %w", err)
		}
		tables[table] = append(tables[table], column)
	}
	return tables, rows.Err()
}

func foreignKeys(ctx context.Context, tx pgx.Tx) ([]foreignKey, error) {
	rows, err := tx.Query(ctx, `
		SELECT con.conname, child.relname, parent.relname, pg_get_constraintdef(con.oid)
		FROM pg_constraint con
		JOIN pg_class child ON child.oid = con.conrelid
		JOIN pg_class parent ON parent.oid = con.confrelid
		JOIN pg_namespace n ON n.oid = child.relnamespace
		WHERE con.contype = 'f' AND n.nspname = current_schema()
		ORDER BY child.relname, con.conname`)
	if err != nil {
		return nil, fmt.Errorf("read foreign keys: %w", err)
	}
	defer rows.Close()
	var keys []foreignKey
	for rows.Next() {
		var key foreignKey
		if err := rows.Scan(&key.Name, &key.Table, &key.References, &key.Definition); err != nil {
			return nil, fmt.Errorf("read foreign keys: %w", err)
		}
		keys = append(keys, key)
	}
	return keys, rows.Err()
}

// foreignKeyOrder sorts tables parents first. Self references and cycles
// cannot be ordered, so their constraints are returned for deferral.
func foreignKeyOrder(tables map[string][]targetColumn, keys []foreignKey) ([]string, []foreignKey) {
	parents := map[string]map[string]bool{}
	for name := range tables {
		parents[name] = map[string]bool{}
	}
	for _, key := range keys {
		_, hasParent := tables[key.References]
		if key.Table != key.References && parents[key.Table] != nil && hasParent {
			parents[key.Table][key.References] = true
		}
	}
	names := make([]string, 0, len(tables))
	for name := range tables {
		names = append(names, name)
	}
	slices.Sort(names)

	placed := map[string]bool{}
	var order []string
	for len(order) < len(names) {
		progressed := false
		for _, name := range names {
			if placed[name] {
				continue
			}
			ready := true
			for parent := range parents[name] {
				if !placed[parent] {
					ready = false
					break
				}
			}
			if ready {
				placed[name] = true
				order = append(order, name)
				progressed = true
			}
		}
		if !progressed {
			break
		}
	}
	cyclic := map[string]bool{}
	for _, name := range names {
		if !placed[name] {
			cyclic[name] = true
			order = append(order, name)
		}
	}
	var deferred []foreignKey
	for _, key := range keys {
		if key.Table == key.References || (cyclic[key.Table] && cyclic[key.References]) {
			deferred = append(deferred, key)
		}
	}
	return order, deferred
}

// sqliteTables maps lower-cased table names to their SQLite spelling.
func sqliteTables(ctx context.Context, source *sql.Tx) (map[string]string, error) {
	rows, err := source.QueryContext(ctx, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
	if err != nil {
		return nil, fmt.Errorf("list SQLite tables: %w", err)
	}
	defer func() { _ = rows.Close() }()
	tables := map[string]string{}
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, fmt.Errorf("list SQLite tables: %w", err)
		}
		tables[strings.ToLower(name)] = name
	}
	return tables, rows.Err()
}

func sqliteColumns(ctx context.Context, source *sql.Tx, table string) (map[string]bool, error) {
	rows, err := source.QueryContext(ctx, "SELECT name FROM pragma_table_info(?)", table)
	if err != nil {
		return nil, fmt.Errorf("read SQLite columns of %s: %w", table, err)
	}
	defer func() { _ = rows.Close() }()
	columns := map[string]bool{}
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, fmt.Errorf("read SQLite columns of %s: %w", table, err)
		}
		columns[strings.ToLower(name)] = true
	}
	return columns, rows.Err()
}

func sqliteCount(ctx context.Context, source *sql.Tx, table string) (int64, error) {
	var rows int64
	if err := source.QueryRowContext(ctx, "SELECT count(*) FROM "+quoteSQLite(table)).Scan(&rows); err != nil {
		return 0, fmt.Errorf("count SQLite table %s: %w", table, err)
	}
	return rows, nil
}

func quoteSQLite(name string) string {
	return `"` + strings.ReplaceAll(name, `"`, `""`) + `"`
}

func copyTable(ctx context.Context, tx pgx.Tx, source *sql.Tx, table tablePlan, options Options) (int64, error) {
	if table.SourceRows == 0 || len(table.Columns) == 0 {
		return 0, nil
	}
	selects := make([]string, len(table.Columns))
	names := make([]string, len(table.Columns))
	for i, column := range table.Columns {
		// Unary plus keeps the stored value but drops the declared type, so the
		// driver returns raw storage values instead of guessing at times.
		selects[i] = "+" + quoteSQLite(column.Name)
		names[i] = column.Name
	}
	rows, err := source.QueryContext(ctx, "SELECT "+strings.Join(selects, ", ")+" FROM "+quoteSQLite(table.Name)+" ORDER BY rowid")
	if err != nil {
		// WITHOUT ROWID tables have no rowid; their order does not matter.
		rows, err = source.QueryContext(ctx, "SELECT "+strings.Join(selects, ", ")+" FROM "+quoteSQLite(table.Name))
	}
	if err != nil {
		return 0, fmt.Errorf("read SQLite table %s: %w", table.Name, err)
	}
	defer func() { _ = rows.Close() }()
	reader := &rowReader{rows: rows, table: table, raw: make([]any, len(table.Columns)), repairs: make([]textRepairs, len(table.Columns))}
	copied, err := tx.CopyFrom(ctx, pgx.Identifier{table.Name}, names, reader)
	if err != nil {
		return copied, fmt.Errorf("copy table %s: %w", table.Name, err)
	}
	for i, repair := range reader.repairs {
		if repair.NUL > 0 || repair.InvalidUTF8 > 0 {
			options.logf("Table %s column %s: removed NUL bytes from %d values and replaced invalid UTF-8 in %d values",
				table.Name, table.Columns[i].Name, repair.NUL, repair.InvalidUTF8)
		}
	}
	return copied, nil
}

// rowReader streams converted SQLite rows into pgx COPY.
type rowReader struct {
	rows    *sql.Rows
	table   tablePlan
	raw     []any
	values  []any
	repairs []textRepairs
	row     int64
	err     error
}

func (r *rowReader) Next() bool {
	if r.err != nil || !r.rows.Next() {
		return false
	}
	r.row++
	pointers := make([]any, len(r.raw))
	for i := range r.raw {
		pointers[i] = &r.raw[i]
	}
	if err := r.rows.Scan(pointers...); err != nil {
		r.err = fmt.Errorf("read row %d of %s: %w", r.row, r.table.Name, err)
		return false
	}
	values := make([]any, len(r.raw))
	for i, column := range r.table.Columns {
		value, err := convert(r.raw[i], column, &r.repairs[i])
		if err != nil {
			r.err = fmt.Errorf("table %s row %d column %s: %w", r.table.Name, r.row, column.Name, err)
			return false
		}
		values[i] = value
	}
	r.values = values
	return true
}

func (r *rowReader) Values() ([]any, error) { return r.values, nil }

func (r *rowReader) Err() error {
	if r.err != nil {
		return r.err
	}
	return r.rows.Err()
}

// resetSequences moves every column-owned sequence past the copied rows.
func resetSequences(ctx context.Context, tx pgx.Tx) error {
	rows, err := tx.Query(ctx, `
		SELECT seq.relname, tbl.relname, att.attname
		FROM pg_depend d
		JOIN pg_class seq ON seq.oid = d.objid AND seq.relkind = 'S'
		JOIN pg_class tbl ON tbl.oid = d.refobjid
		JOIN pg_attribute att ON att.attrelid = tbl.oid AND att.attnum = d.refobjsubid
		JOIN pg_namespace n ON n.oid = seq.relnamespace
		WHERE d.deptype IN ('a', 'i') AND n.nspname = current_schema()`)
	if err != nil {
		return fmt.Errorf("list sequences: %w", err)
	}
	type sequence struct{ name, table, column string }
	var sequences []sequence
	for rows.Next() {
		var s sequence
		if err := rows.Scan(&s.name, &s.table, &s.column); err != nil {
			rows.Close()
			return fmt.Errorf("list sequences: %w", err)
		}
		sequences = append(sequences, s)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return fmt.Errorf("list sequences: %w", err)
	}
	for _, s := range sequences {
		query := fmt.Sprintf("SELECT setval($1::regclass, COALESCE(max(%s), 0) + 1, false) FROM %s",
			pgx.Identifier{s.column}.Sanitize(), pgx.Identifier{s.table}.Sanitize())
		if _, err := tx.Exec(ctx, query, pgx.Identifier{s.name}.Sanitize()); err != nil {
			return fmt.Errorf("reset sequence %s: %w", s.name, err)
		}
	}
	return nil
}

// verifyCounts compares every table in PostgreSQL with the SQLite source
// before commit; tables the source lacks must still be empty.
func verifyCounts(ctx context.Context, tx pgx.Tx, plan copyPlan) error {
	expected := map[string]int64{}
	for _, table := range plan.tables {
		expected[table.Name] = table.SourceRows
	}
	for _, name := range plan.empty {
		expected[name] = 0
	}
	names := make([]string, 0, len(expected))
	for name := range expected {
		names = append(names, name)
	}
	slices.Sort(names)
	for _, name := range names {
		var actual int64
		if err := tx.QueryRow(ctx, "SELECT count(*) FROM "+pgx.Identifier{name}.Sanitize()).Scan(&actual); err != nil {
			return fmt.Errorf("count table %s: %w", name, err)
		}
		if actual != expected[name] {
			return fmt.Errorf("%w in table %s: SQLite has %d rows, PostgreSQL has %d", errCountMismatch, name, expected[name], actual)
		}
	}
	return nil
}
