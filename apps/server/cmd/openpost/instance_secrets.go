package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log"
	"os"

	"github.com/openpost/backend/internal/config"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/encryptionrotation"
	"github.com/openpost/backend/internal/sqliteimport"
	"github.com/uptrace/bun"
)

// resolveInstanceSecrets reads or generates the self-hosted bootstrap secrets.
// It runs once the database is reachable so a new encryption key is never
// generated for a database that already holds encrypted data; such a
// database keeps its weak key until settleInstanceSecrets recovers it.
func resolveInstanceSecrets(ctx context.Context, db *bun.DB, cfg *config.Config, dataDir string) (config.SecretResolution, error) {
	return cfg.ResolveInstanceSecrets(dataDir, func() (bool, error) {
		hasData, err := encryptedDataExists(ctx, db)
		if err != nil {
			return false, fmt.Errorf("check for encrypted data before generating an encryption key: %w", err)
		}
		if !hasData {
			// A v7 SQLite file still waiting for import holds data encrypted
			// with the v7 key.
			if info, statErr := os.Stat(cfg.V7SQLiteImportPath); statErr == nil && info.Mode().IsRegular() {
				hasData = true
			}
		}
		return hasData, nil
	})
}

// importV7Database imports the pending v7 SQLite file once a key this start
// uses decrypts a sample of every kind of secret stored in it. A weak key that
// decrypts is fine: settleInstanceSecrets replaces it after the import.
// Without such a key it refuses before copying anything, so the SQLite file
// stays where v7 and the next start expect it.
func importV7Database(ctx context.Context, cfg *config.Config, secrets config.SecretResolution) error {
	if err := requireV7ImportKey(ctx, cfg, secrets); err != nil {
		return startupStageError{"db_migrate.sqlite_preflight", err}
	}
	log.Printf("Found a v7 SQLite database at %s and an empty PostgreSQL database; importing", cfg.V7SQLiteImportPath)
	result, err := sqliteimport.Import(ctx, cfg.V7SQLiteImportPath, cfg.DatabaseURL, sqliteimport.Options{Logf: log.Printf})
	if err != nil {
		if !result.Committed {
			return startupStageError{"db_migrate.sqlite_import", fmt.Errorf("v7 SQLite import failed before commit: %w", err)}
		}
		// Never tell the operator to start over with SQLite after the data
		// was committed. On restart Pending finds the populated target.
		err = fmt.Errorf("v7 data was committed to PostgreSQL. Keep this database and restart OpenPost after correcting the error. The SQLite backup is at %s: %w", result.BackupPath, err)
		if result.MigratedPath == "" {
			return startupStageError{"db_migrate.sqlite_finalize", err}
		}
		return startupStageError{"db_migrate", err}
	}
	return nil
}

// requireV7ImportKey reads the v7 SQLite file read-only and succeeds when one
// of the keys settleInstanceSecrets would accept decrypts it.
func requireV7ImportKey(ctx context.Context, cfg *config.Config, secrets config.SecretResolution) error {
	encryptors := []*crypto.TokenEncryptor{crypto.NewTokenEncryptor(cfg.EncryptionKey)}
	if cfg.EncryptionKeyID != "" {
		keyring, err := crypto.NewTokenEncryptorWithKeyring(cfg.EncryptionKeyID, cfg.EncryptionKey, cfg.EncryptionPreviousKeys)
		if err != nil {
			return fmt.Errorf("invalid encryption keyring configuration: %w", err)
		}
		encryptors[0] = keyring
	}
	keys := "OPENPOST_ENCRYPTION_KEY"
	switch {
	case secrets.RecoverEncryptionKey:
		keys = "OPENPOST_ENCRYPTION_KEY, which " + config.WeakSecretReason(secrets.WeakEncryptionKey)
	case secrets.EncryptionKey == config.SecretFromFile:
		// Recovery falls back to the weak environment key when the stored
		// one does not read the data.
		encryptors = append(encryptors, crypto.NewTokenEncryptor(secrets.WeakEncryptionKey))
		keys = "the generated key in " + secrets.Path + " or OPENPOST_ENCRYPTION_KEY"
	}
	var probeErr error
	err := sqliteimport.ReadSource(ctx, cfg.V7SQLiteImportPath, func(ctx context.Context, source *sql.Tx, has func(table, column string) bool) error {
		for _, encryptor := range encryptors {
			if _, probeErr = encryptionrotation.ProbeExisting(ctx, source, encryptor, has); probeErr == nil {
				return nil
			}
		}
		return probeErr
	})
	if err == nil {
		return nil
	}
	if probeErr == nil {
		return fmt.Errorf("read the v7 SQLite database %s before importing it; the SQLite file was left untouched: %w", cfg.V7SQLiteImportPath, err)
	}
	return fmt.Errorf("the v7 SQLite database %s holds secrets that cannot be read with %s (%v). "+
		"OpenPost did not import it and left the SQLite file untouched. "+
		"Set OPENPOST_ENCRYPTION_KEY to the key v7 used and start again", cfg.V7SQLiteImportPath, keys, err)
}

