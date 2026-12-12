package publishingconnections

import (
	"context"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/config"
	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform/zernio"
	"github.com/openpost/backend/internal/services/account_saver"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

type Client interface {
	Profiles(context.Context, string) (zernio.Identity, []zernio.Profile, error)
	CreateProfile(context.Context, string, string, string) (zernio.Profile, error)
	StartConnection(context.Context, string, zernio.ConnectionInput) (zernio.Connection, error)
	GetConnection(context.Context, string, string) (zernio.Connection, error)
	ConnectedAccounts(context.Context, string, zernio.Connection) (zernio.Identity, []zernio.Destination, error)
}

type Service struct {
	ServerKey config.ZernioKey
	DB        *bun.DB
	Encryptor *crypto.TokenEncryptor
	Saver     *account_saver.AccountSaver
	Client    Client
}

type Settings struct {
	Platforms        []string `json:"platforms" nullable:"false"`
	EnabledPlatforms []string `json:"enabled_platforms" nullable:"false"`
	ProfileID        string   `json:"profile_id,omitempty"`
	ProfileName      string   `json:"profile_name,omitempty"`
	Configured       bool     `json:"configured"`
	ServerKey        bool     `json:"server_key"`
}

func (s Service) Settings(ctx context.Context, actor workspaceaccess.ActorFacts, workspace string) (Settings, error) {
	if err := AuthorizeManagement(ctx, s.DB, actor, workspace); err != nil {
		return Settings{}, err
	}
	c, err := load(ctx, s.DB, workspace)
	if err != nil {
		return Settings{}, err
	}
	return Settings{Platforms: zernio.ConnectionPlatforms(), EnabledPlatforms: append([]string{}, c.EnabledPlatforms...), ProfileID: c.ProfileID, ProfileName: c.ProfileName, Configured: c.configured(), ServerKey: s.ServerKey.ForWorkspace(workspace) != ""}, nil
}

func (c connection) configured() bool {
	return len(c.CredentialEncrypted) > 0 || c.ServerKeyFingerprint != ""
}

// ConnectionOptions is a local read. No configuration metadata or profile
// inventory is exposed to a member who only has permission to link accounts.
func (s Service) ConnectionOptions(ctx context.Context, actor workspaceaccess.ActorFacts, workspace string) ([]string, error) {
	if err := authorizeConnect(ctx, s.DB, actor, workspace); err != nil {
		if errors.Is(err, ErrLogin) {
			return nil, nil
		}
		return nil, err
	}
	c, err := load(ctx, s.DB, workspace)
	if err != nil {
		return nil, err
	}
	if c.ProfileID == "" || !c.configured() || !c.RevokedAt.IsZero() || (c.ServerKeyFingerprint != "" && (s.ServerKey.ForWorkspace(workspace) == "" || c.ServerKeyFingerprint != s.ServerKey.Fingerprint())) {
		return nil, nil
	}
	return c.EnabledPlatforms, nil
}

type configuration struct {
	before   connection
	identity zernio.Identity
	key      string
	profiles []zernio.Profile
}

func (s Service) Profiles(ctx context.Context, actor workspaceaccess.ActorFacts, workspace, key string) ([]zernio.Profile, error) {
	setup, err := s.prepare(ctx, actor, workspace, key)
	if err != nil {
		return nil, err
	}
	if err = AuthorizeManagement(ctx, s.DB, actor, workspace); err != nil {
		return nil, err
	}
	return setup.profiles, nil
}

func (s Service) configurationKey(c connection, workspace, key string) (string, error) {
	if configured := s.ServerKey.ForWorkspace(workspace); configured != "" {
		if key != "" {
			return "", ErrCredential
		}
		key = configured
	} else if key == "" {
		key, _ = s.key(c)
	}
	if s.Encryptor == nil || key == "" || strings.ContainsAny(key, " \t\r\n") {
		return "", ErrCredential
	}
	return key, nil
}

func (s Service) prepare(ctx context.Context, actor workspaceaccess.ActorFacts, workspace, key string) (configuration, error) {
	if err := AuthorizeManagement(ctx, s.DB, actor, workspace); err != nil {
		return configuration{}, err
	}
	c, err := load(ctx, s.DB, workspace)
	if err != nil {
		return configuration{}, err
	}
	key, err = s.configurationKey(c, workspace, key)
	if err != nil {
		return configuration{}, err
	}
	identity, profiles, err := s.Client.Profiles(ctx, key)
	if err != nil {
		return configuration{}, s.providerError(ctx, c, key, err)
	}
	if identity.UserID == "" || strings.Contains(identity.UserID, key) || strings.Contains(identity.WorkspaceID, key) {
		return configuration{}, ErrDiscovery
	}
	if c.ID != "" && !c.matches(identity) {
		return configuration{}, ErrConflict
	}
	for _, p := range profiles {
		if p.ID == "" || strings.Contains(p.ID, key) || strings.Contains(p.Name, key) {
			return configuration{}, ErrDiscovery
		}
	}
	return configuration{c, identity, key, profiles}, nil
}

func (c connection) matches(identity zernio.Identity) bool {
	return c.BackendUserID == identity.UserID && c.BackendWorkspaceID == identity.WorkspaceID
}

func (s Service) providerError(ctx context.Context, c connection, key string, err error) error {
	if errors.Is(err, zernio.ErrUnauthorized) && c.ID != "" {
		if saved, _ := s.key(c); saved == key {
			if e := organizationguard.WithWorkspace(ctx, s.DB, c.WorkspaceID, func(ctx context.Context, tx bun.IDB) error {
				if e := c.checkCurrent(ctx, tx, c.WorkspaceID); e != nil {
					return e
				}
				return revoke(ctx, tx, c.WorkspaceID, c.ID, false)
			}); e != nil {
				return e
			}
		}
	}
	if errors.Is(err, zernio.ErrForbidden) || errors.Is(err, zernio.ErrUnauthorized) {
		return ErrCredential
	}
	return ErrDiscovery
}

func (s Service) chooseProfile(ctx context.Context, workspace, id string, setup configuration) (zernio.Profile, error) {
	if setup.before.ProfileID != "" {
		if id != "" && id != setup.before.ProfileID {
			return zernio.Profile{}, ErrConflict
		}
		id = setup.before.ProfileID
	}
	if id != "" {
		for _, p := range setup.profiles {
			if p.ID == id {
				return p, nil
			}
		}
		return zernio.Profile{}, ErrSelection
	}
	// No admin labels, personal data or secrets are sent as the external ID.
	external := "openpost-" + workspace
	for _, p := range setup.profiles {
		if p.ExternalID == external {
			return p, nil
		}
	}
	p, err := s.Client.CreateProfile(ctx, setup.key, "OpenPost "+workspace, external)
	if err != nil {
		return zernio.Profile{}, s.providerError(ctx, setup.before, setup.key, err)
	}
	if p.ID == "" || strings.Contains(p.ID, setup.key) || strings.Contains(p.Name, setup.key) {
		return zernio.Profile{}, ErrDiscovery
	}
	return p, nil
}

// Only reductions are local. Revoking permission to start new logins must
// work even when the provider is offline or an existing account is unhealthy.
func (s Service) restrictNetworks(ctx context.Context, actor workspaceaccess.ActorFacts, workspace, profile string, networks []string) (bool, error) {
	var restricted bool
	err := organizationguard.WithWorkspace(ctx, s.DB, workspace, func(ctx context.Context, tx bun.IDB) error {
		if err := AuthorizeManagement(ctx, tx, actor, workspace); err != nil {
			return err
		}
		c, err := load(ctx, tx, workspace)
		if err != nil {
			return err
		}
		if c.ProfileID == "" || (profile != "" && c.ProfileID != profile) || len(networks) >= len(c.EnabledPlatforms) {
			return nil
		}
		for _, n := range networks {
			if !slices.Contains(c.EnabledPlatforms, n) {
				return nil
			}
		}
		c.EnabledPlatforms = append([]string{}, networks...)
		c.Generation++
		_, err = tx.NewUpdate().Model(&c).Column("enabled_platforms", "generation").WherePK().Exec(ctx)
		restricted = err == nil
		return err
	})
	return restricted, err
}

func validNetworks(networks []string) bool {
	allowed := zernio.ConnectionPlatforms()
	for i, n := range networks {
		if !slices.Contains(allowed, n) || slices.Contains(networks[:i], n) {
			return false
		}
	}
	return true
}

func (s Service) Configure(ctx context.Context, actor workspaceaccess.ActorFacts, workspace, key, profile string, networks []string) error {
	if !validNetworks(networks) {
		return ErrSelection
	}
	if key == "" {
		if done, err := s.restrictNetworks(ctx, actor, workspace, profile, networks); err != nil || done {
			return err
		}
	}
	setup, err := s.prepare(ctx, actor, workspace, key)
	if err != nil {
		return err
	}
	chosen, err := s.chooseProfile(ctx, workspace, profile, setup)
	if err != nil {
		return err
	}
	verified, err := s.verifyBoundAccounts(ctx, setup)
	if err != nil {
		return err
	}
	return s.DB.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockWorkspace(ctx, tx, workspace); err != nil {
			return err
		}
		if err := AuthorizeManagement(ctx, tx, actor, workspace); err != nil {
			return err
		}
		if err := setup.before.checkCurrent(ctx, tx, workspace); err != nil {
			return err
		}
		if err := checkProfileOwnership(ctx, tx, workspace, chosen.ID); err != nil {
			return err
		}
		c := setup.before
		if c.ID == "" {
			c = connection{ID: uuid.NewString(), WorkspaceID: workspace, Backend: backend, BackendUserID: setup.identity.UserID, BackendWorkspaceID: setup.identity.WorkspaceID}
		}
		c.ProfileID, c.ProfileName = chosen.ID, chosen.Name
		c.EnabledPlatforms = append([]string{}, networks...)
		if err := s.store(ctx, tx, c, setup.key); err != nil {
			return err
		}
		return c.refreshBound(ctx, tx, verified, setup.key)
	})
}

