package publishingconnections

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/config"
	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/zernio"
	"github.com/openpost/backend/internal/services/account_saver"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/ratelimit"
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
	// LinkLimiter counts what connection links may ask of the provider. A
	// service without one refuses them.
	LinkLimiter *ratelimit.Limiter
}

type Settings struct {
	Platforms               []string `json:"platforms" nullable:"false"`
	EnabledPlatforms        []string `json:"enabled_platforms" nullable:"false"`
	ProfileID               string   `json:"profile_id,omitempty"`
	ProfileName             string   `json:"profile_name,omitempty"`
	ExistingProfileRequired bool     `json:"existing_profile_required,omitempty" doc:"Choose one of the workspace's previously connected profiles before enabling sign-in."`
	Configured              bool     `json:"configured"`
	ServerKey               bool     `json:"server_key"`
}

func (s Service) Settings(ctx context.Context, actor workspaceaccess.ActorFacts, workspace string) (Settings, error) {
	if err := AuthorizeManagement(ctx, s.DB, actor, workspace); err != nil {
		return Settings{}, err
	}
	c, err := load(ctx, s.DB, workspace)
	if err != nil {
		return Settings{}, err
	}
	ids, err := c.loginProfiles(ctx, s.DB)
	if err != nil {
		return Settings{}, err
	}
	if len(ids) == 1 {
		c.ProfileID = ids[0]
	}
	configured, err := Configured(ctx, s.DB, workspace)
	if err != nil {
		return Settings{}, err
	}
	return Settings{
		Platforms:        zernio.ConnectionPlatforms(),
		EnabledPlatforms: append([]string{}, c.EnabledPlatforms...),
		ProfileID:        c.ProfileID, ProfileName: c.ProfileName,
		ExistingProfileRequired: len(ids) > 1,
		Configured:              configured, ServerKey: s.ServerKey.ForWorkspace(workspace) != "",
	}, nil
}

// Before workspace sign-in, a single import could bind several profiles.
// An admin can switch sign-in only among those existing reservations.
func (c connection) loginProfiles(ctx context.Context, db bun.IDB) ([]string, error) {
	if c.ID == "" {
		return nil, nil
	}
	var ids []string
	err := db.NewSelect().Model((*models.SocialAccount)(nil)).
		ColumnExpr("DISTINCT backend_profile_id").
		Where("workspace_id = ? AND publishing_connection_id = ?", c.WorkspaceID, c.ID).
		Where("backend_profile_id <> ''").Scan(ctx, &ids)
	if c.ProfileID != "" && !slices.Contains(ids, c.ProfileID) {
		ids = append(ids, c.ProfileID)
	}
	return ids, err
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
	var enabled []string
	if s.ServerKey.InstanceAPIKey != "" {
		enabled = slices.Clone(s.ServerKey.InstancePlatforms)
	}
	if s.ServerKey.Hosted {
		return enabled, nil
	}
	c, err := load(ctx, s.DB, workspace)
	if err != nil {
		return nil, err
	}
	if c.ProfileID == "" || !c.configured() || !c.RevokedAt.IsZero() || (c.ServerKeyFingerprint != "" && (s.ServerKey.ForWorkspace(workspace) == "" || c.ServerKeyFingerprint != s.ServerKey.Fingerprint())) {
		return enabled, nil
	}
	for _, n := range c.EnabledPlatforms {
		if !slices.Contains(enabled, n) {
			enabled = append(enabled, n)
		}
	}
	return enabled, nil
}

type configuration struct {
	before   connection
	identity zernio.Identity
	key      string
	profiles []zernio.Profile
	loginIDs []string
}

func (s Service) Profiles(ctx context.Context, actor workspaceaccess.ActorFacts, workspace, key string) ([]zernio.Profile, error) {
	setup, err := s.prepare(ctx, actor, workspace, key)
	if err != nil {
		return nil, err
	}
	if len(setup.loginIDs) == 0 {
		return setup.profiles, nil
	}
	var profiles []zernio.Profile
	for _, p := range setup.profiles {
		if slices.Contains(setup.loginIDs, p.ID) {
			profiles = append(profiles, p)
		}
	}
	// An empty list offers profile creation, which is invalid for a reservation.
	if len(profiles) == 0 {
		return nil, ErrConflict
	}
	return profiles, nil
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
	if s.Encryptor == nil || key == "" || key == s.ServerKey.InstanceAPIKey || strings.ContainsAny(key, " \t\r\n") {
		return "", ErrCredential
	}
	return key, nil
}

