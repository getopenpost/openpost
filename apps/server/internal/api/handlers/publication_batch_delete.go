package handlers

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/services/drafts"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

type BatchDeletePublicationItem struct {
	ID               string `json:"id" minLength:"1"`
	ExpectedRevision int    `json:"expected_revision" minimum:"1"`
}

type BatchDeletePublicationsBody struct {
	WorkspaceID  string                       `json:"workspace_id" minLength:"1" doc:"Workspace that owns all selected posts."`
	Confirm      bool                         `json:"confirm" doc:"Explicit confirmation of permanent deletion."`
	Publications []BatchDeletePublicationItem `json:"publications" minItems:"1" maxItems:"100" nullable:"false" doc:"One entry per post with its id and expected_revision from the version you reviewed."`
}

type BatchDeletePublicationFailure struct {
	ID      string `json:"id"`
	Status  int    `json:"status"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

type BatchDeletePublicationsResult struct {
	Deleted    int                             `json:"deleted"`
	DeletedIDs []string                        `json:"deleted_ids" nullable:"false"`
	Failed     []BatchDeletePublicationFailure `json:"failed" nullable:"false"`
}

type BatchDeletePublicationsInput struct{ Body BatchDeletePublicationsBody }
type BatchDeletePublicationsOutput struct{ Body BatchDeletePublicationsResult }

func (h *PublicationHandler) batchDeletePublications(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "batch-delete-publications",
		Method:      http.MethodPost,
		Path:        "/publications/batch-delete",
		Summary:     "Delete up to 100 posts",
		Description: "Permanently remove posts and their variants from one workspace. Published posts stay on social networks. Each post is checked independently. Inspect failed for posts that were not deleted.",
		Tags:        []string{tagPublications},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403},
	}, func(ctx context.Context, input *BatchDeletePublicationsInput) (*BatchDeletePublicationsOutput, error) {
		body := input.Body
		body.WorkspaceID = strings.TrimSpace(body.WorkspaceID)
		if err := requireWorkspaceLevel(ctx, h.db, body.WorkspaceID, middleware.GetUserID(ctx), workspaceaccess.LevelEdit); err != nil {
			return nil, err
		}
		if !body.Confirm {
			return nil, huma.Error400BadRequest("Confirm that you want to delete these posts. This cannot be undone.")
		}
		return &BatchDeletePublicationsOutput{Body: h.publicationApplication().batchDelete(ctx, h.db, body)}, nil
	})
}

// Resolve gives invalid selections a 400 even when Huma also finds a schema
// violation, such as a fractional revision. No item runs before validation.
func (input *BatchDeletePublicationsInput) Resolve(huma.Context) []error {
	if err := input.Body.validateSelection(); err != nil {
		return []error{err}
	}
	return nil
}

func (body BatchDeletePublicationsBody) validateSelection() error {
	if strings.TrimSpace(body.WorkspaceID) == "" {
		return huma.Error400BadRequest(errWorkspaceIDRequired)
	}
	if len(body.Publications) == 0 || len(body.Publications) > 100 {
		return huma.Error400BadRequest("Select between 1 and 100 posts.")
	}
	seen := make(map[string]bool, len(body.Publications))
	for _, item := range body.Publications {
		if strings.TrimSpace(item.ID) == "" || publicationPathID(item.ID) != item.ID || seen[item.ID] {
			return huma.Error400BadRequest("Provide each post ID exactly once, without URL encoding.")
		}
		seen[item.ID] = true
		if err := drafts.RequireExpectedRevision(item.ExpectedRevision); err != nil {
			return err
		}
	}
	return nil
}

func (commands publicationApplication) batchDelete(ctx context.Context, db bun.IDB, body BatchDeletePublicationsBody) BatchDeletePublicationsResult {
	result := BatchDeletePublicationsResult{DeletedIDs: []string{}, Failed: []BatchDeletePublicationFailure{}}
	for _, item := range body.Publications {
		if err := ctx.Err(); err != nil {
			result.Failed = append(result.Failed, batchDeleteFailure(item.ID, err))
			continue
		}
		if err := commands.deleteInWorkspace(ctx, db, body.WorkspaceID, item.ID, item.ExpectedRevision); err != nil {
			result.Failed = append(result.Failed, batchDeleteFailure(item.ID, err))
			continue
		}
		result.DeletedIDs = append(result.DeletedIDs, item.ID)
	}
	result.Deleted = len(result.DeletedIDs)
	return result
}

func batchDeleteFailure(id string, err error) BatchDeletePublicationFailure {
	const fallback = "Could not delete this post. Try again."
	mapped := publicationMutationHTTPError(err, fallback)
	var conflict *drafts.ConflictError
	var problem *ErrorModel
	switch {
	case errors.As(mapped, &conflict):
		return BatchDeletePublicationFailure{id, http.StatusConflict, drafts.ConflictCode, "This post changed elsewhere. Review it before deleting it."}
	case errors.As(mapped, &problem) && problem.Status < 500:
		return BatchDeletePublicationFailure{id, problem.Status, problem.Code, problem.Detail}
	default:
		return BatchDeletePublicationFailure{id, http.StatusServiceUnavailable, problemServiceUnavailable, fallback}
	}
}
