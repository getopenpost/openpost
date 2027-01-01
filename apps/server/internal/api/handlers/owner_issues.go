package handlers

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/services/ownerissues"
)

type ListOwnerIssuesInput struct {
	Feedback bool   `query:"feedback"`
	Source   string `query:"source" enum:"github,posthog,diagnostic,browser,unverified,manual,cloud"`
	State    string `query:"state" enum:"active,open,acknowledged,watching,resolved"`
	Priority string `query:"priority" enum:"urgent,high,normal,low"`
	UserID   string `query:"user_id" maxLength:"96"`
	Search   string `query:"search" maxLength:"160"`
	Offset   int    `query:"offset" minimum:"0" maximum:"1000000"`
}
type ListOwnerIssuesOutput struct {
	Body struct {
		Issues            []ownerissues.OwnerIssue `json:"issues"`
		More              bool                     `json:"more"`
		GitHubSyncedAt    *time.Time               `json:"github_synced_at,omitempty"`
		GitHubUnavailable bool                     `json:"github_unavailable,omitempty"`
	}
}
type OwnerIssueInput struct {
	ID string `path:"id" maxLength:"96"`
}
type OwnerIssueOutput struct{ Body ownerissues.OwnerIssueDetail }
type CreateOwnerIssueInput struct {
	Body struct {
		Feedback bool   `json:"feedback,omitempty"`
		Title    string `json:"title" minLength:"1" maxLength:"240"`
		Summary  string `json:"summary,omitempty" maxLength:"4000"`
		UserID   string `json:"user_id,omitempty" maxLength:"96"`
		Priority string `json:"priority,omitempty" enum:"urgent,high,normal,low"`
	}
}
type TriageOwnerIssueInput struct {
	ID   string `path:"id" maxLength:"96"`
	Body ownerissues.OwnerIssueChange
}
type OwnerIssueSavedOutput struct {
	Body struct {
		ID string `json:"id"`
	}
}

func issueError(err error) error {
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return huma.Error404NotFound("Issue or customer not found")
	case errors.Is(err, ownerissues.ErrInvalid):
		return huma.Error400BadRequest("Check the issue details")
	default:
		return huma.Error500InternalServerError("Could not access the issue queue")
	}
}

func (h *OwnerHandler) registerIssues(api huma.API) {
	huma.Register(api, h.operation(api, "list-owner-issues", http.MethodGet, "/issues", "List owner issues or voluntary feedback"),
		func(ctx context.Context, in *ListOwnerIssuesInput) (*ListOwnerIssuesOutput, error) {
			out := &ListOwnerIssuesOutput{}
			var err error
			out.Body.Issues, out.Body.More, err = ownerissues.List(ctx, h.db, ownerissues.Filter{
				Feedback: in.Feedback, Source: in.Source, State: in.State, Priority: in.Priority, UserID: in.UserID, Search: in.Search, Offset: in.Offset,
			})
			if err != nil {
				return nil, issueError(err)
			}
			if !in.Feedback && (in.Source == "" || in.Source == "github") {
				out.Body.GitHubSyncedAt, out.Body.GitHubUnavailable, err = ownerissues.GitHubStatus(ctx, h.db)
				if err != nil {
					return nil, issueError(err)
				}
			}
			return out, nil
		})
	huma.Register(api, h.operation(api, "get-owner-issue", http.MethodGet, "/issues/{id}", "Read an issue and private triage history"),
		func(ctx context.Context, in *OwnerIssueInput) (*OwnerIssueOutput, error) {
			detail, err := ownerissues.Get(ctx, h.db, in.ID)
			if err != nil {
				return nil, issueError(err)
			}
			return &OwnerIssueOutput{Body: detail}, nil
		})
	huma.Register(api, h.operation(api, "create-owner-issue", http.MethodPost, "/issues", "Log an issue"),
		func(ctx context.Context, in *CreateOwnerIssueInput) (*OwnerIssueSavedOutput, error) {
			source := "manual"
			if in.Body.Feedback {
				source = "feedback"
			}
			id, err := ownerissues.Create(ctx, h.db, middleware.GetUserID(ctx), ownerissues.Input{
				Source: source,
				Title:  in.Body.Title, Summary: in.Body.Summary, UserID: in.Body.UserID, Priority: in.Body.Priority,
			})
			if err != nil {
				return nil, issueError(err)
			}
			out := &OwnerIssueSavedOutput{}
			out.Body.ID = id
			return out, nil
		})
	huma.Register(api, h.operation(api, "triage-owner-issue", http.MethodPatch, "/issues/{id}", "Update triage or add a private note"),
		func(ctx context.Context, in *TriageOwnerIssueInput) (*OwnerIssueSavedOutput, error) {
			if err := ownerissues.Triage(ctx, h.db, in.ID, middleware.GetUserID(ctx), in.Body); err != nil {
				return nil, issueError(err)
			}
			out := &OwnerIssueSavedOutput{}
			out.Body.ID = in.ID
			return out, nil
		})
}
