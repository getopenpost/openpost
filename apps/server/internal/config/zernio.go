package config

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"slices"
	"strings"

	"github.com/openpost/backend/internal/platform/zernio"
)

// ZernioKey keeps the original single-workspace key independent of the
// instance key. Only instance-managed connections can use the latter.
type ZernioKey struct {
	WorkspaceID       string
	APIKey            string `json:"-"`
	InstanceAPIKey    string `json:"-"`
	InstancePlatforms []string
	// Hosted operates the Zernio account itself, so workspaces cannot bring one.
	Hosted bool
	// Refused hears that Zernio no longer accepts one of these keys.
	Refused func() `json:"-"`
}

// Client watches the server's own keys. A key a workspace brought is for that
// workspace to replace.
func (k ZernioKey) Client() *zernio.Client {
	return zernio.New().OnRejected(k.rejected)
}

func (k ZernioKey) rejected(key string) {
	if k.Refused != nil && (key == k.InstanceAPIKey || key == k.APIKey) {
		k.Refused()
	}
}

func (k ZernioKey) validate() error {
	if (k.WorkspaceID == "") != (k.APIKey == "") || strings.ContainsAny(k.APIKey, " \t\n\r") || len(k.APIKey) > 4096 {
		return errors.New("set OPENPOST_ZERNIO_WORKSPACE_ID and a valid OPENPOST_ZERNIO_API_KEY together")
	}
	if (len(k.InstancePlatforms) > 0 && k.InstanceAPIKey == "") || strings.ContainsAny(k.InstanceAPIKey, " \t\n\r") || len(k.InstanceAPIKey) > 4096 {
		return errors.New("set a valid OPENPOST_ZERNIO_INSTANCE_API_KEY before enabling networks")
	}
	if k.InstanceAPIKey != "" && k.InstanceAPIKey == k.APIKey {
		return errors.New("use a dedicated OPENPOST_ZERNIO_INSTANCE_API_KEY separate from OPENPOST_ZERNIO_API_KEY")
	}
	supported := zernio.ConnectionPlatforms()
	for _, network := range k.InstancePlatforms {
		if !slices.Contains(supported, network) {
			return errors.New("OPENPOST_ZERNIO_INSTANCE_PLATFORMS supports only " + strings.Join(supported, ", "))
		}
	}
	return nil
}

func (k ZernioKey) InstanceEnabled(network string) bool {
	return k.InstanceAPIKey != "" && slices.Contains(k.InstancePlatforms, network)
}

// Changing the networks offered for sign-in must not interrupt delivery.
func (k ZernioKey) InstanceFingerprint() string {
	if k.InstanceAPIKey == "" {
		return ""
	}
	mac := hmac.New(sha256.New, []byte(k.InstanceAPIKey))
	mac.Write([]byte("openpost:zernio:instance"))
	return hex.EncodeToString(mac.Sum(nil))
}

func (k ZernioKey) ForWorkspace(id string) string {
	if id == "" || id != k.WorkspaceID {
		return ""
	}
	return k.APIKey
}

// A server credential stays in the server configuration. Persist only a
// fingerprint of the last verified binding, so a changed key cannot inherit
// scheduled posts until its accessible destinations are verified again.
func (k ZernioKey) Fingerprint() string {
	if k.ForWorkspace(k.WorkspaceID) == "" {
		return ""
	}
	mac := hmac.New(sha256.New, []byte(k.APIKey))
	mac.Write([]byte("openpost:zernio:workspace\x00" + k.WorkspaceID))
	return hex.EncodeToString(mac.Sum(nil))
}
