package mediageneration

import (
	"context"
	"sync"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/services/workspaceaccess"
)

const (
	modelsFresh = 10 * time.Minute
	modelsRetry = time.Minute
)

// catalog keeps the provider model list for a short while. When it cannot be
// read again, the last list stays in use.
type catalog struct {
	provider ai.MediaProvider
	mu       sync.Mutex
	models   []ai.GenerationModel
	due      time.Time
}

func (c *catalog) list(ctx context.Context) ([]ai.GenerationModel, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if now := time.Now(); now.Before(c.due) && c.models != nil {
		return c.models, nil
	}
	models, err := c.provider.MediaModels(ctx)
	if err != nil {
		if c.models == nil {
			return nil, err
		}
		c.due = time.Now().Add(modelsRetry)
		return c.models, nil
	}
	for i := range models {
		for j := range models[i].Modes {
			mode := &models[i].Modes[j]
			if mode.Inputs == nil {
				mode.Inputs = []ai.GenerationInput{}
			}
			if mode.Options == nil {
				mode.Options = []ai.GenerationOption{}
			}
		}
	}
	c.models, c.due = models, time.Now().Add(modelsFresh)
	return models, nil
}

// find returns an empty model when the provider has none with this ID.
func (c *catalog) find(ctx context.Context, id string) (ai.GenerationModel, error) {
	models, err := c.list(ctx)
	if err != nil {
		return ai.GenerationModel{}, err
	}
	for _, model := range models {
		if model.ID == id {
			return model, nil
		}
	}
	return ai.GenerationModel{}, nil
}

func (c *catalog) mode(ctx context.Context, model, mode string) (ai.GenerationMode, error) {
	found, err := c.find(ctx, model)
	if err != nil {
		return ai.GenerationMode{}, err
	}
	for _, item := range found.Modes {
		if item.ID == mode {
			return item, nil
		}
	}
	return ai.GenerationMode{}, nil
}

// Models returns every model of the provider the Workspace uses.
func (s *Service) Models(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID string) ([]ai.GenerationModel, error) {
	if _, err := authorize(ctx, s.db, actor, workspaceID, workspaceaccess.LevelRead); err != nil {
		return nil, err
	}
	chosen, err := s.choose(ctx, s.db, workspaceID)
	if err != nil {
		return nil, err
	}
	return chosen.catalog.list(ctx)
}
