package publishingconnections

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/config"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform/zernio"
	"github.com/openpost/backend/internal/services/account_saver"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

type Discoverer interface {
	Discover(context.Context, string) (zernio.Identity, []zernio.Destination, error)
}

type Service struct {
	ServerKey config.ZernioKey
	DB        *bun.DB
	Encryptor *crypto.TokenEncryptor
	Saver     *account_saver.AccountSaver
	Client    Discoverer
}

type Account struct {
	Platform        string `json:"platform"`
	ID              string `json:"id"`
	Username        string `json:"username"`
	Connected       bool   `json:"connected"`
	SocialAccountID string `json:"social_account_id,omitempty"`
}

var ErrDiscovery = errors.New("could not load accounts from Zernio")

func (s Service) Discover(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, key string) ([]Account, error) {
	return s.sync(ctx, actor, workspaceID, key, nil)
}

func (s Service) Import(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, key string, ids []string) ([]Account, error) {
	if len(ids) == 0 {
		return nil, ErrSelection
	}
	return s.sync(ctx, actor, workspaceID, key, ids)
}

type discovery struct {
	before       connection
	identity     zernio.Identity
	destinations []zernio.Destination
	key          string
	usingSaved   bool
}

// Discovery always runs outside the transaction, even for import. Fence its
// results against a concurrent rotation, revocation or disconnect before use.
func (s Service) sync(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, key string, ids []string) ([]Account, error) {
	found, err := s.discover(ctx, actor, workspaceID, key)
	if err != nil {
		return nil, err
	}
	var result []Account
	err = s.DB.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockWorkspace(ctx, tx, workspaceID); err != nil {
			return err
		}
		if err := AuthorizeManagement(ctx, tx, actor, workspaceID); err != nil {
			return err
		}
		if err := found.before.checkCurrent(ctx, tx, workspaceID); err != nil {
			return err
		}
		c := found.before
		if c.ID == "" {
			c = connection{ID: uuid.NewString(), WorkspaceID: workspaceID, Backend: backend,
				BackendUserID: found.identity.UserID, BackendWorkspaceID: found.identity.WorkspaceID}
		}
		accounts, err := c.match(ctx, tx, found.destinations, found.key, ids != nil && !found.usingSaved)
		if err != nil {
			return err
		}
		available := accounts
		if ids != nil {
			accounts, err = selectAccounts(accounts, ids)
			if err != nil {
				return err
			}
			if err := s.save(ctx, tx, actor, c, found.key, accounts); err != nil {
				return err
			}
		}
		result = present(accounts)
		if ids != nil || found.usingSaved {
			return c.refreshChecked(ctx, tx, available, ids != nil)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return result, nil
}

func (s Service) discover(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, key string) (discovery, error) {
	if err := AuthorizeManagement(ctx, s.DB, actor, workspaceID); err != nil {
		return discovery{}, err
	}
	before, err := load(ctx, s.DB, workspaceID)
	if err != nil {
		return discovery{}, err
	}
	saved, _ := s.key(before)
	if configured := s.ServerKey.ForWorkspace(workspaceID); configured != "" {
		if key != "" {
			return discovery{}, ErrCredential
		}
		key = configured
	} else if key == "" {
		key = saved
	}
	if s.Encryptor == nil || key == "" || strings.ContainsAny(key, " \t\r\n") {
		return discovery{}, ErrCredential
	}
	usingSaved := key == saved
	return s.verify(ctx, actor, before, key, usingSaved)
}

func (s Service) verify(ctx context.Context, actor workspaceaccess.ActorFacts, before connection, key string, usingSaved bool) (discovery, error) {
	identity, destinations, err := s.Client.Discover(ctx, key)
	switch {
	case errors.Is(err, zernio.ErrUnauthorized) && usingSaved:
		if err := s.rejectSavedKey(ctx, actor, before); err != nil {
			return discovery{}, err
		}
		return discovery{}, ErrCredential
	case errors.Is(err, zernio.ErrForbidden) || errors.Is(err, zernio.ErrUnauthorized):
		return discovery{}, ErrCredential
	case err != nil || identity.UserID == "" || strings.Contains(identity.UserID, key) || strings.Contains(identity.WorkspaceID, key):
		return discovery{}, ErrDiscovery
	case before.ID != "" && (identity.UserID != before.BackendUserID || identity.WorkspaceID != before.BackendWorkspaceID):
		return discovery{}, ErrConflict
	}
	return discovery{before: before, identity: identity, destinations: destinations, key: key, usingSaved: usingSaved}, nil
}

func present(accounts []*models.SocialAccount) []Account {
	result := make([]Account, 0, len(accounts))
	for _, a := range accounts {
		item := Account{Platform: a.Platform, ID: a.BackendAccountID, Username: a.AccountUsername, Connected: a.IsActive}
		if a.IsActive {
			item.SocialAccountID = a.ID
		}
		result = append(result, item)
	}
	return result
}

func (c connection) checkCurrent(ctx context.Context, tx bun.IDB, workspaceID string) error {
	current, err := load(ctx, tx, workspaceID)
	if err != nil {
		return err
	}
	if current.ID != c.ID || current.ServerKeyFingerprint != c.ServerKeyFingerprint || !current.RevokedAt.Equal(c.RevokedAt) || !bytes.Equal(current.CredentialEncrypted, c.CredentialEncrypted) {
		return ErrConflict
	}
	return nil
}

func (s Service) rejectSavedKey(ctx context.Context, actor workspaceaccess.ActorFacts, c connection) error {
	return organizationguard.WithWorkspace(ctx, s.DB, c.WorkspaceID, func(ctx context.Context, tx bun.IDB) error {
		if err := AuthorizeManagement(ctx, tx, actor, c.WorkspaceID); err != nil {
			return err
		}
		if err := c.checkCurrent(ctx, tx, c.WorkspaceID); err != nil {
			return err
		}
		return revoke(ctx, tx, c.WorkspaceID, c.ID, false)
	})
}

func (c connection) match(ctx context.Context, tx bun.Tx, destinations []zernio.Destination, key string, rotating bool) ([]*models.SocialAccount, error) {
	var rows []*models.SocialAccount
	if err := tx.NewSelect().Model(&rows).Where("workspace_id = ? AND publishing_connection_id = ?", c.WorkspaceID, c.ID).For("UPDATE").Scan(ctx); err != nil {
		return nil, err
	}
	existing := make(map[string]*models.SocialAccount, len(rows))
	for _, a := range rows {
		existing[a.BackendAccountID] = a
	}
	result := make([]*models.SocialAccount, 0, len(destinations))
	seen := make(map[string]bool, len(destinations))
	for _, d := range destinations {
		if seen[d.ID] || !validDestination(d, key) {
			return nil, ErrDiscovery
		}
		seen[d.ID] = true
		a, err := c.bind(existing[d.ID], d)
		if err != nil {
			return nil, err
		}
		if d.TemporarilyBlocked {
			continue
		}
		a.AccountUsername = d.Username
		a.AccountAvatarURL = d.AvatarURL
		result = append(result, a)
	}
	// A replacement credential must cover every active binding. A narrower
	// key must not silently break accounts outside the selection.
	if rotating {
		for _, a := range rows {
			if a.IsActive && !seen[a.BackendAccountID] {
				return nil, ErrConflict
			}
		}
	}
	return result, nil
}

func validDestination(d zernio.Destination, key string) bool {
	for _, value := range []string{d.ID, d.PlatformUserID, d.ProfileID, d.Username, d.AvatarURL} {
		if strings.Contains(value, key) {
			return false
		}
	}
	return capabilities.SupportsZernio(d.Platform) && d.ID != "" && d.PlatformUserID != "" && d.ProfileID != "" && d.Username != ""
}

// Keep profile scope alongside the last verified account capabilities.
// An existing destination cannot silently move to another Zernio profile.
func (c connection) bind(a *models.SocialAccount, d zernio.Destination) (*models.SocialAccount, error) {
	var state zernio.AccountState
	if a != nil {
		if a.Platform != d.Platform || a.AccountID != d.PlatformUserID || json.Unmarshal([]byte(a.CapabilityState), &state) != nil || state.ProfileID != d.ProfileID {
			return nil, ErrConflict
		}
	}
	state = zernio.AccountState{ProfileID: d.ProfileID, FeatureAccess: d.Features}
	encoded, err := json.Marshal(state)
	if err != nil {
		return nil, err
	}
	if a != nil {
		a.CapabilityState = string(encoded)
		return a, nil
	}
	return &models.SocialAccount{
		WorkspaceID: c.WorkspaceID, PublishingBackend: c.Backend, PublishingConnectionID: c.ID, BackendAccountID: d.ID,
		Platform: d.Platform, AccountID: d.PlatformUserID, CapabilityState: string(encoded),
	}, nil
}

func selectAccounts(available []*models.SocialAccount, ids []string) ([]*models.SocialAccount, error) {
	byID := make(map[string]*models.SocialAccount, len(available))
	for _, a := range available {
		byID[a.BackendAccountID] = a
	}
	selected := make([]*models.SocialAccount, 0, len(ids))
	for _, id := range ids {
		a := byID[id]
		if a == nil {
			return nil, ErrSelection
		}
		selected = append(selected, a)
		delete(byID, id)
	}
	return selected, nil
}

func (s Service) save(ctx context.Context, tx bun.Tx, actor workspaceaccess.ActorFacts, c connection, key string, accounts []*models.SocialAccount) error {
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
	if _, err := tx.NewInsert().Model(&c).On("CONFLICT (id) DO UPDATE").
		Set("server_key_fingerprint = EXCLUDED.server_key_fingerprint").Set("credential_encrypted = EXCLUDED.credential_encrypted").Set("revoked_at = NULL").Exec(ctx); err != nil {
		return err
	}
	return s.Saver.SavePublishingAccounts(ctx, tx, actor, c.WorkspaceID, accounts)
}

func (c connection) refreshChecked(ctx context.Context, tx bun.Tx, accounts []*models.SocialAccount, imported bool) error {
	// A complete saved-key discovery supersedes the last successful check.
	// Missing or unhealthy accounts must lose readiness even on an empty page.
	if _, err := tx.NewUpdate().Model((*models.SocialAccount)(nil)).
		Set("capability_checked_at = NULL").
		Where("publishing_connection_id = ? AND workspace_id = ? AND is_active", c.ID, c.WorkspaceID).Exec(ctx); err != nil {
		return err
	}
	for _, a := range accounts {
		if a.ID == "" {
			continue
		}
		update := tx.NewUpdate().Model((*models.SocialAccount)(nil)).
			Set("capability_checked_at = CURRENT_TIMESTAMP").Set("capability_state_json = ?", a.CapabilityState).
			Where("publishing_connection_id = ? AND workspace_id = ? AND is_active", c.ID, c.WorkspaceID).
			Where("backend_account_id = ?", a.BackendAccountID)
		if imported {
			update = update.Set("error_message = ''")
		}
		if _, err := update.Exec(ctx); err != nil {
			return err
		}
	}
	return nil
}
