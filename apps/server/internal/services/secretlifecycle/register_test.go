package secretlifecycle

import (
	"context"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// secretName matches whole words of a column name. It is broad on purpose: a
// harmless match costs one line in reviewedNonSecrets.
var secretName = regexp.MustCompile(`(^|_)(api_key|bearer|binding|challenge|cipher|ciphertext|confirmation_key|cookie|credential|credentials|encrypted|encryption_key|hash|jwt|nonce|otp|passphrase|passwd|password|pin|private|private_key|secret|secrets|signature|signing_key|token|tokens|totp|verifier)(_|$)`)

type schemaColumn struct {
	TableName  string
	ColumnName string
	DataType   string
}

func schemaColumns(t *testing.T, db *bun.DB) []schemaColumn {
	t.Helper()
	var columns []schemaColumn
	require.NoError(t, db.NewRaw(`SELECT table_name::text, column_name::text, data_type::text
FROM information_schema.columns WHERE table_schema = current_schema() ORDER BY table_name, ordinal_position`).Scan(t.Context(), &columns))
	require.Greater(t, len(columns), 1000, "the catalog read must see the migrated schema")
	return columns
}

// undeclaredSecrets lists the columns that look secret and that neither the
// register nor the reviewed list mentions.
func undeclaredSecrets(columns []schemaColumn, register []Table, reviewed map[string]string) []string {
	declared := make(map[string]bool)
	for _, table := range register {
		for _, secret := range table.Secrets {
			declared[table.Name+"."+secret.Column] = true
		}
	}
	var missing []string
	for _, column := range columns {
		name := column.TableName + "." + column.ColumnName
		if (column.DataType == "bytea" || secretName.MatchString(column.ColumnName)) && !declared[name] && reviewed[name] == "" {
			missing = append(missing, name)
		}
	}
	return missing
}

func TestEverySecretColumnDeclaresWhoEndsIt(t *testing.T) {
	t.Parallel()
	columns := schemaColumns(t, testdb.New(t))
	require.Empty(t, undeclaredSecrets(columns, tables, reviewedNonSecrets),
		"add each column to the register with what ends it, or to reviewedNonSecrets with the reason it is harmless")

	types := make(map[string]string, len(columns))
	for _, column := range columns {
		types[column.TableName+"."+column.ColumnName] = column.DataType
	}
	for name, reason := range reviewedNonSecrets {
		require.Contains(t, types, name, "the reviewed list names a column that does not exist")
		require.NotEmpty(t, reason, name)
	}
	seen := make(map[string]bool)
	for _, table := range tables {
		require.False(t, seen[table.Name], "%s is registered twice", table.Name)
		seen[table.Name] = true
		require.NotEmpty(t, table.Ends, "%s must say what ends its secrets", table.Name)
		require.True(t, len(table.Secrets) > 0 || table.Purge != nil, "%s registers nothing", table.Name)
		for _, secret := range table.Secrets {
			name := table.Name + "." + secret.Column
			require.Contains(t, types, name, "the register names a column that does not exist")
			require.NotEmpty(t, secret.Purpose, name)
			require.Empty(t, reviewedNonSecrets[name], "%s is both a secret and not", name)
			require.Equal(t, secret.Kind == Encrypted, types[name] == "bytea", "%s: encrypted values are bytea", name)
			if secret.Kind == EncryptedJSON {
				require.NotEmpty(t, secret.RowType, name)
				require.NotEmpty(t, secret.Field, name)
				require.Contains(t, types, table.Name+".type", "JSON secrets are found by row type")
			}
		}
	}
}

func TestANewOrForgottenSecretColumnIsReported(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	_, err := db.ExecContext(t.Context(), `ALTER TABLE workspaces ADD COLUMN calendar_api_token text, ADD COLUMN sealed bytea`)
	require.NoError(t, err)
	columns := schemaColumns(t, db)
	require.Equal(t, []string{"workspaces.calendar_api_token", "workspaces.sealed"}, undeclaredSecrets(columns, tables, reviewedNonSecrets))

	withoutSelections := slices.DeleteFunc(slices.Clone(tables), func(table Table) bool { return table.Name == "oauth_account_selections" })
	require.Contains(t, undeclaredSecrets(columns, withoutSelections, reviewedNonSecrets), "oauth_account_selections.access_token_encrypted")
}

func TestRegisteredKeysAndCascadesExist(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	for _, table := range tables {
		var primaryKey []string
		require.NoError(t, db.NewRaw(`SELECT att.attname::text FROM pg_index idx
JOIN pg_attribute att ON att.attrelid = idx.indrelid AND att.attnum = ANY(idx.indkey)
WHERE idx.indrelid = ?::regclass AND idx.indisprimary`, table.Name).Scan(t.Context(), &primaryKey))
		require.ElementsMatch(t, table.PrimaryKey, primaryKey, table.Name)

		var cascades []string
		require.NoError(t, db.NewRaw(`SELECT DISTINCT confrelid::regclass::text FROM pg_constraint
WHERE conrelid = ?::regclass AND contype = 'f' AND confdeltype = 'c'`, table.Name).Scan(t.Context(), &cascades))
		for _, parent := range table.Parents {
			require.Contains(t, cascades, parent, "%s must go when its %s row is deleted", table.Name, parent)
		}
	}
}

// seedRow inserts a row that fills only what the schema demands, with the
// given values on top.
func seedRow(t *testing.T, db *bun.DB, table string, values map[string]any) {
	t.Helper()
	var required []struct {
		Name string
		Type string
	}
	require.NoError(t, db.NewRaw(`SELECT att.attname::text AS name, format_type(att.atttypid, att.atttypmod) AS type FROM pg_attribute att
WHERE att.attrelid = ?::regclass AND att.attnum > 0 AND NOT att.attisdropped AND att.attnotnull AND NOT att.atthasdef
ORDER BY att.attnum`, table).Scan(t.Context(), &required))
	columns, placeholders, arguments := []string{}, []string{}, []any{}
	add := func(column string, value any) {
		columns = append(columns, quoteIdentifier(column))
		placeholders = append(placeholders, "?")
		arguments = append(arguments, value)
	}
	for _, column := range required {
		if _, given := values[column.Name]; given {
			continue
		}
		switch {
		case strings.HasSuffix(column.Name, "_hash") && column.Type == "text":
			add(column.Name, fmt.Sprintf("%064s", values["key"]))
		case column.Name == "provider":
			add(column.Name, "discord")
		case column.Type == "date", strings.HasPrefix(column.Type, "timestamp"):
			add(column.Name, time.Now().UTC())
		case column.Type == "bytea":
			add(column.Name, []byte("sealed"))
		case column.Type == "jsonb":
			add(column.Name, "{}")
		case column.Type == "integer", column.Type == "bigint":
			add(column.Name, 1)
		case column.Type == "boolean":
			add(column.Name, false)
		default:
			add(column.Name, fmt.Sprintf("%v-%s", values["key"], column.Name))
		}
	}
	for column, value := range values {
		if column != "key" {
			add(column, value)
		}
	}
	_, err := db.ExecContext(t.Context(), fmt.Sprintf("INSERT INTO %s (%s) VALUES (%s)",
		quoteIdentifier(table), strings.Join(columns, ", "), strings.Join(placeholders, ", ")), arguments...)
	require.NoError(t, err, table)
}

func TestPurgeDeletesFinishedRowsAndKeepsLiveOnes(t *testing.T) {
	t.Parallel()
	// NoFK: the rows need no parents to show which of them a rule deletes.
	db := testdb.NewNoFK(t)
	now := time.Now().UTC().Truncate(time.Second)
	// Each row's ages are written out here instead of computed from the rules,
	// so loosening a rule has to be a decision. Ages count from the column the
	// rule reads: an expiry, or a start for the two that have no expiry.
	day := 25 * time.Hour
	oldest := map[string]time.Duration{
		"oauth_account_selections": 11 * time.Minute, "oauth_account_selection_reservations": 11 * time.Minute,
		"x_oauth_request_tokens": 11 * time.Minute, "auth_challenges": 61 * time.Minute,
		"oidc_auth_requests": time.Minute, "oidc_native_handoffs": time.Minute, "reauth_grants": time.Minute, "x_messaging_auth_requests": time.Minute,
		"oidc_logout_events": day, "mcp_oauth_codes": day, "external_oauth_codes": day, "cli_auth_sessions": day,
		"password_reset_tokens": day, "email_verification_challenges": day, "email_change_challenges": day,
		"bot_connection_nonces": day, "mcp_media_upload_tickets": day, "design_return_tokens": day, "unverified_reports": day,
	}
	var purged []string
	for _, table := range tables {
		if table.Purge == nil {
			continue
		}
		purged = append(purged, table.Name)
		age, known := oldest[table.Name]
		require.True(t, known, "state when a %s row must be gone", table.Name)
		keyColumn := table.PrimaryKey[len(table.PrimaryKey)-1]
		seedRow(t, db, table.Name, map[string]any{"key": "finished", keyColumn: "finished", table.Purge.Since: now.Add(-age)})
		seedRow(t, db, table.Name, map[string]any{"key": "live", keyColumn: "live", table.Purge.Since: now.Add(time.Second)})
	}
	require.Len(t, purged, len(oldest))
	// The previous release marks a completed selection instead of deleting it.
	seedRow(t, db, "oauth_account_selections", map[string]any{
		"key": "consumed", "id": "consumed", "expires_at": now.Add(time.Hour), "consumed_at": now,
	})
	// Someone who returns to an email an hour late can still ask for a new code.
	seedRow(t, db, "email_verification_challenges", map[string]any{"key": "late", "id": "late", "expires_at": now.Add(-time.Hour)})

	count, err := PurgeExpired(t.Context(), db, now)
	require.NoError(t, err)
	require.EqualValues(t, len(oldest)+1, count)
	for _, table := range tables {
		if table.Purge == nil {
			continue
		}
		var left []string
		require.NoError(t, db.NewRaw(fmt.Sprintf("SELECT %s::text FROM %s ORDER BY 1",
			quoteIdentifier(table.PrimaryKey[len(table.PrimaryKey)-1]), quoteIdentifier(table.Name))).Scan(t.Context(), &left))
		want := []string{"live"}
		if table.Name == "email_verification_challenges" {
			want = []string{"late", "live"}
		}
		require.Equal(t, want, left, table.Name)
	}
}

func TestPurgeContinuesPastAFailingTableAndInBatches(t *testing.T) {
	t.Parallel()
	db := testdb.NewNoFK(t)
	now := time.Now().UTC()
	_, err := db.ExecContext(t.Context(), `INSERT INTO oauth_account_selection_reservations (selection_id, reserved_at)
SELECT 'old-' || n, ? FROM generate_series(1, ?) AS n`, now.Add(-time.Hour), purgeBatchSize+1)
	require.NoError(t, err)
	seedRow(t, db, "x_messaging_auth_requests", map[string]any{"key": "old", "state": "old", "expires_at": now.Add(-time.Hour)})
	// The first table in the register fails.
	require.Equal(t, "oauth_account_selections", tables[0].Name)
	_, err = db.ExecContext(t.Context(), `ALTER TABLE oauth_account_selections RENAME COLUMN expires_at TO gone`)
	require.NoError(t, err)

	count, err := PurgeExpired(t.Context(), db, now)
	require.ErrorContains(t, err, "purge oauth_account_selections")
	require.EqualValues(t, purgeBatchSize+2, count)
}

func TestPurgeStopsWhenTheWorkerStops(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	_, err := PurgeExpired(ctx, testdb.New(t), time.Now())
	require.ErrorIs(t, err, context.Canceled)
}
