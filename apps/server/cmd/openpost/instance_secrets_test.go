package main

import (
	"compress/gzip"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/openpost/backend/internal/config"
	"github.com/openpost/backend/internal/diagnostics"
	"github.com/openpost/backend/internal/services/auth"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/sqliteimport"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func selfHostedConfigWithoutSecrets(t *testing.T) *config.Config {
	t.Helper()
	for _, key := range []string{"OPENPOST_EDITION", "OPENPOST_JWT_SECRET", "JWT_SECRET", "OPENPOST_ENCRYPTION_KEY", "ENCRYPTION_KEY", "OPENPOST_MEDIA_SIGNING_KEY", "OPENPOST_ENCRYPTION_KEY_ID"} {
		t.Setenv(key, "")
		t.Setenv(key+"_FILE", "")
	}
	t.Setenv("OPENPOST_DATABASE_PATH", filepath.Join(t.TempDir(), "openpost.db"))
	return config.Load()
}

func startSecrets(t *testing.T, db *bun.DB, dataDir string) (*config.Config, error) {
	t.Helper()
	cfg := selfHostedConfigWithoutSecrets(t)
	resolution, err := resolveInstanceSecrets(t.Context(), db, cfg, dataDir)
	if err != nil {
		return cfg, err
	}
	return cfg, settleInstanceSecrets(t.Context(), db, cfg, resolution, dataDir)
}

// startWith resolves and settles the secrets for the current environment,
// as start-up does after migrations.
func startWith(t *testing.T, db *bun.DB, dataDir string) (*config.Config, error) {
	t.Helper()
	cfg := config.Load()
	resolution, err := resolveInstanceSecrets(t.Context(), db, cfg, dataDir)
	if err != nil {
		return cfg, err
	}
	return cfg, settleInstanceSecrets(t.Context(), db, cfg, resolution, dataDir)
}

func storedSecrets(t *testing.T, dataDir string) map[string]string {
	t.Helper()
	raw, err := os.ReadFile(config.InstanceSecretsPath(dataDir))
	if errors.Is(err, os.ErrNotExist) {
		return map[string]string{}
	}
	require.NoError(t, err)
	stored := map[string]string{}
	require.NoError(t, json.Unmarshal(raw, &stored))
	return stored
}

func storedSMTPPassword(t *testing.T, db *bun.DB) []byte {
	t.Helper()
	var ciphertext []byte
	require.NoError(t, db.QueryRowContext(t.Context(), `SELECT value_encrypted FROM instance_settings WHERE key = 'OPENPOST_SMTP_PASSWORD'`).Scan(&ciphertext))
	return ciphertext
}

func seedEncryptedSetting(t *testing.T, db *bun.DB, key, encryptionKey, plaintext string) {
	t.Helper()
	ciphertext, err := crypto.NewTokenEncryptor(encryptionKey).Encrypt(plaintext)
	require.NoError(t, err)
	_, err = db.ExecContext(t.Context(), `INSERT INTO instance_settings (key, value_encrypted) VALUES (?, ?)`, key, ciphertext)
	require.NoError(t, err)
}

func recordedFingerprint(t *testing.T, db *bun.DB) string {
	t.Helper()
	fingerprint, found, err := storedKeyFingerprint(t.Context(), db)
	require.NoError(t, err)
	require.True(t, found)
	return fingerprint
}

func TestFirstStartGeneratesAndRecordsTheKeyThenReusesIt(t *testing.T) {
	db := testdb.New(t)
	dataDir := t.TempDir()

	first, err := startSecrets(t, db, dataDir)
	require.NoError(t, err)
	require.Equal(t, config.EncryptionKeyFingerprint(first.EncryptionKey), recordedFingerprint(t, db))

	second, err := startSecrets(t, db, dataDir)
	require.NoError(t, err)
	require.Equal(t, first.EncryptionKey, second.EncryptionKey)
	require.Equal(t, first.JWTSecret, second.JWTSecret)
}

