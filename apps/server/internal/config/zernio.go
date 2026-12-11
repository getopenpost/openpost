package config

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strings"
)

// ZernioKey gives a server credential exactly one OpenPost workspace. It
// never acts as a global fallback for other workspaces or native accounts.
type ZernioKey struct {
	WorkspaceID string
	APIKey      string `json:"-"`
}

func (k ZernioKey) validate() error {
	if (k.WorkspaceID == "") != (k.APIKey == "") || strings.ContainsAny(k.APIKey, " \t\n\r") || len(k.APIKey) > 4096 {
		return errors.New("set OPENPOST_ZERNIO_WORKSPACE_ID and a valid OPENPOST_ZERNIO_API_KEY together")
	}
	return nil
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
	digest := sha256.Sum256([]byte(k.WorkspaceID + "\x00" + k.APIKey))
	return hex.EncodeToString(digest[:])
}
