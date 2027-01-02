// Package publishingconnections owns workspace credentials for publishing
// backends. They are never provider OAuth grants.
package publishingconnections

import (
	"context"
	"crypto/subtle"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/oauth2messaging"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

const backend = models.PublishingBackendZernio

var (
	ErrCredential = errors.New("a valid Zernio API key is required")
	// ErrServerKey is ErrCredential for the key that serves every workspace,
	// which nobody in a workspace can check.
	ErrServerKey = fmt.Errorf("the server's Zernio key does not work: %w", ErrCredential)
	ErrForbidden = errors.New("managing publishing connections requires workspace admin access in a browser session")
	ErrHosted    = errors.New("OpenPost manages Zernio for every Hosted workspace")
	ErrConflict  = errors.New("the Zernio connection or account identity changed")
	ErrSelection = errors.New("invalid Zernio network or profile")
	ErrState     = errors.New("invalid or expired sign-in")
	ErrLinkBusy  = errors.New("connection links reached their share of the Zernio key")
	ErrPending   = errors.New("waiting for Zernio to confirm sign-in")
	ErrLogin     = errors.New("not allowed to connect this network")
	ErrPlan      = errors.New("this workspace needs a plan before it can connect accounts")
	ErrDiscovery = errors.New("could not verify Zernio access")
)

type connection struct {
	bun.BaseModel        `bun:"table:publishing_connections,alias:pc"`
	ID                   string `bun:",pk"`
	WorkspaceID          string
	Backend              string
	InstanceManaged      bool
	BackendUserID        string
	BackendWorkspaceID   string
	ProfileID            string
	ProfileName          string
	EnabledPlatforms     []string `bun:",array"`
	Generation           int64
	ServerKeyFingerprint string    `json:"-"`
	CredentialEncrypted  []byte    `json:"-"`
	RevokedAt            time.Time `bun:",nullzero"`
}

// Configured reports whether an admin has a connection to manage. A rejected
// key is deleted, but its connection still waits to be replaced or removed.
// Removal leaves neither enabled networks nor active accounts.
func Configured(ctx context.Context, db bun.IDB, workspaceID string) (bool, error) {
	return db.NewSelect().Model((*connection)(nil)).
		Where("workspace_id = ? AND backend = ? AND NOT instance_managed", workspaceID, backend).
		Where(`octet_length(credential_encrypted) > 0 OR server_key_fingerprint <> '' OR cardinality(enabled_platforms) > 0
			OR EXISTS (SELECT 1 FROM social_accounts AS a WHERE a.publishing_connection_id = pc.id AND a.workspace_id = pc.workspace_id AND a.is_active)`).Exists(ctx)
}

func (s Service) key(c connection) (string, error) {
	if c.InstanceManaged {
		key := s.ServerKey.InstanceAPIKey
		if key == "" || !c.RevokedAt.IsZero() || c.ServerKeyFingerprint != s.ServerKey.InstanceFingerprint() {
			return "", ErrServerKey
		}
		return key, nil
	}
	if c.ServerKeyFingerprint != "" {
		key := s.ServerKey.ForWorkspace(c.WorkspaceID)
		if !c.RevokedAt.IsZero() || key == "" || c.ServerKeyFingerprint != s.ServerKey.Fingerprint() {
			return "", ErrCredential
		}
		return key, nil
	}
	enc := s.Encryptor
	if enc == nil || !c.RevokedAt.IsZero() || len(c.CredentialEncrypted) == 0 {
		return "", ErrCredential
	}
	key, err := enc.Decrypt(c.CredentialEncrypted)
	if err != nil || key == "" {
		return "", ErrCredential
	}
	return key, nil
}

// credential checks the current row as well as the worker's snapshot so an
// inactive, detached or substituted account cannot borrow a workspace key.
func (s Service) credential(ctx context.Context, db bun.IDB, account models.SocialAccount) (string, error) {
	if !account.IsActive || account.PublishingBackend != backend || !capabilities.SupportsZernio(account.Platform) || account.PublishingConnectionID == "" || account.BackendAccountID == "" {
		return "", ErrCredential
	}
	var c connection
	query := db.NewSelect().Model(&c).
		Join("JOIN social_accounts AS a ON a.publishing_connection_id = pc.id AND a.workspace_id = pc.workspace_id").
		Where("pc.id = ? AND pc.workspace_id = ? AND pc.backend = ?", account.PublishingConnectionID, account.WorkspaceID, backend).
		Where("NOT pc.instance_managed OR pc.profile_id = a.backend_profile_id").
		Where("a.id = ? AND a.platform = ? AND a.account_id = ? AND a.backend_account_id = ? AND a.backend_profile_id = ? AND a.is_active AND a.capability_checked_at IS NOT NULL", account.ID, account.Platform, account.AccountID, account.BackendAccountID, account.BackendProfileID)
	// An adapter created before a permissions refresh must not execute a
	// now-disallowed operation with the replacement credential.
	if account.CapabilityState != "" {
		query = query.Where("a.capability_state_json = ?::jsonb", account.CapabilityState)
	}
	err := query.Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrCredential
	}
	if err != nil {
		return "", err
	}
	return s.key(c)
}

