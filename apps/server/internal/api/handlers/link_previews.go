package handlers

import (
	"context"
	"net/http"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/platform"
)

// linkPreviewFetcher is replaced in tests so they never touch the network.
var linkPreviewFetcher = platform.FetchLinkPreview

type LinkPreviewHandler struct {
	auth middleware.Authenticator
}

func NewLinkPreviewHandler(auth middleware.Authenticator) *LinkPreviewHandler {
	return &LinkPreviewHandler{auth: auth}
}

type LinkPreviewInput struct {
	URL string `query:"url" required:"true" doc:"http(s) page URL to read Open Graph metadata from"`
}

type LinkPreviewBody struct {
	URL         string `json:"url" doc:"Requested page URL"`
	Title       string `json:"title,omitempty" doc:"Open Graph title"`
	Description string `json:"description,omitempty" doc:"Open Graph description"`
	ImageURL    string `json:"image_url,omitempty" doc:"Absolute http(s) preview image URL"`
	SiteName    string `json:"site_name,omitempty" doc:"Open Graph site name"`
}

type LinkPreviewOutput struct {
	Body LinkPreviewBody
}

func (h *LinkPreviewHandler) RegisterRoutes(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "get-link-preview",
		Method:      http.MethodGet,
		Path:        "/link-previews",
		Summary:     "Read link card metadata for a URL",
		Description: "Returns Open Graph metadata for a post link card. An unreachable page returns only the URL.",
		Tags:        []string{tagPosts},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{422},
	}, func(ctx context.Context, input *LinkPreviewInput) (*LinkPreviewOutput, error) {
		if err := platform.ValidateLinkURL(ctx, input.URL); err != nil {
			return nil, huma.Error422UnprocessableEntity("url must be a public http or https URL")
		}
		out := &LinkPreviewOutput{Body: LinkPreviewBody{URL: input.URL}}
		preview, err := linkPreviewFetcher(ctx, input.URL)
		if err != nil {
			return out, nil
		}
		out.Body = LinkPreviewBody{
			URL:         input.URL,
			Title:       preview.Title,
			Description: preview.Description,
			ImageURL:    preview.ImageURL,
			SiteName:    preview.SiteName,
		}
		return out, nil
	})
}
