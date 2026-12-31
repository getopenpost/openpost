package encryptionrotation

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"testing"

	servicecrypto "github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type encryptedFixture struct {
	table      string
	column     string
	primaryKey []string
	keyValues  []string
	plaintext  string
}

func rotationTestDB(t *testing.T) *bun.DB {
	t.Helper()
	// NoFK: fixtures seed bare rows with only the primary key and encrypted column across ~20 tables, with NOT NULL relaxed below, so no parent rows exist.
	db := testdb.NewNoFK(t)
	// Fixtures seed only the primary key and the encrypted column, so relax the
	// other NOT NULL constraints on the production tables under test.
	_, err := db.ExecContext(t.Context(), `DO $$
DECLARE col record;
BEGIN
	FOR col IN
		SELECT cls.relname AS table_name, att.attname AS column_name
		FROM pg_attribute att
		JOIN pg_class cls ON cls.oid = att.attrelid
		JOIN pg_namespace ns ON ns.oid = cls.relnamespace
		WHERE ns.nspname = current_schema()
		  AND att.attnum > 0
		  AND NOT att.attisdropped
		  AND att.attnotnull
		  AND cls.relname IN ('provider_inbox_receipts', 'zernio_webhook_receipts', 'x_messaging_grants', 'x_messaging_auth_requests', 'x_messaging_receipts',
			'publishing_connections', 'workflow_connections', 'users', 'identity_providers', 'oidc_auth_requests', 'oidc_native_handoffs', 'mastodon_instances',
			'provider_apps', 'instance_settings', 'ai_prompt_overrides', 'oauth_grants', 'social_accounts', 'oauth_account_selections',
			'rendition_media_deliveries', 'external_webhook_subscriptions', 'auth_challenges', 'jobs')
		  AND NOT EXISTS (
			SELECT 1 FROM pg_index idx
			WHERE idx.indrelid = cls.oid
			  AND idx.indisprimary
			  AND att.attnum = ANY(idx.indkey)
		  )
	LOOP
		EXECUTE format('ALTER TABLE %I ALTER COLUMN %I DROP NOT NULL', col.table_name, col.column_name);
	END LOOP;
END $$`)
	require.NoError(t, err)
	return db
}

func legacyCiphertext(t *testing.T, key, plaintext string) []byte {
	t.Helper()
	hash := sha256.Sum256([]byte(key))
	block, err := aes.NewCipher(hash[:])
	require.NoError(t, err)
	gcm, err := cipher.NewGCM(block)
	require.NoError(t, err)
	nonce := make([]byte, gcm.NonceSize())
	_, err = io.ReadFull(rand.Reader, nonce)
	require.NoError(t, err)
	return gcm.Seal(nonce, nonce, []byte(plaintext), nil)
}