func TestMissingKeyRefusesToStartOverEncryptedData(t *testing.T) {
	db := testdb.New(t)
	_, err := db.ExecContext(t.Context(), `INSERT INTO instance_settings (key, value_encrypted) VALUES ('OPENPOST_SMTP_PASSWORD', '\x01'::bytea)`)
	require.NoError(t, err)
	dataDir := t.TempDir()

	_, err = startSecrets(t, db, dataDir)
	require.ErrorContains(t, err, "does not decrypt with it")
	require.ErrorContains(t, err, "instance_settings.value_encrypted")
	require.NotContains(t, storedSecrets(t, dataDir), "encryption_key", "no key is generated over existing data")
	require.Equal(t, []byte{0x01}, storedSMTPPassword(t, db))
	_, found, err := storedKeyFingerprint(t.Context(), db)
	require.NoError(t, err)
	require.False(t, found)
}

func TestMissingKeyRefusesToStartWhenTheDatabaseRecordedAKey(t *testing.T) {
	db := testdb.New(t)
	_, err := db.ExecContext(t.Context(), `INSERT INTO instance_encryption_key (fingerprint) VALUES ('recorded')`)
	require.NoError(t, err)

	_, err = startSecrets(t, db, t.TempDir())
	require.ErrorContains(t, err, "protected by a different key")
}

func TestMissingKeyRefusesToStartBeforeImportingAV7Database(t *testing.T) {
	db := testdb.New(t)
	cfg := selfHostedConfigWithoutSecrets(t)
	require.NoError(t, os.WriteFile(cfg.V7SQLiteImportPath, []byte("v7"), 0o600))

	dataDir := t.TempDir()
	resolution, err := resolveInstanceSecrets(t.Context(), db, cfg, dataDir)
	require.NoError(t, err)
	require.True(t, resolution.RecoverEncryptionKey, "the imported data decides whether the key can be replaced")
	require.NotContains(t, storedSecrets(t, dataDir), "encryption_key")
}

func TestAnEmptyDatabaseAcceptsAGeneratedKey(t *testing.T) {
	db := testdb.Open(t, testdb.NewEmptyURL(t))
	cfg := selfHostedConfigWithoutSecrets(t)
	resolution, err := resolveInstanceSecrets(t.Context(), db, cfg, t.TempDir())
	require.NoError(t, err)
	require.Equal(t, config.SecretGenerated, resolution.EncryptionKey)
}

func TestKeyFingerprintMismatch(t *testing.T) {
	db := testdb.New(t)
	dataDir := t.TempDir()
	original, err := startSecrets(t, db, dataDir)
	require.NoError(t, err)

	t.Run("a generated key that does not belong to the database refuses to start", func(t *testing.T) {
		otherDir := t.TempDir()
		require.NoError(t, os.MkdirAll(filepath.Dir(config.InstanceSecretsPath(otherDir)), 0o700))
		require.NoError(t, os.WriteFile(config.InstanceSecretsPath(otherDir),
			[]byte(`{"jwt_secret":"3daf47b368ac4e64b2791a807b32fc05","encryption_key":"b8d7b76210b84570bfa504515e240f66"}`), 0o600))
		_, err := startSecrets(t, db, otherDir)
		require.ErrorContains(t, err, "does not match the key this database was encrypted with")
		require.Equal(t, config.EncryptionKeyFingerprint(original.EncryptionKey), recordedFingerprint(t, db))
	})

	t.Run("an explicit key wins and is recorded", func(t *testing.T) {
		selfHostedConfigWithoutSecrets(t)
		t.Setenv("OPENPOST_ENCRYPTION_KEY", "b8d7b76210b84570bfa504515e240f66")
		cfg := config.Load()
		resolution, err := resolveInstanceSecrets(t.Context(), db, cfg, dataDir)
		require.NoError(t, err)
		require.Equal(t, config.SecretFromEnvironment, resolution.EncryptionKey)
		require.NoError(t, checkEncryptionKeyFingerprint(t.Context(), db, cfg, resolution.EncryptionKey))
		require.Equal(t, config.EncryptionKeyFingerprint("b8d7b76210b84570bfa504515e240f66"), recordedFingerprint(t, db))
	})
}

