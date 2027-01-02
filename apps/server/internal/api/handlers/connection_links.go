package handlers

import (
	"context"
	"net/http"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/services/publishingconnections"
	"github.com/openpost/backend/internal/services/ratelimit"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/weblink"
)

type CreateConnectionLinkInput struct {
	Body struct {
		WorkspaceID string   `json:"workspace_id" minLength:"1"`
		Platforms   []string `json:"platforms" minItems:"1" maxItems:"16" uniqueItems:"true"`
		Days        int      `json:"days" minimum:"1" maximum:"7"`
	}
}
type CreatedConnectionLink struct {
	NoStore string `header:"Cache-Control"`
	Body    struct {
		ID    string `json:"id"`
		Token string `json:"token" doc:"Shown once. Share in the URL fragment only."`
	}
}
type ConnectionLinkList struct {
	NoStore string `header:"Cache-Control"`
	Body    []publishingconnections.LinkInfo
}
type RevokeConnectionLinkInput struct {
	Body struct {
		WorkspaceID string `json:"workspace_id" minLength:"1"`
		ID          string `json:"id" format:"uuid"`
	}
}
type PreviewConnectionLinkInput struct {
	Body struct {
		Token string `json:"token" pattern:"^[0-9a-f]{64}$"`
	}
}
type ConnectionLinkPreview struct {
	NoStore string `header:"Cache-Control"`
	Body    publishingconnections.LinkPreview
}
type StartConnectionLinkInput struct {
	Body struct {
		Token    string `json:"token" pattern:"^[0-9a-f]{64}$"`
		Platform string `json:"platform" minLength:"1" maxLength:"64"`
		Browser  string `json:"browser" format:"uuid" doc:"Random nonce kept in the recipient tab. Never put this in the URL."`
	}
}
type ConnectionLinkLaunch struct {
	NoStore string `header:"Cache-Control"`
	Body    struct {
		AuthURL weblink.Target `json:"auth_url"`
	}
}
type LinkCallback struct {
	State   string `json:"state" format:"uuid"`
	Browser string `json:"browser" format:"uuid"`
}
type ReviewConnectionLinkInput struct{ Body LinkCallback }
type ConnectionLinkReview struct {
	NoStore string `header:"Cache-Control"`
	Body    publishingconnections.LinkReview
}
type ConfirmConnectionLinkInput struct {
	Body struct {
		LinkCallback
		Confirmation string `json:"confirmation" pattern:"^[0-9a-f]{64}$"`
	}
}

func (h *OAuthHandler) registerConnectionLinks(api huma.API, s publishingconnections.Service) {
	// Guesses at a link count here. The service counts valid links against the
	// provider's key, which one person could otherwise use up from many networks.
	limitVisitor := middleware.LimitNetwork(api, ratelimit.NewShared(h.db), ratelimit.Per("connection-link", 60, 10*time.Minute))
	op := func(id, method, path, summary string, management bool) huma.Operation {
		o := huma.Operation{OperationID: id, Method: method, Path: "/connection-links" + path, Summary: summary, Tags: []string{tagAccounts}, MaxBodyBytes: 4096, Errors: []int{400, 403, 409, 502}}
		if management {
			o.Description = "Requires a workspace editor or administrator signed in through a browser."
			o.Security = middleware.SessionOnlySecurity
			o.Middlewares = huma.Middlewares{middleware.AuthMiddleware(api, h.auth)}
		} else {
			o.Description = "Requires an unexpired connection link or its recipient browser challenge. Grants no workspace access."
			o.Security = []map[string][]string{}
			o.Errors = append(o.Errors, http.StatusTooManyRequests)
			o.Middlewares = huma.Middlewares{limitVisitor}
		}
		return o
	}
	actor := func(ctx context.Context) workspaceaccess.ActorFacts {
		return workspaceActor(ctx, middleware.GetUserID(ctx))
	}
	huma.Register(api, op("create-connection-link", http.MethodPost, "", "Create a single-use client connection link", true), func(ctx context.Context, in *CreateConnectionLinkInput) (*CreatedConnectionLink, error) {
		id, token, err := s.CreateLink(ctx, actor(ctx), in.Body.WorkspaceID, in.Body.Platforms, in.Body.Days)
		if err != nil {
			return nil, zernioError(ctx, err)
		}
		out := &CreatedConnectionLink{NoStore: "no-store"}
		out.Body.ID, out.Body.Token = id, token
		return out, nil
	})
	huma.Register(api, op("list-connection-links", http.MethodGet, "", "List recent client connection links", true), func(ctx context.Context, in *ZernioWorkspaceInput) (*ConnectionLinkList, error) {
		rows, err := s.Links(ctx, actor(ctx), in.WorkspaceID)
		if err != nil {
			return nil, zernioError(ctx, err)
		}
		return &ConnectionLinkList{NoStore: "no-store", Body: rows}, nil
	})
	huma.Register(api, op("revoke-connection-link", http.MethodPost, "/revoke", "Revoke a client connection link", true), func(ctx context.Context, in *RevokeConnectionLinkInput) (*struct{}, error) {
		return nil, zernioError(ctx, s.RevokeLink(ctx, actor(ctx), in.Body.WorkspaceID, in.Body.ID))
	})
	huma.Register(api, op("preview-connection-link", http.MethodPost, "/preview", "Show the receiving workspace and allowed networks", false), func(ctx context.Context, in *PreviewConnectionLinkInput) (*ConnectionLinkPreview, error) {
		preview, err := s.PreviewLink(ctx, in.Body.Token)
		if err != nil {
			return nil, zernioError(ctx, err)
		}
		return &ConnectionLinkPreview{NoStore: "no-store", Body: preview}, nil
	})
	huma.Register(api, op("start-connection-link", http.MethodPost, "/start", "Start a client connection", false), func(ctx context.Context, in *StartConnectionLinkInput) (*ConnectionLinkLaunch, error) {
		redirect, err := s.StartLink(ctx, in.Body.Token, in.Body.Platform, in.Body.Browser, h.frontendURL)
		if err != nil {
			return nil, zernioError(ctx, err)
		}
		out := &ConnectionLinkLaunch{NoStore: "no-store"}
		out.Body.AuthURL = redirect
		return out, nil
	})
	huma.Register(api, op("review-connection-link", http.MethodPost, "/review", "Review the accounts before sharing access", false), func(ctx context.Context, in *ReviewConnectionLinkInput) (*ConnectionLinkReview, error) {
		review, err := s.ReviewLink(ctx, in.Body.Browser, in.Body.State)
		if err != nil {
			return nil, zernioError(ctx, err)
		}
		return &ConnectionLinkReview{NoStore: "no-store", Body: review}, nil
	})
	huma.Register(api, op("confirm-connection-link", http.MethodPost, "/confirm", "Connect only the accounts the client reviewed", false), func(ctx context.Context, in *ConfirmConnectionLinkInput) (*struct{}, error) {
		return nil, zernioError(ctx, s.ConfirmLink(ctx, in.Body.Browser, in.Body.State, in.Body.Confirmation))
	})
}