// settleInstanceSecrets runs after migrations (and the v7 SQLite import) on
// self-hosted instances. It replaces a weak encryption key whose data it can
// read, signs everyone out after a JWT secret was replaced, and checks the
// configured key against the one the database recorded.
func settleInstanceSecrets(ctx context.Context, db *bun.DB, cfg *config.Config, secrets config.SecretResolution, dataDir string) error {
	if secrets.JWTSecretReplaced {
		if err := signOutEverySession(ctx, db); err != nil {
			return err
		}
	}
	if secrets.RecoverEncryptionKey {
		return recoverWeakEncryptionKey(ctx, db, cfg, dataDir, secrets.WeakEncryptionKey, "")
	}
	if secrets.EncryptionKey == config.SecretFromFile {
		// The stored key replaced a weak or missing environment key. When the
		// database has not recorded a key yet, prove the stored key reads its
		// data. If it does not, a recovery stored its key and stopped before
		// re-encrypting: finish it with the same key.
		_, found, err := storedKeyFingerprint(ctx, db)
		if err != nil {
			return fmt.Errorf("read the recorded encryption key fingerprint: %w", err)
		}
		if !found {
			if _, probeErr := encryptionrotation.Probe(ctx, db, crypto.NewTokenEncryptor(cfg.EncryptionKey)); probeErr != nil {
				if _, weakErr := encryptionrotation.Probe(ctx, db, crypto.NewTokenEncryptor(secrets.WeakEncryptionKey)); weakErr == nil {
					return recoverWeakEncryptionKey(ctx, db, cfg, dataDir, secrets.WeakEncryptionKey, cfg.EncryptionKey)
				}
				return errors.New("the generated encryption key in " + config.InstanceSecretsPath(dataDir) +
					" cannot decrypt this database's data (" + probeErr.Error() + "). " +
					"Set OPENPOST_ENCRYPTION_KEY to the original key, or restore the secrets file that belongs to this database")
			}
		}
	}
	return checkEncryptionKeyFingerprint(ctx, db, cfg, secrets.EncryptionKey)
}

// recoverWeakEncryptionKey re-encrypts every stored secret that was written
// with weakKey (empty, a published example, or too short) with a strong key,
// in one transaction, and records the new key. newKey is the key to use; an
// empty newKey generates one and stores it in the secrets file first, so the
// key protecting the data is on disk before any data depends on it. Nothing
// is written when the data does not decrypt with weakKey.
func recoverWeakEncryptionKey(ctx context.Context, db *bun.DB, cfg *config.Config, dataDir, weakKey, newKey string) error {
	reason := config.WeakSecretReason(weakKey)
	secretsPath := config.InstanceSecretsPath(dataDir)
	if cfg.EncryptionKeyID != "" {
		return fmt.Errorf("OPENPOST_ENCRYPTION_KEY %s. OpenPost replaces weak keys automatically only without OPENPOST_ENCRYPTION_KEY_ID; "+
			"with a keyring, configure a strong primary key yourself", reason)
	}
	var probed int
	var result encryptionrotation.Result
	err := db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		var err error
		newKey, probed, result, err = reencryptWeakKeyData(ctx, tx, dataDir, weakKey, newKey)
		return err
	})
	var refusal recoveryRefusal
	if errors.As(err, &refusal) {
		return refusal.err
	}
	if err != nil {
		return fmt.Errorf("OPENPOST_ENCRYPTION_KEY %s and re-encrypting the data with a new key failed; the data was left unchanged and the next start tries again: %w", reason, err)
	}
	cfg.ReplaceEncryptionKey(newKey)
	if probed == 0 && result.RotatedCiphertexts == 0 {
		log.Printf("WARNING: OPENPOST_ENCRYPTION_KEY %s. Nothing was encrypted with it, so OpenPost generated a new key and stored it in %s. "+
			"Back this file up with your data and remove OPENPOST_ENCRYPTION_KEY from your configuration.", reason, secretsPath)
		return nil
	}
	log.Printf("WARNING: OPENPOST_ENCRYPTION_KEY %s, so anyone could read the account tokens and passwords this instance stored. "+
		"OpenPost generated a new key, stored it in %s, and re-encrypted %d stored secrets with it. "+
		"Back this file up with your data and remove OPENPOST_ENCRYPTION_KEY from your configuration; OpenPost ignores the old value from now on. "+
		"Instance backups made before this start were encrypted with the old key.", reason, secretsPath, result.RotatedCiphertexts)
	return nil
}

