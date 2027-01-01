package handlers

import (
	"context"
	"database/sql"
	"errors"
	"net/http"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/services/analytics"
)

type GetExternalAnalyticsInput struct {
	AccountID   string `path:"account_id"`
	WorkspaceID string `query:"workspace_id" required:"true" minLength:"1"`
}
type ConfigureExternalAnalyticsInput struct {
	AccountID string `path:"account_id"`
	Body      struct {
		WorkspaceID string `json:"workspace_id" minLength:"1"`
		analytics.ExternalAnalyticsChange
	}
}
type TrackExternalPostInput struct {
	AccountID string `path:"account_id"`
	Body      struct {
		WorkspaceID string `json:"workspace_id" minLength:"1"`
		URL         string `json:"url" minLength:"1" maxLength:"2000" doc:"HTTPS permalink to a post by this connected account."`
	}
}
type ExternalAnalyticsOutput struct {
	Body analytics.ExternalAnalyticsState
}

func (h *AnalyticsHandler) registerExternal(api huma.API) {
	const path = "/analytics/external/{account_id}"
	op := func(id, method, path, summary string) huma.Operation {
		return huma.Operation{OperationID: id, Method: method, Path: path, Summary: summary, Tags: []string{tagAnalytics}, Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)}, Errors: []int{400, 403, 404, 409, 429, 500}}
	}
	huma.Register(api, op("get-external-analytics", http.MethodGet, path, "Check external post tracking and backfill progress"), func(ctx context.Context, in *GetExternalAnalyticsInput) (*ExternalAnalyticsOutput, error) {
		if err := h.requireWorkspaceAccess(ctx, in.WorkspaceID, false); err != nil {
			return nil, err
		}
		return externalResult(h.service.ExternalStatus(ctx, middleware.Actor(ctx), in.WorkspaceID, in.AccountID))
	})
	huma.Register(api, op("configure-external-analytics", http.MethodPut, path, "Configure automatic tracking and available post history"), func(ctx context.Context, in *ConfigureExternalAnalyticsInput) (*ExternalAnalyticsOutput, error) {
		if err := h.requireWorkspaceAccess(ctx, in.Body.WorkspaceID, true); err != nil {
			return nil, err
		}
		return externalResult(h.service.ConfigureExternal(ctx, middleware.Actor(ctx), in.Body.WorkspaceID, in.AccountID, in.Body.ExternalAnalyticsChange))
	})
	huma.Register(api, op("track-external-post", http.MethodPost, path+"/track", "Verify and track a published post by URL"), func(ctx context.Context, in *TrackExternalPostInput) (*ExternalAnalyticsOutput, error) {
		if err := h.requireWorkspaceAccess(ctx, in.Body.WorkspaceID, true); err != nil {
			return nil, err
		}
		return externalResult(h.service.TrackExternal(ctx, middleware.Actor(ctx), in.Body.WorkspaceID, in.AccountID, in.Body.URL))
	})
}

func externalResult(st analytics.ExternalAnalyticsState, err error) (*ExternalAnalyticsOutput, error) {
	switch {
	case err == nil:
		return &ExternalAnalyticsOutput{Body: st}, nil
	case errors.Is(err, sql.ErrNoRows):
		return nil, huma.Error404NotFound("Account not found.")
	case errors.Is(err, analytics.ErrExternalInput):
		return nil, huma.Error400BadRequest("Check the post link or history settings.")
	case errors.Is(err, analytics.ErrExternalUnsupported):
		return nil, huma.Error409Conflict("External post tracking is unavailable for this account.")
	case errors.Is(err, analytics.ErrExternalLimit):
		return nil, huma.Error429TooManyRequests("Wait for pending links to finish before adding more.")
	default:
		return nil, huma.Error500InternalServerError("Could not access external post tracking.")
	}
}