func (s Service) prepare(ctx context.Context, actor workspaceaccess.ActorFacts, workspace, key string) (configuration, error) {
	if err := AuthorizeManagement(ctx, s.DB, actor, workspace); err != nil {
		return configuration{}, err
	}
	if s.ServerKey.Hosted {
		return configuration{}, ErrHosted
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
	if err := c.validateDiscovery(key, identity, profiles); err != nil {
		return configuration{}, err
	}
	ids, err := c.loginProfiles(ctx, s.DB)
	if err != nil {
		return configuration{}, err
	}
	// Discovery may outlive the admin grant. Recheck before returning the
	// inventory or making any further provider calls, including creation.
	if err := AuthorizeManagement(ctx, s.DB, actor, workspace); err != nil {
		return configuration{}, err
	}
	// A separate workspace credential may belong to the same remote team.
	// Keep instance-created profiles out of both discovery and manual selection.
	profiles = slices.DeleteFunc(slices.Clone(profiles), func(p zernio.Profile) bool {
		return strings.HasPrefix(p.ExternalID, instanceProfilePrefix)
	})
	return configuration{before: c, identity: identity, key: key, profiles: profiles, loginIDs: ids}, nil
}

func (c connection) validateDiscovery(key string, identity zernio.Identity, profiles []zernio.Profile) error {
	if identity.UserID == "" || strings.Contains(identity.UserID, key) || strings.Contains(identity.WorkspaceID, key) {
		return ErrDiscovery
	}
	if c.ID != "" && !c.matches(identity) {
		return ErrConflict
	}
	for _, p := range profiles {
		if p.ID == "" || strings.Contains(p.ID, key) || strings.Contains(p.Name, key) {
			return ErrDiscovery
		}
	}
	return nil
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
	shared := key != "" && key == s.ServerKey.InstanceAPIKey
	if errors.Is(err, zernio.ErrForbidden) || errors.Is(err, zernio.ErrUnauthorized) {
		if shared {
			return ErrServerKey
		}
		return ErrCredential
	}
	// Say how the request failed without forwarding what Zernio wrote.
	var upstream *platform.HTTPError
	if errors.As(err, &upstream) {
		if shared && (upstream.StatusCode == http.StatusPaymentRequired || upstream.StatusCode == http.StatusNotFound) {
			return ErrServerKey
		}
		return errors.Join(ErrDiscovery, &platform.HTTPError{StatusCode: upstream.StatusCode, RetryAfter: upstream.RetryAfter})
	}
	var transport *platform.TransportError
	if errors.As(err, &transport) {
		return errors.Join(ErrDiscovery, transport)
	}
	return ErrDiscovery
}

func (s Service) chooseProfile(ctx context.Context, workspace, id string, setup configuration) (zernio.Profile, error) {
	if id == "" {
		id = setup.before.ProfileID
	}
	if id == "" && len(setup.loginIDs) == 1 {
		id = setup.loginIDs[0]
	}
	if len(setup.loginIDs) > 0 && !slices.Contains(setup.loginIDs, id) {
		return zernio.Profile{}, ErrConflict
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
		// An empty form key also selects a newly installed or rotated server
		// key. Verify it against every active account before saving either change.
		if s.ServerKey.ForWorkspace(workspace) != "" && c.ServerKeyFingerprint != s.ServerKey.Fingerprint() {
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
	verified, err := s.verifyBoundAccounts(ctx, setup)
	if err != nil {
		return err
	}
	chosen, err := s.chooseProfile(ctx, workspace, profile, setup)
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
		if err := checkProfileOwnership(ctx, tx, setup.before.ID, chosen.ID, verified); err != nil {
			return err
		}
		c := setup.before
		if c.ID == "" {
			c = connection{ID: uuid.NewString(), WorkspaceID: workspace, Backend: backend, BackendUserID: setup.identity.UserID, BackendWorkspaceID: setup.identity.WorkspaceID}
		}
		c.ProfileID, c.ProfileName = chosen.ID, chosen.Name
		c.EnabledPlatforms = append([]string{}, networks...)
		if err := s.store(ctx, tx, &c, setup.key); err != nil {
			return err
		}
		return c.refreshBound(ctx, tx, verified, setup.key)
	})
}

// The unique index reserves the login profile. Check historical bindings too,
// including accounts outside the chosen profile and disconnected accounts.
func checkProfileOwnership(ctx context.Context, tx bun.Tx, binding, profile string, verified []zernio.Destination) error {
	ids := []string{profile}
	for _, d := range verified {
		if !slices.Contains(ids, d.ProfileID) {
			ids = append(ids, d.ProfileID)
		}
	}
	conflict, err := tx.NewSelect().Model((*models.SocialAccount)(nil)).
		Where("publishing_backend = ? AND publishing_connection_id <> ?", backend, binding).
		Where("backend_profile_id IN (?)", bun.List(ids)).Exists(ctx)
	if err != nil {
		return err
	}
	if conflict {
		return ErrConflict
	}
	return nil
}

func (s Service) store(ctx context.Context, tx bun.Tx, c *connection, key string) error {
	switch {
	case c.InstanceManaged:
		c.ServerKeyFingerprint = s.ServerKey.InstanceFingerprint()
		c.CredentialEncrypted = nil
	case s.ServerKey.ForWorkspace(c.WorkspaceID) != "":
		c.ServerKeyFingerprint = s.ServerKey.Fingerprint()
		c.CredentialEncrypted = nil
	default:
		encrypted, err := s.Encryptor.Encrypt(key)
		if err != nil {
			return ErrCredential
		}
		c.CredentialEncrypted = encrypted
		c.ServerKeyFingerprint = ""
	}
	c.RevokedAt = time.Time{}
	c.Generation++
	_, err := tx.NewInsert().Model(c).On("CONFLICT (id) DO UPDATE").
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
		profile := a.BackendProfileID
		if profile == "" {
			return nil, ErrConflict
		}
		if !slices.ContainsFunc(setup.profiles, func(p zernio.Profile) bool { return p.ID == profile }) {
			return nil, ErrConflict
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
