package config

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// SecretSource says where a bootstrap secret came from.
type SecretSource string

const (
	SecretFromEnvironment SecretSource = "environment"
	SecretFromFile        SecretSource = "file"
	SecretGenerated       SecretSource = "generated"
)

// InstanceSecretsPath is where a self-hosted instance keeps the secrets it
// generated: /data/secrets/instance.json in the container image. Instance
// backups never include it.
func InstanceSecretsPath(dataDir string) string {
	return filepath.Join(dataDir, "secrets", "instance.json")
}

type instanceSecretsFile struct {
	JWTSecret     string    `json:"jwt_secret,omitempty"`
	EncryptionKey string    `json:"encryption_key,omitempty"`
	CreatedAt     time.Time `json:"created_at"`
}

// SecretResolution reports where each bootstrap secret came from.
type SecretResolution struct {
	JWTSecret     SecretSource
	EncryptionKey SecretSource
	Path          string
	// WeakEncryptionKey is the weak or missing (empty) environment value
	// when no strong one was set. A v7 instance may have encrypted data
	// with it, so recovery reads data with it before re-encrypting.
	WeakEncryptionKey string
	// RecoverEncryptionKey means no strong key exists yet and the database
	// may hold data encrypted with WeakEncryptionKey. EncryptionKey still
	// holds that weak key; start-up must recover it after migrations.
	RecoverEncryptionKey bool
	// JWTSecretReplaced means a new JWT secret was generated, so every
	// session signed before this start is invalid.
	JWTSecretReplaced bool
}

// ResolveInstanceSecrets fills JWTSecret and EncryptionKey.
//
// Hosted instances take both from the deployment and refuse to start when
// either is weak (unset, a published example, or shorter than 32
// characters).
//
// On self-hosted instances a strong environment value always wins. A weak or
// missing value is replaced by the generated value stored in the secrets file
// under dataDir; a weak environment value is then ignored with a warning, and
// stays ignored for as long as the file exists. Without a stored value a new
// JWT secret is generated. A new encryption key is generated only when
// encryptedDataExists reports no data; otherwise RecoverEncryptionKey is set
// and the weak key is kept until start-up re-encrypts the data with a new key.
func (c *Config) ResolveInstanceSecrets(dataDir string, encryptedDataExists func() (bool, error)) (SecretResolution, error) {
	resolution := SecretResolution{JWTSecret: SecretFromEnvironment, EncryptionKey: SecretFromEnvironment}
	if c.Edition == EditionCloud {
		// Hosted keeps its existing contract: both secrets come from the
		// deployment. Refuse to run with weak ones.
		return resolution, validateBootstrapSecrets(c.JWTSecret, c.EncryptionKey)
	}
	resolution.Path = InstanceSecretsPath(dataDir)
	stored, err := readInstanceSecrets(resolution.Path)
	if err != nil {
		return resolution, err
	}
	keyChanged, err := c.resolveEncryptionKey(&resolution, &stored, encryptedDataExists)
	if err != nil {
		return resolution, err
	}
	jwtChanged, err := c.resolveJWTSecret(&resolution, &stored)
	if err != nil {
		return resolution, err
	}
	if keyChanged || jwtChanged {
		if stored.CreatedAt.IsZero() {
			stored.CreatedAt = time.Now().UTC()
		}
		if err := writeInstanceSecrets(resolution.Path, stored); err != nil {
			return resolution, err
		}
		log.Printf("Generated instance secrets and stored them in %s; back this file up with your data", resolution.Path)
	}
	if c.MediaSigningKey == "" {
		c.MediaSigningKey = c.EncryptionKey
	}
	if resolution.RecoverEncryptionKey {
		return resolution, validateSecrets(c.JWTSecret, "", true)
	}
	return resolution, validateBootstrapSecrets(c.JWTSecret, c.EncryptionKey)
}

// resolveEncryptionKey applies the encryption key rules of
// ResolveInstanceSecrets and reports whether stored gained a generated key.
func (c *Config) resolveEncryptionKey(resolution *SecretResolution, stored *instanceSecretsFile, encryptedDataExists func() (bool, error)) (bool, error) {
	environmentKey := c.EncryptionKey
	if WeakSecretReason(environmentKey) == "" {
		if stored.EncryptionKey != "" && stored.EncryptionKey != environmentKey {
			log.Printf("WARNING: OPENPOST_ENCRYPTION_KEY is set and differs from the generated value in %s; using the environment value and leaving the file unchanged", resolution.Path)
		}
		return false, nil
	}
	resolution.WeakEncryptionKey = environmentKey
	if WeakSecretReason(stored.EncryptionKey) == "" {
		warnIgnoredWeakSecret("OPENPOST_ENCRYPTION_KEY", environmentKey, resolution.Path)
		c.ReplaceEncryptionKey(stored.EncryptionKey)
		resolution.EncryptionKey = SecretFromFile
		return false, nil
	}
	if encryptedDataExists != nil {
		hasData, err := encryptedDataExists()
		if err != nil {
			return false, err
		}
		if hasData {
			resolution.RecoverEncryptionKey = true
			return false, nil
		}
	}
	generated, err := generateSecret()
	if err != nil {
		return false, err
	}
	if environmentKey != "" {
		log.Printf("WARNING: OPENPOST_ENCRYPTION_KEY %s. Nothing was encrypted with it, so OpenPost generated a new key in %s and ignores the environment value. Remove OPENPOST_ENCRYPTION_KEY from your configuration.",
			WeakSecretReason(environmentKey), resolution.Path)
	}
	c.ReplaceEncryptionKey(generated)
	stored.EncryptionKey = generated
	resolution.EncryptionKey = SecretGenerated
	return true, nil
}

