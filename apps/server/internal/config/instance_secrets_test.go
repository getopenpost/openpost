package config

import (
	"encoding/json"
	"errors"
	"os"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestGeneratedSecretsPersistAcrossRestarts(t *testing.T) {
	dataDir := t.TempDir()
	t.Setenv("OPENPOST_JWT_SECRET", "")
	t.Setenv("OPENPOST_ENCRYPTION_KEY", "")

	first := Load()
	resolution, err := first.ResolveInstanceSecrets(dataDir, nil)
	require.NoError(t, err)
	require.Equal(t, SecretGenerated, resolution.JWTSecret)
	require.Equal(t, SecretGenerated, resolution.EncryptionKey)
	require.GreaterOrEqual(t, len(first.JWTSecret), minSecretLength)
	require.GreaterOrEqual(t, len(first.EncryptionKey), minSecretLength)
	require.NotEqual(t, first.JWTSecret, first.EncryptionKey)
	require.Equal(t, first.EncryptionKey, first.MediaSigningKey, "media URLs are signed with the encryption key by default")

	info, err := os.Stat(InstanceSecretsPath(dataDir))
	require.NoError(t, err)
	require.Equal(t, os.FileMode(0o600), info.Mode().Perm())
	var stored map[string]string
	raw, err := os.ReadFile(InstanceSecretsPath(dataDir))
	require.NoError(t, err)
	require.NoError(t, json.Unmarshal(raw, &stored))
	require.Equal(t, first.JWTSecret, stored["jwt_secret"])
	require.Equal(t, first.EncryptionKey, stored["encryption_key"])

	second := Load()
	resolution, err = second.ResolveInstanceSecrets(dataDir, func() error {
		t.Fatal("a stored key must not be regenerated")
		return nil
	})
	require.NoError(t, err)
	require.Equal(t, SecretFromFile, resolution.JWTSecret)
	require.Equal(t, SecretFromFile, resolution.EncryptionKey)
	require.Equal(t, first.JWTSecret, second.JWTSecret)
	require.Equal(t, first.EncryptionKey, second.EncryptionKey)
}

func TestEnvironmentSecretsWinWithoutRewritingTheGeneratedFile(t *testing.T) {
	dataDir := t.TempDir()
	_, err := Load().ResolveInstanceSecrets(dataDir, nil)
	require.NoError(t, err)
	before, err := os.ReadFile(InstanceSecretsPath(dataDir))
	require.NoError(t, err)

	t.Setenv("OPENPOST_JWT_SECRET", "3daf47b368ac4e64b2791a807b32fc05")
	t.Setenv("OPENPOST_ENCRYPTION_KEY", "b8d7b76210b84570bfa504515e240f66")
	cfg := Load()
	resolution, err := cfg.ResolveInstanceSecrets(dataDir, nil)
	require.NoError(t, err)
	require.Equal(t, SecretFromEnvironment, resolution.JWTSecret)
	require.Equal(t, SecretFromEnvironment, resolution.EncryptionKey)
	require.Equal(t, "3daf47b368ac4e64b2791a807b32fc05", cfg.JWTSecret)
	require.Equal(t, "b8d7b76210b84570bfa504515e240f66", cfg.EncryptionKey)

	after, err := os.ReadFile(InstanceSecretsPath(dataDir))
	require.NoError(t, err)
	require.Equal(t, before, after)
}

func TestEnvironmentSecretsOnlyGenerateWhatIsMissing(t *testing.T) {
	dataDir := t.TempDir()
	t.Setenv("OPENPOST_ENCRYPTION_KEY", "b8d7b76210b84570bfa504515e240f66")
	cfg := Load()
	resolution, err := cfg.ResolveInstanceSecrets(dataDir, func() error {
		t.Fatal("an explicit encryption key must not trigger key generation")
		return nil
	})
	require.NoError(t, err)
	require.Equal(t, SecretFromEnvironment, resolution.EncryptionKey)
	require.Equal(t, SecretGenerated, resolution.JWTSecret)

	raw, err := os.ReadFile(InstanceSecretsPath(dataDir))
	require.NoError(t, err)
	require.NotContains(t, string(raw), "b8d7b76210b84570bfa504515e240f66", "environment secrets are never copied to disk")
}

func TestRefusedKeyGenerationWritesNothing(t *testing.T) {
	dataDir := t.TempDir()
	refusal := errors.New("encrypted data exists")
	_, err := Load().ResolveInstanceSecrets(dataDir, func() error { return refusal })
	require.ErrorIs(t, err, refusal)
	_, statErr := os.Stat(InstanceSecretsPath(dataDir))
	require.ErrorIs(t, statErr, os.ErrNotExist)
}

func TestExplicitSecretsAreStillValidated(t *testing.T) {
	t.Setenv("OPENPOST_JWT_SECRET", "too-short")
	_, err := Load().ResolveInstanceSecrets(t.TempDir(), nil)
	require.ErrorContains(t, err, "OPENPOST_JWT_SECRET must be at least 32 characters")
	require.ErrorContains(t, Load().ValidateConfiguredSecrets(), "OPENPOST_JWT_SECRET must be at least 32 characters")

	t.Setenv("OPENPOST_JWT_SECRET", "")
	require.NoError(t, Load().ValidateConfiguredSecrets(), "self-hosted instances generate unset secrets")
}

func TestHostedNeverGeneratesSecrets(t *testing.T) {
	dataDir := t.TempDir()
	t.Setenv("OPENPOST_EDITION", EditionCloud)
	_, err := Load().ResolveInstanceSecrets(dataDir, nil)
	require.ErrorContains(t, err, "is required")
	_, statErr := os.Stat(InstanceSecretsPath(dataDir))
	require.ErrorIs(t, statErr, os.ErrNotExist)
}

func TestRegistrationClosesAfterTheFirstAccountUnlessExplicitlyOpen(t *testing.T) {
	cfg := Load()
	require.True(t, cfg.DisableRegistrations)
	require.True(t, cfg.RegistrationsClosedByDefault())

	t.Setenv("OPENPOST_DISABLE_REGISTRATIONS", "")
	require.True(t, Load().DisableRegistrations, "an empty value counts as unset")

	t.Setenv("OPENPOST_DISABLE_REGISTRATIONS", "false")
	require.False(t, Load().DisableRegistrations)

	t.Setenv("OPENPOST_DISABLE_REGISTRATIONS", "true")
	cfg = Load()
	require.True(t, cfg.DisableRegistrations)
	require.False(t, cfg.RegistrationsClosedByDefault())

	t.Setenv("OPENPOST_DISABLE_REGISTRATIONS", "")
	cfg = Load()
	require.NoError(t, cfg.ApplyManagedValue("OPENPOST_DISABLE_REGISTRATIONS", "true"))
	require.False(t, cfg.RegistrationsClosedByDefault(), "a value saved in Settings is explicit")

	t.Setenv("OPENPOST_EDITION", EditionCloud)
	require.False(t, Load().DisableRegistrations, "Hosted admission is governed by the waitlist")
}

func TestPublicAndMediaURLsDeriveFromTheAppURL(t *testing.T) {
	t.Setenv("OPENPOST_APP_URL", "https://post.example.com/")
	t.Setenv("OPENPOST_PUBLIC_URL", "")
	t.Setenv("OPENPOST_MEDIA_URL", "")
	cfg := Load()
	require.Equal(t, "https://post.example.com", cfg.PublicURL)
	require.Equal(t, "https://post.example.com/media", cfg.MediaURL)
	require.Equal(t, "post.example.com", cfg.WebAuthnRPID)

	t.Setenv("OPENPOST_PUBLIC_URL", "https://public.example.com")
	cfg = Load()
	require.Equal(t, "https://public.example.com", cfg.PublicURL)
	require.Equal(t, "https://public.example.com/media", cfg.MediaURL)

	t.Setenv("OPENPOST_MEDIA_URL", "https://cdn.example.com/files/")
	require.Equal(t, "https://cdn.example.com/files", Load().MediaURL)
}
