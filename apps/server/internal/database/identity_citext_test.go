package database_test

import (
	"testing"

	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestIdentityCitextRefusesCaseDuplicatesInsteadOfMergingThem(t *testing.T) {
	t.Parallel()
	db := testdb.Open(t, testdb.NewEmptyURL(t))
	seedV7Database(t, db, 184)
	_, err := db.ExecContext(t.Context(), `INSERT INTO users (id, email, username, created_at) VALUES
		('user-1', 'ana@example.com', 'ana', now()),
		('user-2', 'Ana@Example.com', 'ana-b', now()),
		('user-3', 'bo@example.com', '', now()),
		('user-4', 'cy@example.com', '', now())`)
	require.NoError(t, err)

	err = database.Migrate(t.Context(), db)
	require.ErrorContains(t, err, "1 user email(s), 0 Social Set name(s)")
	var users int
	require.NoError(t, db.NewRaw("SELECT count(*) FROM users").Scan(t.Context(), &users))
	require.Equal(t, 4, users, "no account is merged or removed")

	_, err = db.ExecContext(t.Context(), `UPDATE users SET email = 'ana.lima@example.com' WHERE id = 'user-2'`)
	require.NoError(t, err)
	require.NoError(t, database.Migrate(t.Context(), db))
	_, err = db.ExecContext(t.Context(), `INSERT INTO users (id, email, created_at) VALUES ('user-5', 'BO@EXAMPLE.COM', now())`)
	require.ErrorContains(t, err, "users_email_key", "the email key ignores case after the migration")
	_, err = db.ExecContext(t.Context(), `INSERT INTO users (id, email, username, created_at) VALUES ('user-6', 'dee@example.com', 'ANA-B', now())`)
	require.ErrorContains(t, err, "users_username_key")
	_, err = db.ExecContext(t.Context(), `INSERT INTO users (id, email, username, created_at) VALUES ('user-7', 'eve@example.com', '', now())`)
	require.NoError(t, err, "empty usernames stay unconstrained")
}
