package mediageneration

import (
	"context"
	"database/sql"
	"errors"

	"github.com/openpost/backend/internal/ai"
	"github.com/uptrace/bun"
)

// Provider is one service that runs generation models. To add one, write its
// ai.MediaProvider and list it where the server starts.
type Provider struct {
	ai.MediaProvider
	// ID is stored with keys and runs, so it never changes.
	ID      string
	Name    string
	KeysURL string
	// ServerKey is optional. It serves every Workspace without its own key.
	ServerKey string
}

type source struct {
	Provider
	catalog *catalog
}

func newSources(providers []Provider) []*source {
	sources := make([]*source, 0, len(providers))
	for _, provider := range providers {
		sources = append(sources, &source{provider, &catalog{provider: provider}})
	}
	return sources
}

func (s *Service) source(id string) *source {
	for _, item := range s.sources {
		if item.ID == id {
			return item
		}
	}
	return nil
}

func (s *Service) serverSource() *source {
	for _, item := range s.sources {
		if item.ServerKey != "" {
			return item
		}
	}
	return nil
}

// choice is the provider a Workspace uses, and its own key unless the server pays.
type choice struct {
	*source
	own *connection
}

// choose prefers the Workspace key, then the server key.
func (s *Service) choose(ctx context.Context, db bun.IDB, workspaceID string) (choice, error) {
	var own connection
	err := db.NewSelect().Model(&own).Where("workspace_id = ?", workspaceID).Scan(ctx)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return choice{}, err
	}
	if found := s.source(own.Provider); err == nil && found != nil {
		return choice{found, &own}, nil
	}
	if found := s.serverSource(); found != nil {
		return choice{found, nil}, nil
	}
	return choice{}, ErrNotConnected
}

// access is a provider with the key to call it.
type access struct {
	*source
	key string
}

func (s *Service) access(ctx context.Context, workspaceID string) (access, error) {
	chosen, err := s.choose(ctx, s.db, workspaceID)
	if err != nil {
		return access{}, err
	}
	return s.unlock(chosen)
}

func (s *Service) unlock(chosen choice) (access, error) {
	if chosen.own == nil {
		return access{chosen.source, chosen.ServerKey}, nil
	}
	if s.encryptor == nil {
		return access{}, ErrNotConnected
	}
	key, err := s.encryptor.Decrypt(chosen.own.CredentialEncrypted)
	if err != nil || key == "" {
		return access{}, ErrNotConnected
	}
	return access{chosen.source, key}, nil
}

// accountAccess opens the account a request started with. A job belongs to
// that account, so a key added later never takes it over.
func (s *Service) accountAccess(ctx context.Context, workspaceID string, account ai.MediaAccount) (access, error) {
	found := s.source(account.Provider)
	if found == nil {
		return access{}, ErrNotConnected
	}
	if account.ServerKey {
		if found.ServerKey == "" {
			return access{}, ErrNotConnected
		}
		return access{found, found.ServerKey}, nil
	}
	chosen, err := s.choose(ctx, s.db, workspaceID)
	if err != nil {
		return access{}, err
	}
	if chosen.own == nil || chosen.source != found {
		return access{}, ErrNotConnected
	}
	return s.unlock(chosen)
}
