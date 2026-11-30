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
	resolution, err = second.ResolveInstanceSecrets(dataDir, func() (bool, error) {
		t.Fatal("a stored key must not be regenerated")
		return false, nil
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
	resolution, err := cfg.ResolveInstanceSecrets(dataDir, func() (bool, error) {
		t.Fatal("an explicit encryption key must not trigger key generation")
		return false, nil
	})
	require.NoError(t, err)
	require.Equal(t, SecretFromEnvironment, resolution.EncryptionKey)
	require.Equal(t, SecretGenerated, resolution.JWTSecret)

	raw, err := os.ReadFile(InstanceSecretsPath(dataDir))
	require.NoError(t, err)
	require.NotContains(t, string(raw), "b8d7b76210b84570bfa504515e240f66", "environment secrets are never copied to disk")
}

func TestAFailedEncryptedDataCheckWritesNothing(t *testing.T) {
	dataDir := t.TempDir()
	failure := errors.New("database unavailable")
	_, err := Load().ResolveInstanceSecrets(dataDir, func() (bool, error) { return false, failure })
	require.ErrorIs(t, err, failure)
	_, statErr := os.Stat(InstanceSecretsPath(dataDir))
	require.ErrorIs(t, statErr, os.ErrNotExist)
}

func TestEncryptedDataKeepsTheWeakKeyForRecovery(t *testing.T) {
	dataDir := t.TempDir()
	t.Setenv("OPENPOST_ENCRYPTION_KEY", "change-this-encryption-key-32chars")
	cfg := Load()
	resolution, err := cfg.ResolveInstanceSecrets(dataDir, func() (bool, error) { return true, nil })
	require.NoError(t, err)
	require.True(t, resolution.RecoverEncryptionKey)
	require.Equal(t, "change-this-encryption-key-32chars", resolution.WeakEncryptionKey)
	require.Equal(t, "change-this-encryption-key-32chars", cfg.EncryptionKey, "start-up reads the data with it before replacing it")
	var stored map[string]string
	raw, err := os.ReadFile(InstanceSecretsPath(dataDir))
	require.NoError(t, err)
	require.NoError(t, json.Unmarshal(raw, &stored))
	require.NotContains(t, stored, "encryption_key")
}

func TestWeakSecretsAreRecognized(t *testing.T) {
	for _, value := range []string{
		"",
		"too-short",
		"change-this-jwt-secret-min-32-chars",
		"REPLACE-WITH-GENERATED-ENCRYPTION-KEY",
		"YOUR_GENERATED_ENCRYPTION_KEY",
		"replace-with-a-random-secret-at-least-32-characters-long",
		"qJpqQkoqvIGMg+54N8mTBGAMkkmzf6RIiX14/ehY9b8=",
		"Zq3+HHO6+8hYt4mFhvO7TYgq1UIaGASgqoj0pouz268=",
	} {
		require.NotEmpty(t, WeakSecretReason(value), "%q", value)
	}
	require.Empty(t, WeakSecretReason("b8d7b76210b84570bfa504515e240f66"))
}

func TestWeakSelfHostedSecretsAreReplacedButCheckConfigStillReportsThem(t *testing.T) {
	dataDir := t.TempDir()
	t.Setenv("OPENPOST_JWT_SECRET", "too-short")
	cfg := Load()
	resolution, err := cfg.ResolveInstanceSecrets(dataDir, nil)
	require.NoError(t, err)
	require.True(t, resolution.JWTSecretReplaced)
	require.Empty(t, WeakSecretReason(cfg.JWTSecret))
	require.ErrorContains(t, Load().ValidateConfiguredSecrets(), "OPENPOST_JWT_SECRET is shorter than 32 characters")

	t.Setenv("OPENPOST_JWT_SECRET", "")
	require.NoError(t, Load().ValidateConfiguredSecrets(), "self-hosted instances generate unset secrets")
}

func TestHostedNeverGeneratesSecrets(t *testing.T) {
	dataDir := t.TempDir()
	t.Setenv("OPENPOST_EDITION", EditionCloud)
	_, err := Load().ResolveInstanceSecrets(dataDir, nil)
	require.ErrorContains(t, err, "is not set")
	_, statErr := os.Stat(InstanceSecretsPath(dataDir))
	require.ErrorIs(t, statErr, os.ErrNotExist)
}

func TestHostedRefusesWeakSecrets(t *testing.T) {
	t.Setenv("OPENPOST_EDITION", EditionCloud)
	t.Setenv("OPENPOST_JWT_SECRET", "3daf47b368ac4e64b2791a807b32fc05")
	for _, weak := range []string{"too-short", "change-this-encryption-key-32chars", "Zq3+HHO6+8hYt4mFhvO7TYgq1UIaGASgqoj0pouz268="} {
		t.Setenv("OPENPOST_ENCRYPTION_KEY", weak)
		_, err := Load().ResolveInstanceSecrets(t.TempDir(), nil)
		require.ErrorContains(t, err, "FATAL: OPENPOST_ENCRYPTION_KEY", "%q", weak)
	}
}

func TestProxyAuthSecretRejectsPublishedExamples(t *testing.T) {
	t.Setenv("OPENPOST_PROXY_AUTH_SECRET", "change-this-proxy-secret-at-least-32-chars")
	require.ErrorContains(t, Load().validateProxyAuthentication(), "OPENPOST_PROXY_AUTH_SECRET is a published example value")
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
