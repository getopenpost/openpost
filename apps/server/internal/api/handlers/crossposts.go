package handlers

import (
	"context"
	"errors"
	"net/http"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/services/crossposts"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

// CrosspostService owns the rules that copy new posts and what became of each post.
type CrosspostService interface {
	Settings(ctx context.Context, workspaceID string, actor workspaceaccess.ActorFacts) (crossposts.CrosspostSettings, error)
	Create(ctx context.Context, workspaceID string, actor workspaceaccess.ActorFacts, input crossposts.CrosspostRuleInput) (crossposts.CrosspostRule, error)
	Update(ctx context.Context, workspaceID, ruleID string, expectedRevision int, actor workspaceaccess.ActorFacts, input crossposts.CrosspostRuleInput) (crossposts.CrosspostRule, error)
	Delete(ctx context.Context, workspaceID, ruleID string, actor workspaceaccess.ActorFacts) error
	// CheckNow makes the origin account due. It never reads the network itself.
	CheckNow(ctx context.Context, workspaceID, ruleID string, actor workspaceaccess.ActorFacts) (crossposts.CrosspostRule, error)
	Items(ctx context.Context, workspaceID string, actor workspaceaccess.ActorFacts, filter crossposts.ItemFilter) (crossposts.CrosspostItemPage, error)
	// Draft prepares a post for the accounts that did not get a copy and returns
	// its publication ID.
	Draft(ctx context.Context, workspaceID, itemID string, actor workspaceaccess.ActorFacts) (string, error)
}

type CrosspostHandler struct {
	db      *bun.DB
	service CrosspostService
	auth    middleware.Authenticator
}

func NewCrosspostHandler(db *bun.DB, service CrosspostService, auth middleware.Authenticator) *CrosspostHandler {
	return &CrosspostHandler{db: db, service: service, auth: auth}
}

type ReadCrosspostRulesInput struct {
	WorkspaceID string `query:"workspace_id" required:"true" doc:"Workspace ID"`
}

type CreateCrosspostRuleInput struct {
	Body struct {
		WorkspaceID string `json:"workspace_id" doc:"Workspace ID"`
		crossposts.CrosspostRuleInput
	}
}

type UpdateCrosspostRuleInput struct {
	RuleID string `path:"rule_id" doc:"Rule ID"`
	Body   struct {
		WorkspaceID      string `json:"workspace_id" doc:"Workspace ID"`
		ExpectedRevision int    `json:"expected_revision" doc:"Revision from the last read. A stale change fails with 409"`
		crossposts.CrosspostRuleInput
	}
}

type CrosspostRuleRequest struct {
	RuleID      string `path:"rule_id" doc:"Rule ID"`
	WorkspaceID string `query:"workspace_id" required:"true" doc:"Workspace ID"`
}

type ListCrosspostItemsInput struct {
	WorkspaceID string `query:"workspace_id" required:"true" doc:"Workspace ID"`
	RuleID      string `query:"rule_id" doc:"Only posts noticed by this rule"`
	Cursor      string `query:"cursor" doc:"Opaque cursor for older posts"`
	Limit       int    `query:"limit" default:"20" minimum:"1" maximum:"50" doc:"Posts per page"`
}

type DraftCrosspostItemInput struct {
	ItemID      string `path:"item_id" doc:"Noticed post ID"`
	WorkspaceID string `query:"workspace_id" required:"true" doc:"Workspace ID"`
}

type CrosspostRulesOutput struct{ Body crossposts.CrosspostSettings }

type CrosspostRuleOutput struct{ Body crossposts.CrosspostRule }

type CrosspostItemsOutput struct{ Body crossposts.CrosspostItemPage }

type DraftCrosspostItemOutput struct {
	Body struct {
		PublicationID string `json:"publication_id" doc:"Draft to open in the composer"`
	}
}

func (h *CrosspostHandler) RegisterRoutes(api huma.API) {
	huma.Register(api, h.operation(huma.Operation{
		OperationID: "read-crosspost-rules", Method: http.MethodGet, Path: "/crosspost-rules",
		Summary: "Read the rules that copy new posts and the accounts they can watch",
		Errors:  []int{403},
	}, api), func(ctx context.Context, input *ReadCrosspostRulesInput) (*CrosspostRulesOutput, error) {
		if err := h.allow(ctx, input.WorkspaceID, workspaceaccess.LevelRead); err != nil {
			return nil, err
		}
		settings, err := h.service.Settings(ctx, input.WorkspaceID, middleware.Actor(ctx))
		return &CrosspostRulesOutput{Body: settings}, crosspostProblem(err)
	})

	huma.Register(api, h.operation(huma.Operation{
		OperationID: "create-crosspost-rule", Method: http.MethodPost, Path: "/crosspost-rules",
		Summary: "Copy new posts of one account to others",
		Errors:  []int{400, 403}, DefaultStatus: http.StatusCreated,
	}, api), func(ctx context.Context, input *CreateCrosspostRuleInput) (*CrosspostRuleOutput, error) {
		if err := h.allow(ctx, input.Body.WorkspaceID, workspaceaccess.LevelAdminister); err != nil {
			return nil, err
		}
		rule, err := h.service.Create(ctx, input.Body.WorkspaceID, middleware.Actor(ctx), input.Body.CrosspostRuleInput)
		return &CrosspostRuleOutput{Body: rule}, crosspostProblem(err)
	})

	huma.Register(api, h.operation(huma.Operation{
		OperationID: "update-crosspost-rule", Method: http.MethodPut, Path: "/crosspost-rules/{rule_id}",
		Summary: "Change, turn on or turn off a rule that copies new posts",
		Errors:  []int{400, 403, 404, 409},
	}, api), func(ctx context.Context, input *UpdateCrosspostRuleInput) (*CrosspostRuleOutput, error) {
		if err := h.allow(ctx, input.Body.WorkspaceID, workspaceaccess.LevelAdminister); err != nil {
			return nil, err
		}
		rule, err := h.service.Update(ctx, input.Body.WorkspaceID, input.RuleID, input.Body.ExpectedRevision, middleware.Actor(ctx), input.Body.CrosspostRuleInput)
		return &CrosspostRuleOutput{Body: rule}, crosspostProblem(err)
	})

	huma.Register(api, h.operation(huma.Operation{
		OperationID: "delete-crosspost-rule", Method: http.MethodDelete, Path: "/crosspost-rules/{rule_id}",
		Summary: "Delete a rule that copies new posts",
		Errors:  []int{403, 404}, DefaultStatus: http.StatusNoContent,
	}, api), func(ctx context.Context, input *CrosspostRuleRequest) (*struct{}, error) {
		if err := h.allow(ctx, input.WorkspaceID, workspaceaccess.LevelAdminister); err != nil {
			return nil, err
		}
		return nil, crosspostProblem(h.service.Delete(ctx, input.WorkspaceID, input.RuleID, middleware.Actor(ctx)))
	})

	huma.Register(api, h.operation(huma.Operation{
		OperationID: "check-crosspost-rule", Method: http.MethodPost, Path: "/crosspost-rules/{rule_id}/check",
		Summary: "Look for new posts now",
		Errors:  []int{403, 404, 429},
	}, api), func(ctx context.Context, input *CrosspostRuleRequest) (*CrosspostRuleOutput, error) {
		if err := h.allow(ctx, input.WorkspaceID, workspaceaccess.LevelEdit); err != nil {
			return nil, err
		}
		rule, err := h.service.CheckNow(ctx, input.WorkspaceID, input.RuleID, middleware.Actor(ctx))
		return &CrosspostRuleOutput{Body: rule}, crosspostProblem(err)
	})

	huma.Register(api, h.operation(huma.Operation{
		OperationID: "list-crosspost-items", Method: http.MethodGet, Path: "/crosspost-items",
		Summary: "List noticed posts and what became of each",
		Errors:  []int{400, 403},
	}, api), func(ctx context.Context, input *ListCrosspostItemsInput) (*CrosspostItemsOutput, error) {
		if err := h.allow(ctx, input.WorkspaceID, workspaceaccess.LevelRead); err != nil {
			return nil, err
		}
		page, err := h.service.Items(ctx, input.WorkspaceID, middleware.Actor(ctx), crossposts.ItemFilter{
			RuleID: input.RuleID, Cursor: input.Cursor, Limit: input.Limit,
		})
		return &CrosspostItemsOutput{Body: page}, crosspostProblem(err)
	})

	huma.Register(api, h.operation(huma.Operation{
		OperationID: "draft-crosspost-item", Method: http.MethodPost, Path: "/crosspost-items/{item_id}/draft",
		Summary: "Prepare a draft for the accounts that did not get a copy",
		Errors:  []int{400, 403, 404, 409},
	}, api), func(ctx context.Context, input *DraftCrosspostItemInput) (*DraftCrosspostItemOutput, error) {
		if err := h.allow(ctx, input.WorkspaceID, workspaceaccess.LevelEdit); err != nil {
			return nil, err
		}
		publicationID, err := h.service.Draft(ctx, input.WorkspaceID, input.ItemID, middleware.Actor(ctx))
		output := &DraftCrosspostItemOutput{}
		output.Body.PublicationID = publicationID
		return output, crosspostProblem(err)
	})
}

func (h *CrosspostHandler) operation(operation huma.Operation, api huma.API) huma.Operation {
	operation.Tags = []string{tagCrossposts}
	operation.Middlewares = huma.Middlewares{middleware.AuthMiddleware(api, h.auth)}
	return operation
}

func (h *CrosspostHandler) allow(ctx context.Context, workspaceID string, level workspaceaccess.Level) error {
	if err := requireWorkspaceLevel(ctx, h.db, workspaceID, middleware.GetUserID(ctx), level); err != nil {
		return err
	}
	if h.service == nil {
		return huma.Error503ServiceUnavailable("Copying new posts is not available on this server.")
	}
	return nil
}

func crosspostProblem(err error) error {
	var input *crossposts.InputError
	switch {
	case err == nil:
		return nil
	case errors.As(err, &input):
		return huma.Error400BadRequest(input.Message)
	case errors.Is(err, crossposts.ErrNotFound):
		return huma.Error404NotFound("This rule or post no longer exists.")
	case errors.Is(err, crossposts.ErrStale):
		return huma.Error409Conflict("Someone changed this rule. Reload it and try again.")
	default:
		return huma.Error500InternalServerError("Copying new posts could not complete the request", err)
	}
}