func seedEncryptedColumns(t *testing.T, db *bun.DB, key string) []encryptedFixture {
	t.Helper()
	fixtures := []encryptedFixture{
		{table: "provider_inbox_receipts", column: "payload_encrypted", primaryKey: []string{"id"}, keyValues: []string{"meta-event"}, plaintext: "meta-private-payload"},
		{table: "zernio_webhook_receipts", column: "payload_encrypted", primaryKey: []string{"id"}, keyValues: []string{"zernio-event"}, plaintext: "zernio-webhook-payload"},
		{table: "x_messaging_grants", column: "access_token_encrypted", primaryKey: []string{"social_account_id"}, keyValues: []string{"x-account"}, plaintext: "x-oauth2-access"},
		{table: "x_messaging_grants", column: "refresh_token_encrypted", primaryKey: []string{"social_account_id"}, keyValues: []string{"x-account"}, plaintext: "x-oauth2-refresh"},
		{table: "x_messaging_auth_requests", column: "verifier_encrypted", primaryKey: []string{"state"}, keyValues: []string{"x-state"}, plaintext: "x-pkce-verifier"},
		{table: "x_messaging_receipts", column: "payload_encrypted", primaryKey: []string{"event_uuid"}, keyValues: []string{"x-event"}, plaintext: "x-dm-private-payload"},
		{table: "publishing_connections", column: "credential_encrypted", primaryKey: []string{"id"}, keyValues: []string{"zernio"}, plaintext: "zernio-key"},
		{table: "workflow_connections", column: "ciphertext", primaryKey: []string{"id"}, keyValues: []string{"workflow"}, plaintext: "github-test-token"},
		{table: "users", column: "totp_secret_encrypted", primaryKey: []string{"id"}, keyValues: []string{"user"}, plaintext: "totp-secret"},
		{table: "identity_providers", column: "client_secret_encrypted", primaryKey: []string{"id"}, keyValues: []string{"identity"}, plaintext: "identity-secret"},
		{table: "oidc_auth_requests", column: "pkce_verifier_encrypted", primaryKey: []string{"id"}, keyValues: []string{"request"}, plaintext: "pkce-verifier"},
		{table: "oidc_native_handoffs", column: "token_encrypted", primaryKey: []string{"id"}, keyValues: []string{"handoff"}, plaintext: "native-token"},
		{table: "mastodon_instances", column: "client_secret_encrypted", primaryKey: []string{"id"}, keyValues: []string{"mastodon"}, plaintext: "mastodon-secret"},
		{table: "provider_apps", column: "client_secret_encrypted", primaryKey: []string{"id"}, keyValues: []string{"provider"}, plaintext: "provider-secret"},
		{table: "provider_apps", column: "bot_token_encrypted", primaryKey: []string{"id"}, keyValues: []string{"provider"}, plaintext: "provider-bot-token"},
		{table: "provider_apps", column: "webhook_secret_encrypted", primaryKey: []string{"id"}, keyValues: []string{"provider"}, plaintext: "provider-webhook-secret"},
		{table: "instance_settings", column: "value_encrypted", primaryKey: []string{"key"}, keyValues: []string{"setting"}, plaintext: "instance-setting"},
		{table: "ai_prompt_overrides", column: "value_encrypted", primaryKey: []string{"key"}, keyValues: []string{"prompt"}, plaintext: "ai-prompt"},
		{table: "oauth_grants", column: "access_token_encrypted", primaryKey: []string{"id"}, keyValues: []string{"grant"}, plaintext: "grant-access"},
		{table: "oauth_grants", column: "refresh_token_encrypted", primaryKey: []string{"id"}, keyValues: []string{"grant"}, plaintext: "grant-refresh"},
		{table: "social_accounts", column: "access_token_encrypted", primaryKey: []string{"id"}, keyValues: []string{"account"}, plaintext: "account-access"},
		{table: "social_accounts", column: "refresh_token_encrypted", primaryKey: []string{"id"}, keyValues: []string{"account"}, plaintext: "account-refresh"},
		{table: "oauth_account_selections", column: "access_token_encrypted", primaryKey: []string{"id"}, keyValues: []string{"selection"}, plaintext: "selection-access"},
		{table: "oauth_account_selections", column: "refresh_token_encrypted", primaryKey: []string{"id"}, keyValues: []string{"selection"}, plaintext: "selection-refresh"},
		{table: "rendition_media_deliveries", column: "session_state_encrypted", primaryKey: []string{"rendition_id", "media_id"}, keyValues: []string{"rendition", "media"}, plaintext: "upload-session"},
		{table: "external_webhook_subscriptions", column: "secret_encrypted", primaryKey: []string{"id"}, keyValues: []string{"webhook"}, plaintext: "webhook-signing-secret"},
	}

	insertedRows := make(map[string]bool)
	for _, fixture := range fixtures {
		rowKey := fixture.table + "\x00" + fmt.Sprint(fixture.keyValues)
		ciphertext := legacyCiphertext(t, key, fixture.plaintext)
		if !insertedRows[rowKey] {
			columns := append(append([]string{}, fixture.primaryKey...), fixture.column)
			arguments := make([]any, 0, len(fixture.keyValues)+1)
			for _, value := range fixture.keyValues {
				arguments = append(arguments, value)
			}
			arguments = append(arguments, ciphertext)
			_, err := db.ExecContext(t.Context(), fmt.Sprintf(
				"INSERT INTO %s (%s) VALUES (%s)",
				quoteTestIdentifier(fixture.table),
				joinTestIdentifiers(columns),
				placeholders(len(columns)),
			), arguments...)
			require.NoError(t, err)
			insertedRows[rowKey] = true
			continue
		}
		_, err := db.ExecContext(t.Context(), fmt.Sprintf(
			"UPDATE %s SET %s = ? WHERE %s = ?",
			quoteTestIdentifier(fixture.table),
			quoteTestIdentifier(fixture.column),
			quoteTestIdentifier(fixture.primaryKey[0]),
		), ciphertext, fixture.keyValues[0])
		require.NoError(t, err)
	}
	return fixtures
}