// resolveJWTSecret applies the JWT secret rules of ResolveInstanceSecrets and
// reports whether stored gained a generated secret.
func (c *Config) resolveJWTSecret(resolution *SecretResolution, stored *instanceSecretsFile) (bool, error) {
	environmentSecret := c.JWTSecret
	if WeakSecretReason(environmentSecret) == "" {
		if stored.JWTSecret != "" && stored.JWTSecret != environmentSecret {
			log.Printf("WARNING: OPENPOST_JWT_SECRET is set and differs from the generated value in %s; using the environment value and leaving the file unchanged", resolution.Path)
		}
		return false, nil
	}
	if WeakSecretReason(stored.JWTSecret) == "" {
		warnIgnoredWeakSecret("OPENPOST_JWT_SECRET", environmentSecret, resolution.Path)
		c.JWTSecret = stored.JWTSecret
		resolution.JWTSecret = SecretFromFile
		return false, nil
	}
	generated, err := generateSecret()
	if err != nil {
		return false, err
	}
	if environmentSecret != "" {
		log.Printf("WARNING: OPENPOST_JWT_SECRET %s, so anyone could sign in as any account. OpenPost generated a new secret in %s and ignores the environment value; everyone has to sign in again. Remove OPENPOST_JWT_SECRET from your configuration.",
			WeakSecretReason(environmentSecret), resolution.Path)
	}
	c.JWTSecret, stored.JWTSecret = generated, generated
	resolution.JWTSecret = SecretGenerated
	resolution.JWTSecretReplaced = true
	return true, nil
}

// warnIgnoredWeakSecret explains that a weak environment value lost to the
// generated value in the secrets file.
func warnIgnoredWeakSecret(name, value, path string) {
	if value != "" {
		log.Printf("WARNING: %s %s, so OpenPost ignores it and uses the generated value in %s. Remove %s from your configuration.",
			name, WeakSecretReason(value), path, name)
	}
}

// ReplaceEncryptionKey switches to a new encryption key. Media URLs that were
// signed with the old key by default are signed with the new one.
func (c *Config) ReplaceEncryptionKey(key string) {
	if c.MediaSigningKey == "" || c.MediaSigningKey == c.EncryptionKey {
		c.MediaSigningKey = key
	}
	c.EncryptionKey = key
}

// StoreNewEncryptionKey generates an encryption key and stores it in the
// secrets file under dataDir before any data is encrypted with it, so a crash
// can never lose the key that protects the data. It does not switch the
// configuration to the new key.
func StoreNewEncryptionKey(dataDir string) (string, error) {
	path := InstanceSecretsPath(dataDir)
	stored, err := readInstanceSecrets(path)
	if err != nil {
		return "", err
	}
	generated, err := generateSecret()
	if err != nil {
		return "", err
	}
	stored.EncryptionKey = generated
	if stored.CreatedAt.IsZero() {
		stored.CreatedAt = time.Now().UTC()
	}
	if err := writeInstanceSecrets(path, stored); err != nil {
		return "", err
	}
	return generated, nil
}

// EncryptionKeyFingerprint identifies an encryption key without revealing it.
func EncryptionKeyFingerprint(key string) string {
	sum := sha256.Sum256([]byte("openpost-encryption-key-fingerprint:v1:" + key))
	return hex.EncodeToString(sum[:])
}

func generateSecret() (string, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", fmt.Errorf("generate instance secret: %w", err)
	}
	return base64.RawURLEncoding.EncodeToString(raw), nil
}

func readInstanceSecrets(path string) (instanceSecretsFile, error) {
	var stored instanceSecretsFile
	raw, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return stored, nil
	}
	if err != nil {
		return stored, fmt.Errorf("read the instance secrets file %s: %w", path, err)
	}
	if err := json.Unmarshal(raw, &stored); err != nil {
		return stored, fmt.Errorf("the instance secrets file %s is not valid JSON; restore it from a backup: %w", path, err)
	}
	stored.JWTSecret = strings.TrimSpace(stored.JWTSecret)
	stored.EncryptionKey = strings.TrimSpace(stored.EncryptionKey)
	return stored, nil
}

// writeInstanceSecrets writes the file with mode 0600 in a 0700 folder. A new
// file is linked into place so a concurrent first start cannot replace it; the
// loser reads the winner's values on its next start and fails the key check
// instead of silently using a different key.
func writeInstanceSecrets(path string, stored instanceSecretsFile) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create the instance secrets folder %s: %w", dir, err)
	}
	encoded, err := json.MarshalIndent(stored, "", "  ") //nolint:gosec // This file is where they are kept.
	if err != nil {
		return err
	}
	temp, err := os.CreateTemp(dir, ".instance-*.json")
	if err != nil {
		return fmt.Errorf("write the instance secrets file: %w", err)
	}
	tempPath := temp.Name()
	defer func() { _ = os.Remove(tempPath) }()
	if err := temp.Chmod(0o600); err != nil {
		_ = temp.Close()
		return err
	}
	if _, err := temp.Write(append(encoded, '\n')); err != nil {
		_ = temp.Close()
		return err
	}
	if err := temp.Sync(); err != nil {
		_ = temp.Close()
		return err
	}
	if err := temp.Close(); err != nil {
		return err
	}
	if _, statErr := os.Stat(path); errors.Is(statErr, fs.ErrNotExist) {
		if err := os.Link(tempPath, path); err != nil {
			return fmt.Errorf("store the instance secrets file %s: %w", path, err)
		}
	} else if err := os.Rename(tempPath, path); err != nil {
		return fmt.Errorf("store the instance secrets file %s: %w", path, err)
	}
	if dirHandle, err := os.Open(dir); err == nil {
		_ = dirHandle.Sync()
		_ = dirHandle.Close()
	}
	return nil
}