// recoveryRefusal is a recovery that must not run: the data is not the weak
// key's. Nothing was written.
type recoveryRefusal struct{ err error }

func (r recoveryRefusal) Error() string { return r.err.Error() }

// reencryptWeakKeyData is the transaction of recoverWeakEncryptionKey. It
// returns the new key, how many families it probed and the rotation result.
func reencryptWeakKeyData(ctx context.Context, tx bun.Tx, dataDir, weakKey, newKey string) (string, int, encryptionrotation.Result, error) {
	reason := config.WeakSecretReason(weakKey)
	secretsPath := config.InstanceSecretsPath(dataDir)
	// Processes starting together recover one at a time; a later one sees
	// the recorded new key and refuses until it is restarted.
	if _, err := tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock(hashtext('openpost.encryption-key-recovery'))`); err != nil {
		return "", 0, encryptionrotation.Result{}, err
	}
	stored, found, err := storedKeyFingerprint(ctx, &tx)
	if err != nil {
		return "", 0, encryptionrotation.Result{}, fmt.Errorf("read the recorded encryption key fingerprint: %w", err)
	}
	if found && stored != config.EncryptionKeyFingerprint(weakKey) && (newKey == "" || stored != config.EncryptionKeyFingerprint(newKey)) {
		return "", 0, encryptionrotation.Result{}, recoveryRefusal{fmt.Errorf("OPENPOST_ENCRYPTION_KEY %s, and this database's data is protected by a different key that is not in %s. "+
			"If OpenPost replaced the weak key earlier, restore %s from your backup. Otherwise set OPENPOST_ENCRYPTION_KEY to the key this database was encrypted with", reason, secretsPath, secretsPath)}
	}
	probed, err := encryptionrotation.Probe(ctx, &tx, crypto.NewTokenEncryptor(weakKey))
	if err != nil {
		return "", 0, encryptionrotation.Result{}, recoveryRefusal{fmt.Errorf("OPENPOST_ENCRYPTION_KEY %s, but this database holds data that does not decrypt with it (%v), so OpenPost cannot replace it automatically and changed nothing. "+
			"Set OPENPOST_ENCRYPTION_KEY to the key this database was encrypted with, or restore %s from your backup", reason, err, secretsPath)}
	}
	if newKey == "" {
		// Stored before any data depends on it. If this transaction fails,
		// the next start finds the key and finishes the job.
		if newKey, err = config.StoreNewEncryptionKey(dataDir); err != nil {
			return "", 0, encryptionrotation.Result{}, err
		}
	}
	encryptor, err := crypto.NewWeakKeyRecoveryEncryptor(newKey, weakKey)
	if err != nil {
		return "", 0, encryptionrotation.Result{}, err
	}
	// Pending X sign-in requests hold secrets rotation cannot rewrite. They
	// last minutes; anyone mid-connection starts again.
	if _, err := tx.ExecContext(ctx, `DELETE FROM x_oauth_request_tokens`); err != nil {
		return "", 0, encryptionrotation.Result{}, fmt.Errorf("clear pending X sign-in requests: %w", err)
	}
	result, err := encryptionrotation.Rotate(ctx, &tx, encryptor)
	if err != nil {
		return "", 0, encryptionrotation.Result{}, err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO instance_encryption_key (singleton, fingerprint) VALUES (true, ?)
		ON CONFLICT (singleton) DO UPDATE SET fingerprint = EXCLUDED.fingerprint, recorded_at = now()`,
		config.EncryptionKeyFingerprint(newKey))
	return newKey, probed, result, err
}

