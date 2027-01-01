package database_test

import (
	"os"
	"testing"

	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func verifiedUsers(t *testing.T, db *bun.DB) []string {
	t.Helper()
	migration, err := os.ReadFile("schema/0137_unproven_account_emails.sql")
	require.NoError(t, err)
	_, err = db.ExecContext(t.Context(), string(migration))
	require.NoError(t, err)
	verified := []string{}
	require.NoError(t, db.NewRaw(`SELECT id FROM users WHERE email_verified_at IS NOT NULL ORDER BY id`).Scan(t.Context(), &verified))
	return verified
}

// Only accounts an organization's provider created outside its verified domains
// lose the claim, and only when it dates from the account's creation.
func TestMigrationWithdrawsAddressesNobodyProved(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	for _, statement := range []string{
		`INSERT INTO users (id, email, created_at, email_verified_at) VALUES
			('owner', 'owner@example.com', '2026-01-01', '2026-01-01 00:05'),
			('outside', 'outside@elsewhere.example', '2026-01-02', '2026-01-02'),
			('pending-domain', 'person@pending.example', '2026-01-02', '2026-01-02'),
			('two-addresses', 'x@company.example@elsewhere.example', '2026-01-02', '2026-01-02'),
			('inside', 'inside@company.example', '2026-01-02', '2026-01-02'),
			('moved-domain', 'person@moved.example', '2026-01-02', '2026-01-02'),
			('changed', 'changed@elsewhere.example', '2026-01-02', '2026-01-03'),
			('instance', 'instance@elsewhere.example', '2026-01-02', '2026-01-02')`,
		`INSERT INTO organizations (id, name, created_by) VALUES ('org', 'Org', 'owner')`,
		`INSERT INTO identity_providers (id, organization_id, source, issuer, name, client_id) VALUES
			('company', 'org', 'database', 'https://company.example', 'Company', 'c'),
			('second', 'org', 'database', 'https://second.example', 'Second', 's'),
			('instance', NULL, 'environment', 'https://instance.example', 'Instance', 'i')`,
		`INSERT INTO identity_provider_domains (id, provider_id, organization_id, domain, verification_hash, verified_at, created_by_user_id) VALUES
			('proven', 'company', 'org', 'company.example', 'h', now(), 'owner'),
			('moved', 'second', 'org', 'moved.example', 'h', now(), 'owner'),
			('pending', 'company', 'org', 'pending.example', 'h', NULL, 'owner')`,
		`INSERT INTO identity_audit_events (id, organization_id, provider_id, subject_user_id, action)
			SELECT 'created-' || id, CASE WHEN id = 'instance' THEN NULL ELSE 'org' END,
				CASE WHEN id = 'instance' THEN 'instance' ELSE 'company' END, id, 'identity.jit_provisioned'
			FROM users WHERE id <> 'owner'`,
	} {
		_, err := db.ExecContext(t.Context(), statement)
		require.NoError(t, err, statement)
	}
	require.Equal(t, []string{"changed", "inside", "instance", "moved-domain", "owner"}, verifiedUsers(t, db))
}

// The first address verified on an instance makes an administrator, so the
// migration never leaves an instance without a verified one.
func TestMigrationKeepsAVerifiedAccount(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	for _, statement := range []string{
		`INSERT INTO users (id, email, created_at, email_verified_at) VALUES
			('owner', 'owner@example.com', '2025-01-01', NULL),
			('outside', 'outside@elsewhere.example', '2026-01-02', '2026-01-02')`,
		`INSERT INTO organizations (id, name, created_by) VALUES ('org', 'Org', 'owner')`,
		`INSERT INTO identity_audit_events (id, organization_id, subject_user_id, action) VALUES ('created', 'org', 'outside', 'identity.jit_provisioned')`,
	} {
		_, err := db.ExecContext(t.Context(), statement)
		require.NoError(t, err, statement)
	}
	require.Equal(t, []string{"outside"}, verifiedUsers(t, db))
}
