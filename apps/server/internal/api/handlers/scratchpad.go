package handlers

import (
	"context"
	"errors"
	"net/http"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/openpost/backend/internal/services/scratchpad"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

type listScratchpadInput struct {
	WorkspaceID string `query:"workspace_id" required:"true"`
	Search      string `query:"search" maxLength:"500"`
	PlannedFrom string `query:"planned_from" doc:"Inclusive start date YYYY-MM-DD"`
	PlannedTo   string `query:"planned_to" doc:"Inclusive end date YYYY-MM-DD"`
	Limit       int    `query:"limit" minimum:"1" maximum:"200" default:"50"`
	Offset      int    `query:"offset" minimum:"0"`
}

type getScratchpadInput struct {
	ID          string `path:"id"`
	WorkspaceID string `query:"workspace_id" required:"true"`
}

type createScratchpadInput struct{ Body scratchpad.ScratchpadInput }
type updateScratchpadInput struct {
	ID   string `path:"id"`
	Body scratchpad.ScratchpadInput
}

type deleteScratchpadInput struct {
	ID               string `path:"id"`
	WorkspaceID      string `query:"workspace_id" required:"true"`
	ExpectedRevision int    `query:"expected_revision" minimum:"1" required:"true"`
}

type planScratchpadInput struct {
	Body struct {
		WorkspaceID string                            `json:"workspace_id" minLength:"1"`
		Items       []scratchpad.ScratchpadPlanChange `json:"items" minItems:"1" maxItems:"100"`
	}
}

type linkScratchpadDraftInput struct {
	ID   string `path:"id" doc:"Existing draft post ID"`
	Body struct {
		WorkspaceID      string `json:"workspace_id" minLength:"1"`
		RequireUnlinked  bool   `json:"require_unlinked,omitempty" doc:"Return a conflict if another item already links this draft. Use when planning an unlinked draft."`
		PlannedDate      string `json:"planned_date,omitempty" doc:"Tentative date YYYY-MM-DD for a new item. Existing plans are preserved."`
		ItemID           string `json:"item_id,omitempty" doc:"Link the draft to this existing item without changing its planned date."`
		ExpectedRevision int    `json:"expected_revision,omitempty" minimum:"1" doc:"Required with item_id."`
	}
}

type createScratchpadDraftInput struct {
	ID   string `path:"id"`
	Body struct {
		WorkspaceID      string `json:"workspace_id" minLength:"1"`
		ExpectedRevision int    `json:"expected_revision" minimum:"1"`
	}
}

type scratchpadItemOutput struct{ Body scratchpad.ScratchpadItem }
type scratchpadPageOutput struct{ Body scratchpad.ScratchpadPage }

func (h *PublicationHandler) RegisterScratchpadRoutes(api huma.API) {
	service := scratchpad.New(h.db)
	auth := huma.Middlewares{middleware.AuthMiddleware(api, h.auth)}
	op := func(id, method, path, summary string) huma.Operation {
		return huma.Operation{OperationID: id, Method: method, Path: "/scratchpad" + path, Summary: summary,
			Tags: []string{"Scratchpad"}, Middlewares: auth, Errors: []int{400, 403, 404, 409, 503}, MaxBodyBytes: 1 << 20}
	}
	actor := func(ctx context.Context) workspaceaccess.ActorFacts {
		return workspaceActor(ctx, middleware.GetUserID(ctx))
	}
	huma.Register(api, op("list-scratchpad", http.MethodGet, "", "Search working notes and inspiration shared with Workspace editors"),
		func(ctx context.Context, in *listScratchpadInput) (*scratchpadPageOutput, error) {
			page, err := service.ListPlanned(ctx, actor(ctx), in.WorkspaceID, in.Search, in.PlannedFrom, in.PlannedTo, in.Limit, in.Offset)
			return &scratchpadPageOutput{Body: page}, scratchpadError(err)
		})
	huma.Register(api, op("get-scratchpad-item", http.MethodGet, "/{id}", "Read a Scratchpad item"),
		func(ctx context.Context, in *getScratchpadInput) (*scratchpadItemOutput, error) {
			item, err := service.Get(ctx, actor(ctx), in.WorkspaceID, in.ID)
			return &scratchpadItemOutput{Body: item}, scratchpadError(err)
		})
	huma.Register(api, op("create-scratchpad-item", http.MethodPost, "", "Save working material without creating a post"),
		func(ctx context.Context, in *createScratchpadInput) (*scratchpadItemOutput, error) {
			item, err := service.Create(ctx, actor(ctx), in.Body)
			return &scratchpadItemOutput{Body: item}, scratchpadError(err)
		})
	huma.Register(api, op("plan-scratchpad", http.MethodPut, "/plan", "Set tentative dates together without scheduling posts"),
		func(ctx context.Context, in *planScratchpadInput) (*scratchpadPageOutput, error) {
			page, err := service.Plan(ctx, actor(ctx), in.Body.WorkspaceID, in.Body.Items)
			return &scratchpadPageOutput{Body: page}, scratchpadError(err)
		})
	huma.Register(api, op("update-scratchpad-item", http.MethodPut, "/{id}", "Replace a Scratchpad item at its expected revision"),
		func(ctx context.Context, in *updateScratchpadInput) (*scratchpadItemOutput, error) {
			item, err := service.Update(ctx, actor(ctx), in.ID, in.Body)
			return &scratchpadItemOutput{Body: item}, scratchpadError(err)
		})
	huma.Register(api, op("delete-scratchpad-item", http.MethodDelete, "/{id}", "Delete a Scratchpad item and keep its linked post"),
		func(ctx context.Context, in *deleteScratchpadInput) (*struct{}, error) {
			return nil, scratchpadError(service.Delete(ctx, actor(ctx), in.WorkspaceID, in.ID, in.ExpectedRevision))
		})
	huma.Register(api, op("link-scratchpad-draft", http.MethodPost, "/drafts/{id}", "Link an existing draft to Scratchpad without changing the post"),
		func(ctx context.Context, in *linkScratchpadDraftInput) (*scratchpadItemOutput, error) {
			item, err := service.LinkDraft(ctx, actor(ctx), in.Body.WorkspaceID, scratchpad.DraftLink{
				PublicationID: in.ID, ItemID: in.Body.ItemID, ExpectedRevision: in.Body.ExpectedRevision,
				PlannedDate: in.Body.PlannedDate, RequireUnlinked: in.Body.RequireUnlinked,
			})
			return &scratchpadItemOutput{Body: item}, scratchpadError(err)
		})
	huma.Register(api, op("create-scratchpad-draft", http.MethodPost, "/{id}/draft", "Create one post draft from draft text only, or return the existing link"),
		func(ctx context.Context, in *createScratchpadDraftInput) (*scratchpadItemOutput, error) {
			item, err := h.createScratchpadDraft(ctx, middleware.GetUserID(ctx), in.Body.WorkspaceID, in.ID, in.Body.ExpectedRevision)
			return &scratchpadItemOutput{Body: item}, scratchpadError(err)
		})
}

func (h *PublicationHandler) createScratchpadDraft(ctx context.Context, userID, workspaceID, id string, expectedRevision int) (scratchpad.ScratchpadItem, error) {
	ctx, cleanup := h.textCards.Mutation(ctx)
	defer cleanup()
	// Preparation checks Workspace access through the connection pool. Complete
	// it before locking the item so a single-connection pool cannot deadlock.
	service := scratchpad.New(h.db)
	actor := workspaceActor(ctx, userID)
	current, err := service.Get(ctx, actor, workspaceID, id)
	if err != nil {
		return scratchpad.ScratchpadItem{}, err
	}
	command := h.publicationApplication()
	prepared, err := command.prepareCreate(ctx, userID, CreatePublicationBody{WorkspaceID: workspaceID, ContentProfile: models.ContentProfileShortText, SourceText: current.DraftText})
	if err != nil {
		return scratchpad.ScratchpadItem{}, err
	}
	return service.Draft(ctx, actor, workspaceID, id, expectedRevision, func(ctx context.Context, tx bun.Tx, text string) (string, error) {
		if current.Revision != expectedRevision || current.DraftText != text {
			return "", scratchpad.ErrConflict
		}
		post := publicationModelFromCreate(prepared.input, userID, publicationCreationSource(ctx, userID), prepared.repostOverrideJSON, prepared.now)
		_, err = command.persistCreateTx(ctx, tx, post, prepared)
		return post.ID, err
	})
}

func scratchpadError(err error) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, externalapps.ErrAccountNotGranted):
		return accountGrantProblem(err)
	case errors.Is(err, scratchpad.ErrForbidden):
		return huma.Error403Forbidden(scratchpad.ErrForbidden.Error())
	case errors.Is(err, scratchpad.ErrNotFound):
		return huma.Error404NotFound(scratchpad.ErrNotFound.Error())
	case errors.Is(err, scratchpad.ErrConflict):
		return huma.Error409Conflict(scratchpad.ErrConflict.Error())
	case errors.Is(err, scratchpad.ErrInvalid):
		return huma.Error400BadRequest(err.Error())
	default:
		return huma.Error503ServiceUnavailable("Scratchpad is unavailable")
	}
}
