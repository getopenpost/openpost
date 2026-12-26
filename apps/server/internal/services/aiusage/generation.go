package aiusage

import (
	"context"
	"errors"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/ai"
)

type actorKey struct{}
type actor struct{ workspaceID, userID string }

// WithActor carries the authorized identity into model calls without exposing it in prompts.
func WithActor(ctx context.Context, workspaceID, userID string) context.Context {
	return context.WithValue(ctx, actorKey{}, actor{workspaceID, userID})
}

type trackedGenerator struct {
	service   *Service
	generator ai.Generator
	operation string
}

// Track wraps features without their own durable per-request accounting. A repair
// or a second model pass is a separate dispatch, even within the same build.
func (s *Service) Track(generator ai.Generator, operation string) ai.Generator {
	return trackedGenerator{s, generator, operation}
}

func (g trackedGenerator) SupportsWebSearch() bool {
	provider, ok := g.generator.(interface{ SupportsWebSearch() bool })
	return ok && provider.SupportsWebSearch()
}

func (g trackedGenerator) Generate(ctx context.Context, request ai.GenerateRequest) (ai.GenerateResult, error) {
	a, ok := ctx.Value(actorKey{}).(actor)
	if !ok || a.workspaceID == "" || a.userID == "" {
		return ai.GenerateResult{}, errors.New("missing AI usage identity")
	}
	return g.service.Generate(ctx, EditorIdentity{WorkspaceID: a.workspaceID, UserID: a.userID, Operation: g.operation, RunID: uuid.NewString(), Step: 1}, g.generator, request)
}

func providerName(client any) string {
	if p, ok := client.(interface{ ProviderName() string }); ok {
		return p.ProviderName()
	}
	return "openrouter"
}