// An older connection may have bound accounts before profile_id existed.
// Their immutable identities reserve that profile even after disconnect.
func checkProfileOwnership(ctx context.Context, tx bun.Tx, workspace, profile string) error {
	conflict, err := tx.NewSelect().Model((*models.SocialAccount)(nil)).
		Where("publishing_backend = ?", backend).
		Where(`(workspace_id = ? AND capability_state_json->>'zernio_profile_id' IS DISTINCT FROM ?)
            OR (workspace_id <> ? AND capability_state_json->>'zernio_profile_id' = ?)`, workspace, profile, workspace, profile).Exists(ctx)
	if err != nil {
		return err
	}
	if conflict {
		return ErrConflict
	}
	return nil
}

func (s Service) store(ctx context.Context, tx bun.Tx, c connection, key string) error {
	if s.ServerKey.ForWorkspace(c.WorkspaceID) != "" {
		c.ServerKeyFingerprint = s.ServerKey.Fingerprint()
		c.CredentialEncrypted = nil
	} else {
		encrypted, err := s.Encryptor.Encrypt(key)
		if err != nil {
			return ErrCredential
		}
		c.CredentialEncrypted = encrypted
		c.ServerKeyFingerprint = ""
	}
	c.RevokedAt = time.Time{}
	c.Generation++
	_, err := tx.NewInsert().Model(&c).On("CONFLICT (id) DO UPDATE").
		Set("credential_encrypted = EXCLUDED.credential_encrypted").Set("server_key_fingerprint = EXCLUDED.server_key_fingerprint").
		Set("profile_id = EXCLUDED.profile_id").Set("profile_name = EXCLUDED.profile_name").
		Set("generation = EXCLUDED.generation").Set("enabled_platforms = EXCLUDED.enabled_platforms").Set("revoked_at = NULL").Exec(ctx)
	if database.IsUniqueViolation(err) {
		return ErrConflict
	}
	return err
}

// Rotation verifies the exact accounts already bound here. It never grants
// access to unrelated accounts which happen to be visible to the key.
func (s Service) verifyBoundAccounts(ctx context.Context, setup configuration) ([]zernio.Destination, error) {
	c := setup.before
	if c.ID == "" {
		return nil, nil
	}
	var accounts []models.SocialAccount
	if err := s.DB.NewSelect().Model(&accounts).Where("workspace_id=? AND publishing_connection_id=? AND is_active", c.WorkspaceID, c.ID).Scan(ctx); err != nil {
		return nil, err
	}
	var result []zernio.Destination
	for _, a := range accounts {
		profile, err := accountProfile(a)
		if err != nil {
			return nil, err
		}
		req := zernio.Connection{Status: "connected", ProfileID: profile, Platform: a.Platform, AccountIDs: []string{a.BackendAccountID}}
		identity, found, err := s.Client.ConnectedAccounts(ctx, setup.key, req)
		if err != nil {
			return nil, s.providerError(ctx, c, setup.key, err)
		}
		if !c.matches(identity) || len(found) != 1 || found[0].ID != a.BackendAccountID {
			return nil, ErrConflict
		}
		result = append(result, found[0])
	}
	return result, nil
}
