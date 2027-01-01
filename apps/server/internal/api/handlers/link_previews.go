package handlers

import (
	"context"
	"net/http"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/ratelimit"
)

// linkPreviewFetcher is replaced in tests so they never touch the network.
var linkPreviewFetcher = platform.FetchLinkPreview

// linkPreviewBudget bounds the requests this process makes to other people's
// websites. Each replica has its own connections, so each counts for itself.
var linkPreviewBudget = ratelimit.Budget{Name: "link-preview", Total: 600, PerCaller: 60, Window: time.Minute}

type LinkPreviewHandler struct {
	auth    middleware.Authenticator
	limiter *ratelimit.Limiter
}

func NewLinkPreviewHandler(auth middleware.Authenticator) *LinkPreviewHandler {
	return &LinkPreviewHandler{auth: auth, limiter: ratelimit.New()}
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
		Errors:      []int{422, 429},
	}, func(ctx context.Context, input *LinkPreviewInput) (*LinkPreviewOutput, error) {
		if err := platform.ValidateLinkURL(ctx, input.URL); err != nil {
			return nil, huma.Error422UnprocessableEntity("url must be a public http or https URL")
		}
		if !h.limiter.Spend(middleware.UserCaller(ctx), linkPreviewBudget) {
			return nil, huma.Error429TooManyRequests("too many link previews; try again in a minute")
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
