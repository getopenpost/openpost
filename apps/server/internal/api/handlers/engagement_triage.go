package handlers

import (
	"context"
	"net/http"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
)

type GetCommentTriageInput struct {
	WorkspaceID string `query:"workspace_id" required:"true"`
}
type GetCommentTriageOutput struct {
	Body struct {
		Enabled   bool `json:"enabled"`
		Available bool `json:"available"`
	}
}

type SetCommentTriageInput struct {
	Body struct {
		WorkspaceID string `json:"workspace_id" minLength:"1"`
		Enabled     bool   `json:"enabled"`
	}
}
type DismissCommentTriageInput struct {
	ItemID string `path:"item_id"`
	Body   struct {
		WorkspaceID string `json:"workspace_id" minLength:"1"`
		Field       string `json:"field" enum:"spam,labels"`
		Dismissed   bool   `json:"dismissed"`
	}
}

func (h *EngagementMessagingHandler) registerCommentTriage(api huma.API) {
	auth := huma.Middlewares{middleware.AuthMiddleware(api, h.auth)}
	huma.Register(api, huma.Operation{
		OperationID: "get-comment-triage", Method: http.MethodGet, Path: "/engagement/triage",
		Summary: "Get comment triage settings for this Workspace",
		Tags:    []string{tagEngagement}, Middlewares: auth, Errors: []int{403, 500, 503},
	}, func(ctx context.Context, input *GetCommentTriageInput) (*GetCommentTriageOutput, error) {
		if h.engagement == nil {
			return nil, huma.Error503ServiceUnavailable("engagement service is unavailable")
		}
		enabled, err := h.engagement.TriageEnabled(ctx, middleware.Actor(ctx), input.WorkspaceID)
		if err != nil {
			return nil, engagementHTTPError(err, "failed to load comment triage")
		}
		out := &GetCommentTriageOutput{}
		out.Body.Enabled, out.Body.Available = enabled, h.engagement.TriageAvailable()
		return out, nil
	})
	huma.Register(api, huma.Operation{
		OperationID: "set-comment-triage", Method: http.MethodPut, Path: "/engagement/triage",
		Summary: "Enable or disable triage for new public comments in this Workspace",
		Tags:    []string{tagEngagement}, MaxBodyBytes: 4096, Middlewares: auth, Errors: []int{403, 500, 503},
	}, func(ctx context.Context, input *SetCommentTriageInput) (*struct{}, error) {
		if h.engagement == nil {
			return nil, huma.Error503ServiceUnavailable("comment triage is unavailable")
		}
		if err := h.engagement.AuthorizeTriageAdmin(ctx, middleware.Actor(ctx), input.Body.WorkspaceID); err != nil {
			return nil, engagementHTTPError(err, "failed to change comment triage")
		}
		if input.Body.Enabled && !h.engagement.TriageAvailable() {
			return nil, huma.Error503ServiceUnavailable("comment triage is unavailable")
		}
		if err := h.engagement.SetTriageEnabled(ctx, middleware.Actor(ctx), input.Body.WorkspaceID, input.Body.Enabled); err != nil {
			return nil, engagementHTTPError(err, "failed to change comment triage")
		}
		return nil, nil
	})
	huma.Register(api, huma.Operation{
		OperationID: "dismiss-comment-triage", Method: http.MethodPut, Path: "/engagement/{item_id}/triage",
		Summary: "Dismiss or restore comment labels or a suspected spam flag",
		Tags:    []string{tagEngagement}, MaxBodyBytes: 4096, Middlewares: auth, Errors: []int{403, 404, 500, 503},
	}, func(ctx context.Context, input *DismissCommentTriageInput) (*struct{}, error) {
		if h.engagement == nil {
			return nil, huma.Error503ServiceUnavailable("engagement service is unavailable")
		}
		if err := h.engagement.DismissTriage(ctx, middleware.Actor(ctx), input.Body.WorkspaceID, input.ItemID, input.Body.Field, input.Body.Dismissed); err != nil {
			return nil, engagementHTTPError(err, "failed to update comment labels")
		}
		return nil, nil
	})
}
