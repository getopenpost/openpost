package mediageneration

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/publishingconnections"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

// ProviderStudioRouter is the provider behind every Workspace key today.
const ProviderStudioRouter = "studiorouter"

// GenerationConnection says whether a Workspace can generate, never with which key.
type GenerationConnection struct {
	Configured bool `json:"configured"`
	CanManage  bool `json:"can_manage" doc:"The signed-in person may add, replace or remove the key"`
}

func (s *Service) Connection(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID string) (GenerationConnection, error) {
	if _, err := authorize(ctx, s.db, actor, workspaceID, workspaceaccess.LevelRead); err != nil {
		return GenerationConnection{}, err
	}
	configured, err := s.Connected(ctx, workspaceID)
	if err != nil {
		return GenerationConnection{}, err
	}
	err = authorizeKey(ctx, s.db, actor, workspaceID)
	if err != nil && !errors.Is(err, ErrForbidden) {
		return GenerationConnection{}, err
	}
	return GenerationConnection{Configured: configured, CanManage: err == nil}, nil
}

func (s *Service) Connected(ctx context.Context, workspaceID string) (bool, error) {
	return connected(ctx, s.db, workspaceID)
}

func connected(ctx context.Context, db bun.IDB, workspaceID string) (bool, error) {
	return db.NewSelect().Model((*connection)(nil)).Where("workspace_id = ? AND provider = ?", workspaceID, ProviderStudioRouter).Exists(ctx)
}

// Connect saves a key the provider accepts.
func (s *Service) Connect(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, key string) error {
	if err := authorizeKey(ctx, s.db, actor, workspaceID); err != nil {
		return err
	}
	key = strings.TrimSpace(key)
	if key == "" || s.encryptor == nil {
		return ErrInvalid
	}
	if err := s.provider.CheckMediaKey(ctx, key); err != nil {
		return err
	}
	encrypted, err := s.encryptor.Encrypt(key)
	if err != nil {
		return err
	}
	return s.changeKey(ctx, actor, workspaceID, func(ctx context.Context, tx bun.IDB) error {
		row := connection{WorkspaceID: workspaceID, Provider: ProviderStudioRouter, CredentialEncrypted: encrypted, UpdatedAt: time.Now().UTC()}
		_, err := tx.NewInsert().Model(&row).On("CONFLICT (workspace_id) DO UPDATE").
			Set("provider = EXCLUDED.provider").Set("credential_encrypted = EXCLUDED.credential_encrypted").Set("updated_at = EXCLUDED.updated_at").Exec(ctx)
		return err
	})
}

func (s *Service) Disconnect(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID string) error {
	return s.changeKey(ctx, actor, workspaceID, func(ctx context.Context, tx bun.IDB) error {
		_, err := tx.NewDelete().Model((*connection)(nil)).Where("workspace_id = ?", workspaceID).Exec(ctx)
		return err
	})
}

func (s *Service) changeKey(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID string, change func(context.Context, bun.IDB) error) error {
	return organizationguard.WithWorkspace(ctx, s.db, workspaceID, func(ctx context.Context, tx bun.IDB) error {
		if err := authorizeKey(ctx, tx, actor, workspaceID); err != nil {
			return err
		}
		// Files sent with the previous key belong to its account.
		if _, err := tx.NewDelete().Model((*upload)(nil)).Where("workspace_id = ?", workspaceID).Exec(ctx); err != nil {
			return err
		}
		return change(ctx, tx)
	})
}

func (s *Service) key(ctx context.Context, workspaceID string) (string, error) {
	var row connection
	err := s.db.NewSelect().Model(&row).Column("credential_encrypted").Where("workspace_id = ? AND provider = ?", workspaceID, ProviderStudioRouter).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && s.encryptor == nil) {
		return "", ErrNotConnected
	}
	if err != nil {
		return "", err
	}
	key, err := s.encryptor.Decrypt(row.CredentialEncrypted)
	if err != nil || key == "" {
		return "", ErrNotConnected
	}
	return key, nil
}

func authorizeKey(ctx context.Context, db bun.IDB, actor workspaceaccess.ActorFacts, workspaceID string) error {
	err := publishingconnections.AuthorizeManagement(ctx, db, actor, workspaceID)
	if errors.Is(err, publishingconnections.ErrForbidden) {
		return ErrForbidden
	}
	return err
}

func authorize(ctx context.Context, db bun.IDB, actor workspaceaccess.ActorFacts, workspaceID string, level workspaceaccess.Level) (workspaceaccess.StoredAuthority, error) {
	decision, err := workspaceaccess.NewAuthorizer(db).Authorize(ctx, workspaceID, actor, level)
	if err != nil {
		return workspaceaccess.StoredAuthority{}, err
	}
	if !decision.Allowed {
		return workspaceaccess.StoredAuthority{}, ErrAccess
	}
	return workspaceaccess.StoredAuthority{UserID: actor.UserID, WorkspaceID: workspaceID, OrganizationID: decision.OrganizationID, IdentityProviderID: decision.ProviderID, AssuredAt: time.Now().UTC()}, nil
}
