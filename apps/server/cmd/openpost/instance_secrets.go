package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log"
	"os"

	"github.com/openpost/backend/internal/config"
	"github.com/uptrace/bun"
)

// resolveInstanceSecrets reads or generates the self-hosted bootstrap secrets.
// It runs once the database is reachable so a new encryption key is never
// generated for a database that already holds encrypted data.
func resolveInstanceSecrets(ctx context.Context, db *bun.DB, cfg *config.Config, dataDir string) (config.SecretResolution, error) {
	return cfg.ResolveInstanceSecrets(dataDir, func() error {
		hasData, err := encryptedDataExists(ctx, db)
		if err != nil {
			return fmt.Errorf("check for encrypted data before generating an encryption key: %w", err)
		}
		if !hasData {
			// A v7 SQLite file still waiting for import holds data encrypted
			// with the v7 key.
			if info, statErr := os.Stat(cfg.V7SQLiteImportPath); statErr == nil && info.Mode().IsRegular() {
				hasData = true
			}
		}
		if hasData {
			return errors.New("OPENPOST_ENCRYPTION_KEY is not set and no generated key was found in " +
				config.InstanceSecretsPath(dataDir) + ", but this database already holds data encrypted with a key. " +
				"A new key would make saved accounts and settings unreadable, so OpenPost will not start. " +
				"Set OPENPOST_ENCRYPTION_KEY to the key this instance used, or restore the secrets file from your backup")
		}
		return nil
	})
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
