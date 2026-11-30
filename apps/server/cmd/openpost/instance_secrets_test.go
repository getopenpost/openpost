package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/openpost/backend/internal/config"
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
	return cfg, checkEncryptionKeyFingerprint(t.Context(), db, cfg, resolution.EncryptionKey)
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
	require.ErrorContains(t, err, "already holds data encrypted with a key")
	_, statErr := os.Stat(config.InstanceSecretsPath(dataDir))
	require.ErrorIs(t, statErr, os.ErrNotExist, "no key is generated over existing data")
}

func TestMissingKeyRefusesToStartWhenTheDatabaseRecordedAKey(t *testing.T) {
	db := testdb.New(t)
	_, err := db.ExecContext(t.Context(), `INSERT INTO instance_encryption_key (fingerprint) VALUES ('recorded')`)
	require.NoError(t, err)

	_, err = startSecrets(t, db, t.TempDir())
	require.ErrorContains(t, err, "already holds data encrypted with a key")
}

func TestMissingKeyRefusesToStartBeforeImportingAV7Database(t *testing.T) {
	db := testdb.New(t)
	cfg := selfHostedConfigWithoutSecrets(t)
	require.NoError(t, os.WriteFile(cfg.V7SQLiteImportPath, []byte("v7"), 0o600))

	_, err := resolveInstanceSecrets(t.Context(), db, cfg, t.TempDir())
	require.ErrorContains(t, err, "already holds data encrypted with a key")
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
