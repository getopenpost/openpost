package handlers

import (
	"context"
	"errors"
	"net/http"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/services/trackedlinks"
	"github.com/uptrace/bun"
)

type LinkReportInput struct {
	WorkspaceID   string `path:"workspace_id"`
	LinkID        string `query:"link_id"`
	PublicationID string `query:"publication_id"`
	Days          int    `query:"days" default:"30" doc:"7, 30, 90 or 365 calendar days. Daily totals only beyond 30 days."`
}
type LinkReportOutput struct {
	Body trackedlinks.TrackedLinkReport
}

func RegisterLinkReportRoutes(api huma.API, db *bun.DB, auth middleware.Authenticator) {
	huma.Register(api, huma.Operation{OperationID: "get-link-report", Method: http.MethodGet, Path: "/workspaces/{workspace_id}/links/report", Summary: "Read tracked clicks for a Workspace, link or post", Tags: []string{tagWorkspaces}, Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, auth)}, Errors: []int{400, 403, 404, 500}}, func(ctx context.Context, in *LinkReportInput) (*LinkReportOutput, error) {
		if err := requireWorkspaceLevel(ctx, db, in.WorkspaceID, middleware.GetUserID(ctx), workspaceEditOrRead(false)); err != nil {
			return nil, err
		}
		report, err := trackedlinks.Report(ctx, db, trackedlinks.ReportFilter{Actor: middleware.Actor(ctx), WorkspaceID: in.WorkspaceID, LinkID: in.LinkID, PublicationID: in.PublicationID, Days: in.Days})
		switch {
		case errors.Is(err, trackedlinks.ErrNotFound):
			return nil, huma.Error404NotFound("Link or post not found")
		case errors.Is(err, trackedlinks.ErrInvalid):
			return nil, huma.Error400BadRequest("Choose a link or a post and 7, 30, 90 or 365 days")
		case err != nil:
			return nil, huma.Error500InternalServerError("Could not load link results")
		}
		return &LinkReportOutput{Body: report}, nil
	})
}
