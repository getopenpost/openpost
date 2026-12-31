package mediageneration

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/publishingconnections"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

// GenerationProvider is a service a Workspace can add a key for.
type GenerationProvider struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	KeysURL string `json:"keys_url" doc:"Where to create a key"`
}

// GenerationConnection says whether a Workspace can generate, never with which key.
type GenerationConnection struct {
	Configured   bool                 `json:"configured"`
	WorkspaceKey bool                 `json:"workspace_key" doc:"The workspace added its own key, which is used before the server's"`
	ServerKey    bool                 `json:"server_key" doc:"The server has a key for workspaces without one"`
	Provider     string               `json:"provider" doc:"ID of the provider in use. Empty until there is a key"`
	Providers    []GenerationProvider `json:"providers" nullable:"false" doc:"The providers a key can be added for"`
	CanManage    bool                 `json:"can_manage" doc:"The signed-in person may add, replace or remove the workspace key"`
}

func (s *Service) Connection(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID string) (GenerationConnection, error) {
	if _, err := authorize(ctx, s.db, actor, workspaceID, workspaceaccess.LevelRead); err != nil {
		return GenerationConnection{}, err
	}
	state := GenerationConnection{ServerKey: s.serverSource() != nil, Providers: make([]GenerationProvider, 0, len(s.sources))}
	for _, item := range s.sources {
		state.Providers = append(state.Providers, GenerationProvider{ID: item.ID, Name: item.Name, KeysURL: item.KeysURL})
	}
	chosen, err := s.choose(ctx, s.db, workspaceID)
	if err != nil && !errors.Is(err, ErrNotConnected) {
		return GenerationConnection{}, err
	}
	if err == nil {
		state.Configured, state.WorkspaceKey, state.Provider = true, chosen.own != nil, chosen.ID
	}
	err = authorizeKey(ctx, s.db, actor, workspaceID)
	if err != nil && !errors.Is(err, ErrForbidden) {
		return GenerationConnection{}, err
	}
	state.CanManage = err == nil
	return state, nil
}

// Connected reports whether a Workspace can generate, with its own key or the server's.
func (s *Service) Connected(ctx context.Context, workspaceID string) (bool, error) {
	_, err := s.choose(ctx, s.db, workspaceID)
	if errors.Is(err, ErrNotConnected) {
		return false, nil
	}
	return err == nil, err
}

// Connect saves a key the provider accepts. Without a provider ID it is for
// the first one.
func (s *Service) Connect(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, providerID, key string) error {
	if err := authorizeKey(ctx, s.db, actor, workspaceID); err != nil {
		return err
	}
	if providerID == "" && len(s.sources) > 0 {
		providerID = s.sources[0].ID
	}
	provider := s.source(providerID)
	key = strings.TrimSpace(key)
	if key == "" || provider == nil || s.encryptor == nil {
		return ErrInvalid
	}
	if err := provider.CheckMediaKey(ctx, key); err != nil {
		return err
	}
	encrypted, err := s.encryptor.Encrypt(key)
	if err != nil {
		return err
	}
	return s.changeKey(ctx, actor, workspaceID, func(ctx context.Context, tx bun.IDB) error {
		row := connection{WorkspaceID: workspaceID, Provider: provider.ID, CredentialEncrypted: encrypted, UpdatedAt: time.Now().UTC()}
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