func TestAWeakEncryptionKeyIsReplacedAndItsDataReEncrypted(t *testing.T) {
	for name, weakKey := range map[string]string{
		"unset":                 "",
		"template placeholder":  "change-this-encryption-key-32chars",
		"replace-with template": "REPLACE-WITH-GENERATED-ENCRYPTION-KEY",
		"published guide value": "Zq3+HHO6+8hYt4mFhvO7TYgq1UIaGASgqoj0pouz268=",
		"shorter than 32 chars": "my-encryption-key",
	} {
		t.Run(name, func(t *testing.T) {
			db := testdb.New(t)
			dataDir := t.TempDir()
			seedEncryptedSetting(t, db, "OPENPOST_SMTP_PASSWORD", weakKey, "smtp-password")
			promptCiphertext, err := crypto.NewTokenEncryptor(weakKey).Encrypt("prompt-override")
			require.NoError(t, err)
			_, err = db.ExecContext(t.Context(), `INSERT INTO ai_prompt_overrides (key, value_encrypted) VALUES ('caption', ?)`, promptCiphertext)
			require.NoError(t, err)

			selfHostedConfigWithoutSecrets(t)
			t.Setenv("OPENPOST_ENCRYPTION_KEY", weakKey)
			cfg, err := startWith(t, db, dataDir)
			require.NoError(t, err)

			newKey := cfg.EncryptionKey
			require.Empty(t, config.WeakSecretReason(newKey))
			require.Equal(t, newKey, storedSecrets(t, dataDir)["encryption_key"])
			require.Equal(t, config.EncryptionKeyFingerprint(newKey), recordedFingerprint(t, db))
			require.Equal(t, newKey, cfg.MediaSigningKey, "media URLs stop being signed with the weak key")
			plaintext, err := crypto.NewTokenEncryptor(newKey).Decrypt(storedSMTPPassword(t, db))
			require.NoError(t, err)
			require.Equal(t, "smtp-password", plaintext)
			_, err = crypto.NewTokenEncryptor(weakKey).Decrypt(storedSMTPPassword(t, db))
			require.Error(t, err, "the weak key no longer reads the data")
			var prompt []byte
			require.NoError(t, db.QueryRowContext(t.Context(), `SELECT value_encrypted FROM ai_prompt_overrides WHERE key = 'caption'`).Scan(&prompt))
			plaintext, err = crypto.NewTokenEncryptor(newKey).Decrypt(prompt)
			require.NoError(t, err)
			require.Equal(t, "prompt-override", plaintext)

			// The next start keeps the generated key and ignores the weak value.
			restarted, err := startWith(t, db, dataDir)
			require.NoError(t, err)
			require.Equal(t, newKey, restarted.EncryptionKey)

			// Without the secrets file the retired weak key is refused.
			_, err = startWith(t, db, t.TempDir())
			require.ErrorContains(t, err, "protected by a different key")
			require.ErrorContains(t, err, "restore")
		})
	}
}

func TestDataTheWeakKeyCannotDecryptIsRefusedAndLeftUntouched(t *testing.T) {
	db := testdb.New(t)
	dataDir := t.TempDir()
	seedEncryptedSetting(t, db, "OPENPOST_SMTP_PASSWORD", "the-real-key-the-operator-forgot-to-copy", "smtp-password")
	before := storedSMTPPassword(t, db)

	selfHostedConfigWithoutSecrets(t)
	t.Setenv("OPENPOST_ENCRYPTION_KEY", "change-this-encryption-key-32chars")
	_, err := startWith(t, db, dataDir)

	require.ErrorContains(t, err, "does not decrypt with it")
	require.ErrorContains(t, err, "changed nothing")
	require.Equal(t, before, storedSMTPPassword(t, db))
	require.NotContains(t, storedSecrets(t, dataDir), "encryption_key")
	_, found, err := storedKeyFingerprint(t.Context(), db)
	require.NoError(t, err)
	require.False(t, found)
}

func TestAnInterruptedRecoveryFinishesWithTheStoredKey(t *testing.T) {
	db := testdb.New(t)
	dataDir := t.TempDir()
	seedEncryptedSetting(t, db, "OPENPOST_SMTP_PASSWORD", "", "smtp-password")
	// A recovery stored its key, then stopped before its transaction committed.
	storedKey, err := config.StoreNewEncryptionKey(dataDir)
	require.NoError(t, err)

	cfg, err := startSecrets(t, db, dataDir)

	require.NoError(t, err)
	require.Equal(t, storedKey, cfg.EncryptionKey)
	require.Equal(t, config.EncryptionKeyFingerprint(storedKey), recordedFingerprint(t, db))
	plaintext, err := crypto.NewTokenEncryptor(storedKey).Decrypt(storedSMTPPassword(t, db))
	require.NoError(t, err)
	require.Equal(t, "smtp-password", plaintext)
}

