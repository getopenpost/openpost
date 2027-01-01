package database_test

import (
	"os"
	"testing"

	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

// Earlier releases left these secrets behind. Whatever still has a use survives,
// and every row that people or duplicate checks still need stays.
func TestMigrationClearsSecretsWhoseAccessEnded(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := testdb.New(t)
	for _, statement := range []string{
		`INSERT INTO users (id, email, password_hash, created_at) VALUES ('user', 'user@example.com', '', now())`,
		`INSERT INTO workspaces (id, name) VALUES ('ws-1', 'One'), ('ws-2', 'Two')`,
		`INSERT INTO social_accounts (id, workspace_id, platform, account_id, slug, access_token_encrypted, is_active) VALUES
			('connected', 'ws-1', 'x', '1', 'one', 'token', true), ('removed', 'ws-1', 'x', '2', 'two', 'token', false)`,

		`INSERT INTO oauth_account_selections (id, user_id, workspace_id, platform, access_token_encrypted, expires_at, consumed_at) VALUES
			('live', 'user', 'ws-1', 'facebook', 'token', now() + interval '1 hour', NULL),
			('consumed', 'user', 'ws-1', 'facebook', 'token', now() + interval '1 hour', now()),
			('expired', 'user', 'ws-1', 'facebook', 'token', now() - interval '1 minute', NULL)`,
		`INSERT INTO oauth_account_selection_reservations (selection_id, reserved_at) VALUES ('live', now()), ('consumed', now()), ('expired', now()), ('orphan', now())`,
		`INSERT INTO x_oauth_request_tokens (request_token, request_secret, workspace_id, user_id, created_at) VALUES
			('live', 'secret', 'ws-1', 'user', now() - interval '5 minutes'), ('old', 'secret', 'ws-1', 'user', now() - interval '11 minutes')`,

		`INSERT INTO publishing_connections (id, workspace_id, backend, backend_user_id, backend_workspace_id, credential_encrypted, revoked_at) VALUES
			('live', 'ws-1', 'zernio', 'u', 'w', 'key', NULL), ('rejected', 'ws-2', 'zernio', 'u', 'w', 'key', now())`,

		`INSERT INTO external_applications (id, client_id, name, client_type, allowed_scopes, revoked_at) VALUES
			('app', 'app', 'App', 'public', '', NULL), ('ended-app', 'ended-app', 'Ended', 'public', '', '2026-01-04')`,
		`INSERT INTO external_app_installations (id, application_id, sponsor_user_id, scopes, token_family_id, revoked_at) VALUES
			('live', 'app', 'user', '', 'f1', NULL), ('ended', 'app', 'user', '', 'f2', '2026-01-03'), ('of-ended-app', 'ended-app', 'user', '', 'f3', NULL)`,
		`INSERT INTO external_app_workspace_grants (installation_id, workspace_id, revoked_at) VALUES
			('live', 'ws-1', NULL), ('live', 'ws-2', '2026-01-02'), ('ended', 'ws-1', NULL), ('of-ended-app', 'ws-1', NULL)`,
		`INSERT INTO external_webhook_subscriptions (id, installation_id, workspace_id, url, secret_hash, secret_encrypted, event_types, revoked_at) VALUES
			('live', 'live', 'ws-1', 'https://hooks.example', 'hash', 'secret', '*', NULL),
			('revoked', 'live', 'ws-1', 'https://hooks.example', 'hash', 'secret', '*', '2026-01-01'),
			('grant-ended', 'live', 'ws-2', 'https://hooks.example', 'hash', 'secret', '*', NULL),
			('installation-ended', 'ended', 'ws-1', 'https://hooks.example', 'hash', 'secret', '*', NULL),
			('app-ended', 'of-ended-app', 'ws-1', 'https://hooks.example', 'hash', 'secret', '*', NULL)`,

		`INSERT INTO x_messaging_grants (social_account_id, workspace_id, remote_user_id, client_id, access_token_encrypted, scopes, expires_at) VALUES
			('connected', 'ws-1', '1', 'client', 'token', 'dm.read', now()), ('removed', 'ws-1', '2', 'client', 'token', 'dm.read', now())`,
		`INSERT INTO x_messaging_auth_requests (state, user_id, workspace_id, social_account_id, client_id, verifier_encrypted, expires_at) VALUES
			('connected', 'user', 'ws-1', 'connected', 'client', 'verifier', now() + interval '5 minutes'),
			('removed', 'user', 'ws-1', 'removed', 'client', 'verifier', now() + interval '5 minutes')`,
		`INSERT INTO x_messaging_subscriptions (id, social_account_id, workspace_id, remote_user_id, event_type, event_limit, state, expires_at) VALUES
			('connected', 'connected', 'ws-1', '1', 'dm.received', 10, 'active', now()), ('removed', 'removed', 'ws-1', '2', 'dm.received', 10, 'active', now())`,
		`INSERT INTO x_messaging_receipts (event_uuid, subscription_id, social_account_id, payload_encrypted, processed) VALUES
			('waiting', 'connected', 'connected', 'message', false), ('applied', 'connected', 'connected', 'message', true),
			('emptied', 'connected', 'connected', '', true), ('removed', 'removed', 'removed', 'message', false)`,
	} {
		_, err := db.ExecContext(ctx, statement)
		require.NoError(t, err, statement)
	}

	migration, err := os.ReadFile("schema/0129_clear_ended_secrets.sql")
	require.NoError(t, err)
	tx, err := db.BeginTx(ctx, nil)
	require.NoError(t, err)
	_, err = tx.ExecContext(ctx, string(migration))
	require.NoError(t, err)
	require.NoError(t, tx.Commit())

	for query, want := range map[string][]string{
		`SELECT id FROM oauth_account_selections`:                       {"live"},
		`SELECT selection_id FROM oauth_account_selection_reservations`: {"live"},
		`SELECT relname || ' ' || relpersistence::text FROM pg_class WHERE relname IN ('oauth_account_selections', 'oauth_account_selection_reservations') ORDER BY 1`: {
			"oauth_account_selection_reservations u", "oauth_account_selections u"},
		`SELECT request_token FROM x_oauth_request_tokens`: {"live"},
		`SELECT id || ' ' || COALESCE(convert_from(credential_encrypted, 'UTF8'), 'none') FROM publishing_connections ORDER BY id`: {
			"live key", "rejected none"},
		`SELECT id || '|' || convert_from(secret_encrypted, 'UTF8') || '|' || secret_hash || '|' || COALESCE(to_char(revoked_at, 'YYYY-MM-DD'), '') FROM external_webhook_subscriptions ORDER BY id`: {
			"app-ended|||2026-01-04", "grant-ended|||2026-01-02", "installation-ended|||2026-01-03", "live|secret|hash|", "revoked|||2026-01-01"},
		`SELECT social_account_id FROM x_messaging_grants`: {"connected"},
		`SELECT state FROM x_messaging_auth_requests`:      {"connected"},
		`SELECT event_uuid || ' ' || processed || ' ' || convert_from(payload_encrypted, 'UTF8') FROM x_messaging_receipts ORDER BY event_uuid`: {
			"applied true ", "emptied true ", "removed true ", "waiting false message"},
	} {
		var got []string
		require.NoError(t, db.NewRaw(query).Scan(ctx, &got), query)
		require.Equal(t, want, got, query)
	}
}
