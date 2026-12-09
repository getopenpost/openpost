package main

import (
	"context"
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestGrantInstanceAdminPromotesExistingAccount(t *testing.T) {
	ctx := context.Background()
	db := testdb.New(t)

	_, err := grantInstanceAdmin(ctx, db, "   ")
	require.ErrorContains(t, err, "requires --email")

	insertUser := func(t *testing.T, email string, isAdmin bool) {
		t.Helper()
		user := models.User{
			ID:       "user-" + email,
			Email:    email,
			Username: email,
			IsAdmin:  isAdmin,
		}
		_, err := db.NewInsert().Model(&user).Exec(ctx)
		require.NoError(t, err)
	}
	insertUser(t, "founder@example.test", false)
	insertUser(t, "teammate@example.test", false)

	result, err := grantInstanceAdmin(ctx, db, " Founder@example.test ")
	require.NoError(t, err)
	require.False(t, result.AlreadyAdmin)
	require.Equal(t, 1, result.AdminCount)

	var promoted models.User
	require.NoError(t, db.NewSelect().Model(&promoted).Where("email = ?", "founder@example.test").Scan(ctx))
	require.True(t, promoted.IsAdmin)

	repeat, err := grantInstanceAdmin(ctx, db, "founder@example.test")
	require.NoError(t, err)
	require.True(t, repeat.AlreadyAdmin)
	require.Equal(t, 1, repeat.AdminCount)

	_, err = grantInstanceAdmin(ctx, db, "missing@example.test")
	require.ErrorContains(t, err, "no account found")
}

func TestProcessCommandRejectsUnknownOrAmbiguousArguments(t *testing.T) {
	t.Parallel()

	for _, args := range [][]string{{"server"}, {"web", "worker"}, {"grant-admin"}, {"grant-admin", "--email"}, {"grant-admin", "--email", ""}, {"grant-admin", "operator@example.test"}} {
		_, err := parseProcessCommand(args)
		require.ErrorContains(t, err, "usage: openpost")
	}
}

func TestParseCreateAccountCommand(t *testing.T) {
	t.Parallel()

	command, err := parseProcessCommand([]string{"create-account", "--email", "a@example.test", "--password-file", "/tmp/pw", "--plan", "agency", "--workspace", "Acme", "--timezone", "UTC", "--name", "Ada"})
	require.NoError(t, err)
	require.Equal(t, processRoleMaintenance, command.role)
	require.Equal(t, createAccountCommand{email: "a@example.test", passwordFile: "/tmp/pw", plan: "agency", workspace: "Acme", timezone: "UTC", displayName: "Ada"}, *command.createAccount)

	for _, args := range [][]string{{"create-account"}, {"create-account", "--email", "a@example.test"}, {"create-account", "--password-file", "/tmp/pw"}, {"create-account", "--email", "a@example.test", "--password-file", "/tmp/pw", "--password", "x"}} {
		_, err := parseProcessCommand(args)
		require.ErrorContains(t, err, "usage: openpost")
	}
}