func TestAWeakJWTSecretIsReplacedAndEverySessionSignedOut(t *testing.T) {
	for name, weakSecret := range map[string]string{
		"unset":                 "",
		"template placeholder":  "change-this-jwt-secret-min-32-chars",
		"published guide value": "qJpqQkoqvIGMg+54N8mTBGAMkkmzf6RIiX14/ehY9b8=",
	} {
		t.Run(name, func(t *testing.T) {
			db := testdb.New(t)
			dataDir := t.TempDir()
			_, err := db.ExecContext(t.Context(), `INSERT INTO users (id, email) VALUES ('admin', 'admin@example.com')`)
			require.NoError(t, err)
			_, err = db.ExecContext(t.Context(), `INSERT INTO user_sessions (id, user_id, expires_at) VALUES ('session', 'admin', ?)`, time.Now().Add(time.Hour))
			require.NoError(t, err)
			forged, err := jwt.NewWithClaims(jwt.SigningMethodHS256, &auth.Claims{
				UserID: "admin",
				RegisteredClaims: jwt.RegisteredClaims{
					Issuer:    "openpost",
					ExpiresAt: jwt.NewNumericDate(time.Now().Add(time.Hour)),
				},
			}).SignedString([]byte(weakSecret))
			require.NoError(t, err)

			selfHostedConfigWithoutSecrets(t)
			t.Setenv("OPENPOST_JWT_SECRET", weakSecret)
			cfg, err := startWith(t, db, dataDir)
			require.NoError(t, err)

			require.Empty(t, config.WeakSecretReason(cfg.JWTSecret))
			require.Equal(t, cfg.JWTSecret, storedSecrets(t, dataDir)["jwt_secret"])
			_, err = auth.NewService(cfg.JWTSecret).ValidateToken(forged)
			require.Error(t, err, "a token signed with the weak secret is rejected")
			var revoked bool
			require.NoError(t, db.QueryRowContext(t.Context(), `SELECT revoked_at IS NOT NULL FROM user_sessions WHERE id = 'session'`).Scan(&revoked))
			require.True(t, revoked)

			restarted, err := startWith(t, db, dataDir)
			require.NoError(t, err)
			require.Equal(t, cfg.JWTSecret, restarted.JWTSecret, "the generated secret outlives the weak environment value")
		})
	}
}

// The v7.43.2 fixture holds Mastodon tokens encrypted with a strong key.
// Start-up decides from the SQLite file whether a key it uses reads them, and
// refuses before importing when none does.
func TestAV7DatabaseIsImportedOnlyWithAKeyThatReadsIt(t *testing.T) {
	for _, test := range []struct {
		name    string
		key     string
		refusal string
	}{
		{name: "missing key", refusal: "cannot be read with OPENPOST_ENCRYPTION_KEY, which is not set"},
		{name: "another strong key", key: "another-strong-encryption-key-0123456789", refusal: "cannot be read with OPENPOST_ENCRYPTION_KEY ("},
		{name: "the v7 key", key: "v7-fixture-encryption-key-0123456789abcd"},
	} {
		t.Run(test.name, func(t *testing.T) {
			url := testdb.NewEmptyURL(t)
			db := testdb.Open(t, url)
			cfg := selfHostedConfigWithoutSecrets(t)
			cfg.EncryptionKey = test.key
			cfg.DatabaseURL = url
			cfg.V7SQLiteImportPath = unpackV7Fixture(t, filepath.Dir(cfg.V7SQLiteImportPath))
			original, err := os.ReadFile(cfg.V7SQLiteImportPath)
			require.NoError(t, err)
			dataDir := t.TempDir()
			resolution, err := resolveInstanceSecrets(t.Context(), db, cfg, dataDir)
			require.NoError(t, err)

			err = importV7Database(t.Context(), cfg, resolution)

			if test.refusal == "" {
				require.NoError(t, err)
				require.NoFileExists(t, cfg.V7SQLiteImportPath)
				require.FileExists(t, cfg.V7SQLiteImportPath+sqliteimport.MigratedSuffix)
				return
			}
			require.ErrorContains(t, err, test.refusal)
			require.ErrorContains(t, err, "did not import it and left the SQLite file untouched")
			after, err := os.ReadFile(cfg.V7SQLiteImportPath)
			require.NoError(t, err)
			require.Equal(t, original, after)
			require.NoFileExists(t, cfg.V7SQLiteImportPath+sqliteimport.MigratedSuffix)
			require.NoFileExists(t, cfg.V7SQLiteImportPath+sqliteimport.BackupSuffix)
			pending, err := sqliteimport.Pending(t.Context(), cfg.V7SQLiteImportPath, url)
			require.NoError(t, err)
			require.True(t, pending, "PostgreSQL stays empty, so the next start imports")
			require.NotContains(t, storedSecrets(t, dataDir), "encryption_key")
		})
	}
}