func TestRotateReencryptsEveryPersistedCiphertextAndVerifiesCurrentKey(t *testing.T) {
	t.Parallel()
	const oldKey = "old-encryption-key-with-at-least-thirty-two-characters"
	db := rotationTestDB(t)
	fixtures := seedEncryptedColumns(t, db, oldKey)

	authCiphertext := legacyCiphertext(t, oldKey, "pending-totp-secret")
	authPayload, err := json.Marshal(map[string]any{
		"secret_encrypted":     base64.StdEncoding.EncodeToString(authCiphertext),
		"recovery_batch_id":    "batch",
		"future_unknown_field": map[string]any{"preserved": true},
	})
	require.NoError(t, err)
	_, err = db.ExecContext(t.Context(), `INSERT INTO auth_challenges (id, type, payload) VALUES (?, 'totp_setup', ?)`, "challenge", string(authPayload))
	require.NoError(t, err)

	jobCiphertext := legacyCiphertext(t, oldKey, "https://openpost.test/invite?token=secret")
	jobPayload, err := json.Marshal(map[string]any{
		"accept_url_encrypted": base64.StdEncoding.EncodeToString(jobCiphertext),
		"delivery_id":          "delivery",
		"future_unknown_field": []string{"preserved"},
	})
	require.NoError(t, err)
	_, err = db.ExecContext(t.Context(), `INSERT INTO jobs (id, type, payload) VALUES (?, 'notification_email', ?)`, "job", string(jobPayload))
	require.NoError(t, err)
	encryptor, err := servicecrypto.NewTokenEncryptorWithKeyring(
		"2026-08",
		"new-encryption-key-with-at-least-thirty-two-characters",
		map[string]string{"2026-07": oldKey},
	)
	require.NoError(t, err)

	result, err := Rotate(t.Context(), db, encryptor)

	require.NoError(t, err)
	require.Equal(t, len(fixtures)+2, result.RotatedCiphertexts)
	require.Equal(t, len(fixtures)+2, result.VerifiedCiphertexts)
	for _, fixture := range fixtures {
		var ciphertext []byte
		arguments := make([]any, 0, len(fixture.keyValues))
		where := make([]string, 0, len(fixture.primaryKey))
		for index, primaryKey := range fixture.primaryKey {
			where = append(where, quoteTestIdentifier(primaryKey)+" = ?")
			arguments = append(arguments, fixture.keyValues[index])
		}
		err := db.QueryRowContext(t.Context(), fmt.Sprintf(
			"SELECT %s FROM %s WHERE %s",
			quoteTestIdentifier(fixture.column),
			quoteTestIdentifier(fixture.table),
			joinWithAND(where),
		), arguments...).Scan(&ciphertext)
		require.NoError(t, err)
		require.NoError(t, encryptor.VerifyCurrentCiphertext(ciphertext), "%s.%s", fixture.table, fixture.column)
		plaintext, err := encryptor.Decrypt(ciphertext)
		require.NoError(t, err)
		require.Equal(t, fixture.plaintext, plaintext)
	}

	requireEncryptedJSONField(t, db, encryptor, "auth_challenges", "challenge", "secret_encrypted", "pending-totp-secret")
	requireEncryptedJSONField(t, db, encryptor, "jobs", "job", "accept_url_encrypted", "https://openpost.test/invite?token=secret")
	secondResult, err := Rotate(t.Context(), db, encryptor)
	require.NoError(t, err)
	require.Zero(t, secondResult.RotatedCiphertexts)
	require.Equal(t, len(fixtures)+2, secondResult.VerifiedCiphertexts)
}

func TestRotateRollsBackWhenAnyCiphertextCannotBeVerified(t *testing.T) {
	t.Parallel()
	const oldKey = "old-encryption-key-with-at-least-thirty-two-characters"
	db := rotationTestDB(t)
	legacyUser := legacyCiphertext(t, oldKey, "legacy-user-secret")
	_, err := db.ExecContext(t.Context(), `INSERT INTO users (id, totp_secret_encrypted) VALUES ('a-user', ?)`, legacyUser)
	require.NoError(t, err)

	unknown, err := servicecrypto.NewTokenEncryptorWithKeyring(
		"unknown",
		"unknown-encryption-key-with-at-least-thirty-two-characters",
		nil,
	)
	require.NoError(t, err)
	unknownCiphertext, err := unknown.Encrypt("unavailable-secret")
	require.NoError(t, err)
	_, err = db.ExecContext(t.Context(), `INSERT INTO users (id, totp_secret_encrypted) VALUES ('b-user', ?)`, unknownCiphertext)
	require.NoError(t, err)

	encryptor, err := servicecrypto.NewTokenEncryptorWithKeyring(
		"current",
		"current-encryption-key-with-at-least-thirty-two-characters",
		map[string]string{"old": oldKey},
	)
	require.NoError(t, err)

	_, err = Rotate(context.Background(), db, encryptor)

	require.ErrorContains(t, err, "users.totp_secret_encrypted")
	var stored []byte
	require.NoError(t, db.QueryRowContext(t.Context(), `SELECT totp_secret_encrypted FROM users WHERE id = 'a-user'`).Scan(&stored))
	require.Equal(t, legacyUser, stored, "a later verification failure must roll back its bounded rewrite batch")
}