// markRevoked ignores a delayed rejection after an administrator has replaced
// the key. Compare plaintext in memory only, under the same lock as configuration.
func (s Service) markRevoked(ctx context.Context, db bun.IDB, account models.SocialAccount, key string) error {
	return organizationguard.WithWorkspace(ctx, db, account.WorkspaceID, func(ctx context.Context, tx bun.IDB) error {
		current, err := s.credential(ctx, tx, account)
		if errors.Is(err, ErrCredential) {
			return nil
		}
		if err != nil {
			return err
		}
		if subtle.ConstantTimeCompare([]byte(current), []byte(key)) != 1 {
			return nil
		}
		return revoke(ctx, tx, account.WorkspaceID, account.PublishingConnectionID, false)
	})
}

// revoke ends a connection's key. No path can use a revoked credential again:
// key refuses it, and only store, which always writes a fresh key, clears
// revoked_at. So a rejected key is deleted as well as a removed one.
func revoke(ctx context.Context, tx bun.IDB, workspaceID, id string, remove bool) error {
	change := tx.NewUpdate().Model((*connection)(nil)).Set("revoked_at = CURRENT_TIMESTAMP").Set("generation = generation + 1").
		Set("credential_encrypted = NULL").
		Where("workspace_id = ? AND id = ? AND backend = ?", workspaceID, id, backend)
	accounts := tx.NewUpdate().Model((*models.SocialAccount)(nil)).
		Where("workspace_id = ? AND publishing_connection_id = ? AND is_active", workspaceID, id)
	if remove {
		change = change.Set("enabled_platforms = '{}'").Set("server_key_fingerprint = ''")
		accounts = accounts.Set("is_active = FALSE").Set("error_message = ''")
	} else {
		message := "Zernio rejected the API key. Reconnect Zernio."
		if strings.HasPrefix(id, "instance:") {
			message = "Sign-in is unavailable. Ask your administrator to check the connection."
		}
		accounts = accounts.Set("capability_checked_at = NULL").Set("error_message = ?", message)
	}
	if _, err := change.Exec(ctx); err != nil {
		return err
	}
	var ids []string
	if err := accounts.Returning("id").Scan(ctx, &ids); err != nil || !remove {
		return err
	}
	return oauth2messaging.EndAccounts(ctx, tx, ids...)
}

// AuthorizeManagement requires an unscoped browser session with admin
// authority over the workspace receiving the destinations. The workspace
// brings its own credential, so instance administration is not required.
// Check again after provider I/O before applying its result.
func AuthorizeManagement(ctx context.Context, db bun.IDB, actor workspaceaccess.ActorFacts, workspaceID string) error {
	if strings.TrimSpace(actor.SessionID) == "" || actor.TokenID != "" || actor.CredentialWorkspaceID != "" || actor.ExternalInstallationID != "" {
		return ErrForbidden
	}
	decision, err := workspaceaccess.NewAuthorizer(db).Authorize(ctx, workspaceID, actor, workspaceaccess.LevelAdminister)
	if err != nil {
		return err
	}
	if !decision.Allowed {
		return ErrForbidden
	}
	return nil
}

func load(ctx context.Context, db bun.IDB, workspaceID string) (connection, error) {
	return loadBinding(ctx, db, workspaceID, false)
}

func loadBinding(ctx context.Context, db bun.IDB, workspaceID string, managed bool) (connection, error) {
	var c connection
	err := db.NewSelect().Model(&c).Where("workspace_id = ? AND backend = ? AND instance_managed = ?", workspaceID, backend, managed).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return connection{}, nil
	}
	return c, err
}

// PrepareDisconnect invalidates pending authorizations before an account is
// disabled. The caller holds the workspace lock through both updates.
func PrepareDisconnect(ctx context.Context, tx bun.Tx, actor workspaceaccess.ActorFacts, account models.SocialAccount) error {
	if err := AuthorizeManagement(ctx, tx, actor, account.WorkspaceID); err != nil {
		return err
	}
	result, err := tx.NewUpdate().Model((*connection)(nil)).Set("generation = generation + 1").
		Where("id = ? AND workspace_id = ? AND backend = ?", account.PublishingConnectionID, account.WorkspaceID, backend).Exec(ctx)
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil || n != 1 {
		return sql.ErrNoRows
	}
	return nil
}

func Disconnect(ctx context.Context, db *bun.DB, actor workspaceaccess.ActorFacts, workspaceID string) error {
	return organizationguard.WithWorkspace(ctx, db, workspaceID, func(ctx context.Context, tx bun.IDB) error {
		if err := AuthorizeManagement(ctx, tx, actor, workspaceID); err != nil {
			return err
		}
		c, err := load(ctx, tx, workspaceID)
		if err != nil || c.ID == "" {
			return err
		}
		return revoke(ctx, tx, workspaceID, c.ID, true)
	})
}
