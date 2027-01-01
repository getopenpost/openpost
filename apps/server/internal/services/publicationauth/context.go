package publicationauth

import (
	"context"

	"github.com/openpost/backend/internal/services/workspaceaccess"
)

type actorContextKey struct{}

const (
	OriginBrowser = "browser"
	OriginAPI     = "api"
	OriginSDK     = "sdk"
	OriginMCP     = "mcp"
	OriginCLI     = "cli"
	OriginWorker  = "worker"
	OriginLegacy  = "legacy"
)

func validActor(actor workspaceaccess.ActorFacts) bool {
	switch actor.Origin {
	case OriginBrowser:
		return actor.UserID != "" && actor.SessionID != ""
	case OriginAPI, OriginSDK, OriginCLI:
		return actor.UserID != "" && actor.TokenID != ""
	case OriginMCP:
		return actor.UserID != "" && (actor.TokenID != "" || actor.SessionID != "")
	case OriginWorker, OriginLegacy:
		return actor.UserID != ""
	default:
		return false
	}
}

func WithActor(ctx context.Context, actor workspaceaccess.ActorFacts) context.Context {
	return context.WithValue(ctx, actorContextKey{}, actor.Normalized())
}

func ActorFromContext(ctx context.Context) (workspaceaccess.ActorFacts, bool) {
	actor, ok := ctx.Value(actorContextKey{}).(workspaceaccess.ActorFacts)
	actor = actor.Normalized()
	return actor, ok && validActor(actor)
}
