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
}

// ResolveInstanceSecrets fills JWTSecret and EncryptionKey. Environment values
// always win. On self-hosted instances a missing value is read from the
// secrets file under dataDir, or generated and stored there on first start.
// beforeGeneratingKey runs before a new encryption key is generated and can
// refuse, for example when the database already holds encrypted data. Hosted
// instances never generate secrets.
func (c *Config) ResolveInstanceSecrets(dataDir string, beforeGeneratingKey func() error) (SecretResolution, error) {
	resolution := SecretResolution{JWTSecret: SecretFromEnvironment, EncryptionKey: SecretFromEnvironment}
	if c.Edition == EditionCloud {
		// Hosted keeps its existing contract: both secrets come from the
		// deployment. Only refuse to run without them.
		for name, value := range map[string]string{"OPENPOST_JWT_SECRET": c.JWTSecret, "OPENPOST_ENCRYPTION_KEY": c.EncryptionKey} {
			if value == "" {
				return resolution, fmt.Errorf("FATAL: %s is required", name)
			}
		}
		return resolution, nil
	}
	resolution.Path = InstanceSecretsPath(dataDir)
	stored, err := readInstanceSecrets(resolution.Path)
	if err != nil {
		return resolution, err
	}
	changed := false
	resolve := func(name string, value *string, storedValue *string, source *SecretSource, guard func() error) error {
		switch {
		case *value != "":
			if *storedValue != "" && *storedValue != *value {
				log.Printf("WARNING: %s is set and differs from the generated value in %s; using the environment value and leaving the file unchanged", name, resolution.Path)
			}
		case *storedValue != "":
			*value = *storedValue
			*source = SecretFromFile
		default:
			if guard != nil {
				if err := guard(); err != nil {
					return err
				}
			}
			generated, err := generateSecret()
			if err != nil {
				return err
			}
			*value, *storedValue = generated, generated
			*source = SecretGenerated
			changed = true
		}
		return nil
	}
	if err := resolve("OPENPOST_ENCRYPTION_KEY", &c.EncryptionKey, &stored.EncryptionKey, &resolution.EncryptionKey, beforeGeneratingKey); err != nil {
		return resolution, err
	}
	if err := resolve("OPENPOST_JWT_SECRET", &c.JWTSecret, &stored.JWTSecret, &resolution.JWTSecret, nil); err != nil {
		return resolution, err
	}
	if changed {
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
	return resolution, validateBootstrapSecrets(c.JWTSecret, c.EncryptionKey)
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
	encoded, err := json.MarshalIndent(stored, "", "  ")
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