func TestVerifyFailsClosedBeforePreviousKeysAreRemoved(t *testing.T) {
	t.Parallel()
	db := rotationTestDB(t)
	previousWriter, err := servicecrypto.NewTokenEncryptorWithKeyring(
		"previous",
		"previous-encryption-key-with-at-least-thirty-two-characters",
		nil,
	)
	require.NoError(t, err)
	previousCiphertext, err := previousWriter.Encrypt("still-on-previous-key")
	require.NoError(t, err)
	_, err = db.ExecContext(t.Context(), `INSERT INTO users (id, totp_secret_encrypted) VALUES ('user', ?)`, previousCiphertext)
	require.NoError(t, err)

	currentReader, err := servicecrypto.NewTokenEncryptorWithKeyring(
		"current",
		"current-encryption-key-with-at-least-thirty-two-characters",
		map[string]string{"previous": "previous-encryption-key-with-at-least-thirty-two-characters"},
	)
	require.NoError(t, err)

	verified, err := Verify(t.Context(), db, currentReader)

	require.Zero(t, verified)
	require.ErrorContains(t, err, "users.totp_secret_encrypted")
	require.ErrorContains(t, err, "instead of the current primary")
}

func TestProbeDecryptsOneValuePerFamilyWithoutWriting(t *testing.T) {
	t.Parallel()
	const key = "old-encryption-key-with-at-least-thirty-two-characters"
	db := rotationTestDB(t)
	fixtures := seedEncryptedColumns(t, db, key)

	probed, err := Probe(t.Context(), db, servicecrypto.NewTokenEncryptor(key))
	require.NoError(t, err)
	require.Equal(t, len(fixtures), probed)

	_, err = Probe(t.Context(), db, servicecrypto.NewTokenEncryptor("another-encryption-key-with-thirty-two-characters"))
	require.ErrorContains(t, err, "decrypt ciphertext")
}

func TestRotateInsideATransactionRollsBackEveryBatch(t *testing.T) {
	t.Parallel()
	const oldKey = "old-encryption-key-with-at-least-thirty-two-characters"
	db := rotationTestDB(t)
	for index := 0; index < rotationBatchSize+1; index++ {
		_, err := db.ExecContext(t.Context(), `INSERT INTO users (id, totp_secret_encrypted) VALUES (?, ?)`,
			fmt.Sprintf("user-%03d", index), legacyCiphertext(t, oldKey, "secret"))
		require.NoError(t, err)
	}
	_, err := db.ExecContext(t.Context(), `INSERT INTO users (id, totp_secret_encrypted) VALUES ('user-999', '\x01'::bytea)`)
	require.NoError(t, err)
	encryptor, err := servicecrypto.NewWeakKeyRecoveryEncryptor("new-encryption-key-with-at-least-thirty-two-characters", oldKey)
	require.NoError(t, err)

	err = db.RunInTx(t.Context(), nil, func(ctx context.Context, tx bun.Tx) error {
		_, err := Rotate(ctx, &tx, encryptor)
		return err
	})

	require.ErrorContains(t, err, "users.totp_secret_encrypted")
	var first []byte
	require.NoError(t, db.QueryRowContext(t.Context(), `SELECT totp_secret_encrypted FROM users WHERE id = 'user-000'`).Scan(&first))
	require.Error(t, encryptor.VerifyCurrentCiphertext(first), "the first committed batch rolls back with the outer transaction")
}

