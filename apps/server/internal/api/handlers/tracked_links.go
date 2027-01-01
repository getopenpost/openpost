package handlers

import (
	"context"
	"errors"
	"net/http"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/services/trackedlinks"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

type TrackedLinkListInput struct {
	WorkspaceID string `path:"workspace_id"`
	Query       string `query:"q" maxLength:"200" doc:"Match title, campaign, tag, destination or short URL"`
	Origin      string `query:"origin" enum:"standalone,post" doc:"Only links created in the library, API or imports (standalone) or in the post composer (post)"`
	Limit       int    `query:"limit" default:"50" minimum:"1" maximum:"200"`
	Offset      int    `query:"offset" minimum:"0"`
}
type TrackedLinkLibraryOutput struct {
	Body trackedlinks.TrackedLinkLibrary
}
type TrackedLinkCreateInput struct {
	WorkspaceID string `path:"workspace_id"`
	Body        struct {
		RequestID string                          `json:"request_id" minLength:"1" maxLength:"200" doc:"Stable ID for safe retries"`
		Links     []trackedlinks.TrackedLinkInput `json:"links" minItems:"1" maxItems:"100" nullable:"false"`
	}
}
type TrackedLinkCreateOutput struct {
	Body struct {
		Links []trackedlinks.TrackedLink `json:"links" nullable:"false" doc:"Created links in request order"`
	}
}
type TrackedLinkUpdateInput struct {
	WorkspaceID string `path:"workspace_id"`
	ID          string `path:"id"`
	Body        trackedlinks.TrackedLinkUpdate
}
type TrackedLinkOutput struct{ Body trackedlinks.TrackedLink }
type LinkDomainManageInput struct {
	WorkspaceID string `path:"workspace_id"`
	Body        struct {
		Action   string `json:"action" enum:"add,verify,default,disable"`
		Hostname string `json:"hostname" minLength:"1" maxLength:"253"`
	}
}
type LinkDomainOutput struct{ Body trackedlinks.LinkDomain }
type TrackedLinkQRInput struct {
	WorkspaceID string `path:"workspace_id"`
	ID          string `path:"id"`
	Format      string `query:"format" enum:"png,svg" default:"png"`
}
type TrackedLinkQROutput struct {
	Body struct {
		DataURL string `json:"data_url"`
	}
}

type LinkSiteIconInput struct {
	WorkspaceID string `path:"workspace_id"`
	Host        string `path:"host" maxLength:"253" doc:"Destination host of a link in this Workspace"`
	Version     string `query:"v" maxLength:"64" doc:"Version from icon_url. A matching version is cached for a year"`
}
type LinkSiteIconOutput struct {
	ContentType         string `header:"Content-Type"`
	CacheControl        string `header:"Cache-Control"`
	XContentTypeOptions string `header:"X-Content-Type-Options"`
	Body                []byte
}

type trackedLinkHandler struct {
	db      *bun.DB
	service *trackedlinks.Service
}

func RegisterTrackedLinkRoutes(api huma.API, db *bun.DB, auth middleware.Authenticator, cfg trackedlinks.Config) {
	h := trackedLinkHandler{db: db, service: trackedlinks.NewService(db, cfg)}
	path := "/workspaces/{workspace_id}/links"
	middlewares := huma.Middlewares{middleware.AuthMiddleware(api, auth)}
	tags := []string{tagWorkspaces}
	huma.Register(api, huma.Operation{OperationID: "list-tracked-links", Method: http.MethodGet, Path: path, Summary: "List tracked links, domains and the monthly allowance", Tags: tags, Middlewares: middlewares, Errors: []int{403, 500}}, h.list)
	huma.Register(api, huma.Operation{OperationID: "create-tracked-links", Method: http.MethodPost, Path: path, Summary: "Create tracked links", Description: "Creates every link or none. Repeating a request_id with the same links returns the first result.", Tags: tags, Middlewares: middlewares, MaxBodyBytes: 4 * 1024 * 1024, Errors: []int{400, 402, 403, 409, 500}}, h.create)
	huma.Register(api, huma.Operation{OperationID: "update-tracked-link", Method: http.MethodPatch, Path: path + "/{id}", Summary: "Update a tracked link", Description: "Replaces every editable field. A locked link keeps its destinations, but its details, expiry and status can change.", Tags: tags, Middlewares: middlewares, MaxBodyBytes: 128 * 1024, Errors: []int{400, 403, 404, 409, 500}}, h.update)
	huma.Register(api, huma.Operation{OperationID: "manage-link-domain", Method: http.MethodPost, Path: path + "/domains", Summary: "Add, verify, choose or disable a link domain", Description: "Requires Workspace admin access. Verification checks the TXT record, the CNAME record and HTTPS. Disabling a domain stops its links immediately.", Tags: tags, Middlewares: middlewares, MaxBodyBytes: 4 * 1024, Errors: []int{400, 402, 403, 404, 409, 500}}, h.manageDomain)
	huma.Register(api, huma.Operation{OperationID: "get-tracked-link-qr", Method: http.MethodGet, Path: path + "/{id}/qr", Summary: "Get a QR code for a tracked link", Tags: tags, Middlewares: middlewares, Errors: []int{400, 403, 404, 500}}, h.qr)
	huma.Register(api, huma.Operation{OperationID: "get-link-site-icon", Method: http.MethodGet, Path: path + "/icons/{host}", Summary: "Read the stored icon of a site your links point to", Responses: map[string]*huma.Response{"200": {Description: "PNG site icon", Content: map[string]*huma.MediaType{"image/png": {Schema: &huma.Schema{Type: "string", Format: "binary"}}}}}, Tags: tags, Middlewares: middlewares, Errors: []int{403, 404, 500}}, h.siteIcon)
}

func (h trackedLinkHandler) access(ctx context.Context, workspaceID string, level workspaceaccess.Level) error {
	return requireWorkspaceLevel(ctx, h.db, workspaceID, middleware.GetUserID(ctx), level)
}

func trackedLinkError(err error, fallback string) error {
	switch {
	case errors.Is(err, trackedlinks.ErrInvalid):
		return huma.Error400BadRequest(err.Error())
	case errors.Is(err, trackedlinks.ErrNotFound):
		return huma.Error404NotFound(err.Error())
	case errors.Is(err, trackedlinks.ErrConflict):
		return huma.Error409Conflict(err.Error())
	case errors.Is(err, trackedlinks.ErrQuota):
		return huma.NewError(http.StatusPaymentRequired, err.Error())
	default:
		return huma.Error500InternalServerError(fallback)
	}
}

func (h trackedLinkHandler) list(ctx context.Context, input *TrackedLinkListInput) (*TrackedLinkLibraryOutput, error) {
	if err := h.access(ctx, input.WorkspaceID, workspaceaccess.LevelRead); err != nil {
		return nil, err
	}
	administer, err := workspaceAdminAllowed(ctx, h.db, input.WorkspaceID, middleware.GetUserID(ctx))
	if err != nil {
		return nil, huma.Error500InternalServerError(errValidateWorkspaceAccess)
	}
	library, err := h.service.Library(ctx, input.WorkspaceID, trackedlinks.ListOptions{Actor: middleware.Actor(ctx), Query: input.Query, Origin: input.Origin, Limit: input.Limit, Offset: input.Offset}, administer)
	if err != nil {
		return nil, trackedLinkError(err, "could not load tracked links")
	}
	return &TrackedLinkLibraryOutput{Body: library}, nil
}

func (h trackedLinkHandler) create(ctx context.Context, input *TrackedLinkCreateInput) (*TrackedLinkCreateOutput, error) {
	if err := h.access(ctx, input.WorkspaceID, workspaceaccess.LevelEdit); err != nil {
		return nil, err
	}
	links, err := h.service.Create(ctx, input.WorkspaceID, middleware.GetUserID(ctx), input.Body.RequestID, input.Body.Links)
	if err != nil {
		return nil, trackedLinkError(err, "could not create tracked links")
	}
	out := &TrackedLinkCreateOutput{}
	out.Body.Links = links
	return out, nil
}

func (h trackedLinkHandler) update(ctx context.Context, input *TrackedLinkUpdateInput) (*TrackedLinkOutput, error) {
	if err := h.access(ctx, input.WorkspaceID, workspaceaccess.LevelEdit); err != nil {
		return nil, err
	}
	link, err := h.service.Update(ctx, input.WorkspaceID, input.ID, input.Body)
	if err != nil {
		return nil, trackedLinkError(err, "could not update this link")
	}
	return &TrackedLinkOutput{Body: link}, nil
}

func (h trackedLinkHandler) manageDomain(ctx context.Context, input *LinkDomainManageInput) (*LinkDomainOutput, error) {
	if err := h.access(ctx, input.WorkspaceID, workspaceaccess.LevelAdminister); err != nil {
		return nil, err
	}
	domain, err := h.service.ManageDomain(ctx, input.WorkspaceID, middleware.GetUserID(ctx), input.Body.Action, input.Body.Hostname)
	if err != nil {
		return nil, trackedLinkError(err, "could not update this domain")
	}
	return &LinkDomainOutput{Body: domain}, nil
}

func (h trackedLinkHandler) siteIcon(ctx context.Context, input *LinkSiteIconInput) (*LinkSiteIconOutput, error) {
	if err := h.access(ctx, input.WorkspaceID, workspaceaccess.LevelRead); err != nil {
		return nil, err
	}
	icon, err := h.service.SiteIcon(ctx, input.WorkspaceID, input.Host)
	if err != nil {
		return nil, trackedLinkError(err, "could not load this icon")
	}
	cache := "private, max-age=3600"
	if input.Version == icon.Digest {
		cache = "private, max-age=31536000, immutable"
	}
	return &LinkSiteIconOutput{ContentType: "image/png", CacheControl: cache, XContentTypeOptions: "nosniff", Body: icon.PNG}, nil
}

func (h trackedLinkHandler) qr(ctx context.Context, input *TrackedLinkQRInput) (*TrackedLinkQROutput, error) {
	if err := h.access(ctx, input.WorkspaceID, workspaceaccess.LevelRead); err != nil {
		return nil, err
	}
	link, err := h.service.Get(ctx, input.WorkspaceID, input.ID)
	if err != nil {
		return nil, trackedLinkError(err, "could not load this link")
	}
	out := &TrackedLinkQROutput{}
	if out.Body.DataURL, err = trackedlinks.QRDataURL(link.ShortURL, input.Format); err != nil {
		return nil, trackedLinkError(err, "could not create the QR code")
	}
	return out, nil
}