func TestCommittedSQLiteImportCanResumeAfterRenameFailure(t *testing.T) {
	url := testdb.NewEmptyURL(t)
	db := testdb.Open(t, url)
	cfg := selfHostedConfigWithoutSecrets(t)
	cfg.DatabaseURL = url
	cfg.EncryptionKey = "v7-fixture-encryption-key-0123456789abcd"
	cfg.V7SQLiteImportPath = unpackV7Fixture(t, t.TempDir())
	// Simulate a filesystem conflict after PostgreSQL has committed the copy.
	require.NoError(t, os.Mkdir(cfg.V7SQLiteImportPath+sqliteimport.MigratedSuffix, 0700))

	err := migrateApplicationDatabase(t.Context(), db, cfg, processRoleAll, true, config.SecretResolution{})
	require.ErrorContains(t, err, "committed to PostgreSQL")
	require.NotContains(t, err.Error(), "left untouched")
	require.FileExists(t, cfg.V7SQLiteImportPath+sqliteimport.BackupSuffix)
	var stage startupStageError
	require.ErrorAs(t, err, &stage)
	require.Equal(t, "db_migrate.sqlite_finalize", stage.stage)
	pending, err := sqliteimport.Pending(t.Context(), cfg.V7SQLiteImportPath, url)
	require.NoError(t, err)
	require.False(t, pending)
	require.NoError(t, migrateApplicationDatabase(t.Context(), db, cfg, processRoleAll, pending, config.SecretResolution{}))
	var posts int
	require.NoError(t, db.NewRaw("SELECT count(*) FROM publications").Scan(t.Context(), &posts))
	require.Equal(t, 1, posts)
}

func TestMigrationFailureReportsOnlyShippedSchemaNumberAndCategory(t *testing.T) {
	db := testdb.Open(t, testdb.NewEmptyURL(t))
	_, err := db.ExecContext(t.Context(), "CREATE TABLE users (private_column TEXT)")
	require.NoError(t, err)
	err = migrateApplicationDatabase(t.Context(), db, &config.Config{}, processRoleAll, false, config.SecretResolution{})
	var stage startupStageError
	require.ErrorAs(t, err, &stage)
	require.ErrorContains(t, err, "already exists")
	harness, reporter := newDiagnosticsHTTPHarness(t)
	reporter.ReportStartupFailureSync(diagnostics.DatabaseStartupOperation(stage.stage, err))
	reports := harness.all()
	require.Len(t, reports, 1)
	require.Equal(t, "db_migrate.schema_0001.duplicate_table.42P07", reports[0].Operation)
}

func unpackV7Fixture(t *testing.T, dir string) string {
	t.Helper()
	compressed, err := os.Open(filepath.Join("..", "..", "internal", "sqliteimport", "testdata", "v7.43.2.db.gz"))
	require.NoError(t, err)
	defer compressed.Close()
	reader, err := gzip.NewReader(compressed)
	require.NoError(t, err)
	path := filepath.Join(dir, "openpost.db")
	out, err := os.Create(path)
	require.NoError(t, err)
	_, err = io.Copy(out, reader)
	require.NoError(t, err)
	require.NoError(t, out.Close())
	return path
}