func TestZernioWebhookReceiptsErasedPayloadsAllowProbeRotateAndVerify(t *testing.T) {
	t.Parallel()
	const oldKey = "old-encryption-key-with-at-least-thirty-two-characters"
	const newKey = "new-encryption-key-with-at-least-thirty-two-characters"

	t.Run("mixed_erased_and_encrypted", func(t *testing.T) {
		t.Parallel()
		db := rotationTestDB(t)
		_, err := db.ExecContext(t.Context(), `INSERT INTO zernio_webhook_receipts (id, payload_encrypted) VALUES ('a-erased', '\x'::bytea)`)
		require.NoError(t, err)
		_, err = db.ExecContext(t.Context(), `INSERT INTO zernio_webhook_receipts (id, payload_encrypted) VALUES ('m-encrypted', ?)`, legacyCiphertext(t, oldKey, "zernio-live-payload"))
		require.NoError(t, err)
		_, err = db.ExecContext(t.Context(), `INSERT INTO zernio_webhook_receipts (id, payload_encrypted) VALUES ('z-erased', '\x'::bytea)`)
		require.NoError(t, err)

		probed, err := Probe(t.Context(), db, servicecrypto.NewTokenEncryptor(oldKey))
		require.NoError(t, err)
		require.Equal(t, 1, probed)

		encryptor, err := servicecrypto.NewTokenEncryptorWithKeyring(
			"2026-08",
			newKey,
			map[string]string{"2026-07": oldKey},
		)
		require.NoError(t, err)

		result, err := Rotate(t.Context(), db, encryptor)
		require.NoError(t, err)
		require.Equal(t, 1, result.ScannedCiphertexts)
		require.Equal(t, 1, result.RotatedCiphertexts)
		require.Equal(t, 1, result.VerifiedCiphertexts)

		verified, err := Verify(t.Context(), db, encryptor)
		require.NoError(t, err)
		require.Equal(t, 1, verified)

		var rotated []byte
		require.NoError(t, db.QueryRowContext(t.Context(), `SELECT payload_encrypted FROM zernio_webhook_receipts WHERE id = 'm-encrypted'`).Scan(&rotated))
		require.NoError(t, encryptor.VerifyCurrentCiphertext(rotated))
		plaintext, err := encryptor.Decrypt(rotated)
		require.NoError(t, err)
		require.Equal(t, "zernio-live-payload", plaintext)

		for _, erasedID := range []string{"a-erased", "z-erased"} {
			var erased []byte
			require.NoError(t, db.QueryRowContext(t.Context(), `SELECT payload_encrypted FROM zernio_webhook_receipts WHERE id = ?`, erasedID).Scan(&erased))
			require.Empty(t, erased)
		}
	})

	t.Run("all_erased", func(t *testing.T) {
		t.Parallel()
		db := rotationTestDB(t)
		_, err := db.ExecContext(t.Context(), `INSERT INTO zernio_webhook_receipts (id, payload_encrypted) VALUES ('erased-1', '\x'::bytea), ('erased-2', '\x'::bytea)`)
		require.NoError(t, err)

		probed, err := Probe(t.Context(), db, servicecrypto.NewTokenEncryptor(oldKey))
		require.NoError(t, err)
		require.Zero(t, probed)

		encryptor, err := servicecrypto.NewTokenEncryptorWithKeyring(
			"2026-08",
			newKey,
			map[string]string{"2026-07": oldKey},
		)
		require.NoError(t, err)

		result, err := Rotate(t.Context(), db, encryptor)
		require.NoError(t, err)
		require.Zero(t, result.ScannedCiphertexts)
		require.Zero(t, result.RotatedCiphertexts)
		require.Zero(t, result.VerifiedCiphertexts)

		verified, err := Verify(t.Context(), db, encryptor)
		require.NoError(t, err)
		require.Zero(t, verified)
	})
}

func requireEncryptedJSONField(
	t *testing.T,
	db *bun.DB,
	encryptor *servicecrypto.TokenEncryptor,
	table,
	id,
	field,
	wantPlaintext string,
) {
	t.Helper()
	var payload string
	require.NoError(t, db.QueryRowContext(t.Context(), "SELECT payload FROM "+quoteTestIdentifier(table)+" WHERE id = ?", id).Scan(&payload))
	var values map[string]json.RawMessage
	require.NoError(t, json.Unmarshal([]byte(payload), &values))
	var ciphertext []byte
	require.NoError(t, json.Unmarshal(values[field], &ciphertext))
	require.NoError(t, encryptor.VerifyCurrentCiphertext(ciphertext))
	plaintext, err := encryptor.Decrypt(ciphertext)
	require.NoError(t, err)
	require.Equal(t, wantPlaintext, plaintext)
	require.Contains(t, values, "future_unknown_field")
}

func quoteTestIdentifier(identifier string) string {
	return `"` + identifier + `"`
}

func joinTestIdentifiers(identifiers []string) string {
	quoted := make([]string, len(identifiers))
	for index, identifier := range identifiers {
		quoted[index] = quoteTestIdentifier(identifier)
	}
	return joinWithComma(quoted)
}

func placeholders(count int) string {
	values := make([]string, count)
	for index := range values {
		values[index] = "?"
	}
	return joinWithComma(values)
}

func joinWithComma(values []string) string {
	result := ""
	for index, value := range values {
		if index > 0 {
			result += ", "
		}
		result += value
	}
	return result
}

func joinWithAND(values []string) string {
	result := ""
	for index, value := range values {
		if index > 0 {
			result += " AND "
		}
		result += value
	}
	return result
}
