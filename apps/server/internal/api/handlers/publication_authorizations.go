package handlers

import (
	"context"
	"strings"

	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/openpost/backend/internal/services/workspaceaccess"
)

const (
	openPostCLIClientID  = "openpost-cli"
	openPostSDKUserAgent = "openpost-sdk/"
)

const (
	publicationCreationSourceWeb      = "web"
	publicationCreationSourceAPI      = "api"
	publicationCreationSourceSDK      = "sdk"
	publicationCreationSourceMCP      = "mcp"
	publicationCreationSourceCLI      = "cli"
	publicationCreationSourceAutopost = "autopost"
	publicationCreationSourceUnknown  = "unknown"
)

func publicationCreationSource(ctx context.Context, fallbackUserID string) string {
	switch publicationAuthorizationActor(ctx, fallbackUserID).Origin {
	case publicationauth.OriginBrowser:
		return publicationCreationSourceWeb
	case publicationauth.OriginAPI:
		return publicationCreationSourceAPI
	case publicationauth.OriginSDK:
		return publicationCreationSourceSDK
	case publicationauth.OriginMCP:
		return publicationCreationSourceMCP
	case publicationauth.OriginCLI:
		return publicationCreationSourceCLI
	case publicationauth.OriginWorker:
		return publicationCreationSourceAutopost
	default:
		return publicationCreationSourceUnknown
	}
}

func publicationAuthorizationActor(ctx context.Context, fallbackUserID string) workspaceaccess.ActorFacts {
	if actor, ok := publicationauth.ActorFromContext(ctx); ok {
		return actor
	}

	actor := workspaceActor(ctx, fallbackUserID)
	switch {
	case actor.SessionID != "":
		actor.Origin = publicationauth.OriginBrowser
	case actor.TokenID != "":
		actor.Origin = publicationauth.OriginAPI
		userAgent := strings.ToLower(strings.TrimSpace(middleware.GetUserAgent(ctx)))
		if strings.HasPrefix(userAgent, openPostSDKUserAgent) {
			actor.Origin = publicationauth.OriginSDK
		} else if actor.ClientID == openPostCLIClientID || strings.HasPrefix(userAgent, openPostCLIClientID+"/") {
			actor.Origin = publicationauth.OriginCLI
		}
	default:
		actor.Origin = publicationauth.OriginLegacy
	}
	return actor
}