// signOutEverySession revokes the sessions signed with the replaced JWT
// secret. Their tokens no longer verify; this also clears them from every
// account's session list.
func signOutEverySession(ctx context.Context, db *bun.DB) error {
	result, err := db.ExecContext(ctx, `UPDATE user_sessions SET revoked_at = now() WHERE revoked_at IS NULL`)
	if err != nil {
		return fmt.Errorf("sign out sessions signed with the replaced JWT secret: %w", err)
	}
	if revoked, _ := result.RowsAffected(); revoked > 0 {
		log.Printf("WARNING: OpenPost replaced a weak or missing OPENPOST_JWT_SECRET and signed out all %d sessions; everyone has to sign in again.", revoked)
	}
	return nil
}

// encryptedDataExists reports whether the database records an encryption key
// or holds a value in any *_encrypted column. A fresh database has neither.
func encryptedDataExists(ctx context.Context, db bun.IDB) (bool, error) {
	if _, found, err := storedKeyFingerprint(ctx, db); err != nil || found {
		return found, err
	}
	var columns []struct {
		Table  string `bun:"table_name"`
		Column string `bun:"column_name"`
	}
	if err := db.NewRaw(`
		SELECT c.table_name, c.column_name
		FROM information_schema.columns c
		JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
		WHERE c.table_schema = current_schema() AND t.table_type = 'BASE TABLE'
			AND c.column_name LIKE '%\_encrypted'
		ORDER BY c.table_name, c.column_name`).Scan(ctx, &columns); err != nil {
		return false, err
	}
	for _, column := range columns {
		var exists bool
		if err := db.NewRaw("SELECT EXISTS (SELECT 1 FROM ? WHERE ? IS NOT NULL)",
			bun.Ident(column.Table), bun.Ident(column.Column)).Scan(ctx, &exists); err != nil {
			return false, err
		}
		if exists {
			return true, nil
		}
	}
	return false, nil
}

func storedKeyFingerprint(ctx context.Context, db bun.IDB) (string, bool, error) {
	var present bool
	if err := db.NewRaw("SELECT to_regclass('instance_encryption_key') IS NOT NULL").Scan(ctx, &present); err != nil || !present {
		return "", false, err
	}
	var fingerprint string
	err := db.NewRaw("SELECT fingerprint FROM instance_encryption_key").Scan(ctx, &fingerprint)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	return fingerprint, err == nil, err
}

// checkEncryptionKeyFingerprint compares the configured key with the one the
// database recorded, after migrations. The first start records it. A key from
// the environment always wins: a mismatch is logged and the new key recorded.
// A key read from the generated secrets file must match, because using it
// over another key's data would silently break every saved credential.
func checkEncryptionKeyFingerprint(ctx context.Context, db *bun.DB, cfg *config.Config, source config.SecretSource) error {
	current := config.EncryptionKeyFingerprint(cfg.EncryptionKey)
	stored, found, err := storedKeyFingerprint(ctx, db)
	if err != nil {
		return fmt.Errorf("read the recorded encryption key fingerprint: %w", err)
	}
	if !found {
		// Two processes can start together; the first recorded key wins and
		// the other one is compared with it below.
		if _, err := db.NewRaw(`INSERT INTO instance_encryption_key (singleton, fingerprint) VALUES (true, ?)
			ON CONFLICT (singleton) DO NOTHING`, current).Exec(ctx); err != nil {
			return fmt.Errorf("record the encryption key fingerprint: %w", err)
		}
		if stored, _, err = storedKeyFingerprint(ctx, db); err != nil {
			return fmt.Errorf("read the recorded encryption key fingerprint: %w", err)
		}
	}
	if stored == current {
		return nil
	}
	rotating := false
	for _, previous := range cfg.EncryptionPreviousKeys {
		rotating = rotating || config.EncryptionKeyFingerprint(previous) == stored
	}
	if !rotating {
		if source != config.SecretFromEnvironment {
			return errors.New("the generated encryption key in the instance secrets file does not match the key this database was encrypted with. " +
				"Set OPENPOST_ENCRYPTION_KEY to the original key, or restore the secrets file that belongs to this database")
		}
		log.Printf("WARNING: OPENPOST_ENCRYPTION_KEY differs from the key this database recorded. Data encrypted with the old key stays unreadable until you restore that key; recording the new key")
	}
	_, err = db.NewRaw("UPDATE instance_encryption_key SET fingerprint = ?, recorded_at = now()", current).Exec(ctx)
	if err != nil {
		return fmt.Errorf("record the encryption key fingerprint: %w", err)
	}
	return nil
}
