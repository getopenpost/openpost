package handlers

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/services/analytics"
	"github.com/openpost/backend/internal/services/search"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

type SearchInput struct {
	WorkspaceID string        `query:"workspace_id" required:"true"`
	Text        string        `query:"q" required:"true" minLength:"1" maxLength:"200" doc:"Words to look for. Every word must match the start of a word. Accents and case do not matter. Quotes ask for a phrase and a minus leaves a word out."`
	Kinds       []search.Kind `query:"kind" enum:"post,message,note,link,media,account" doc:"Only these kinds. Repeat or separate with commas."`
	Platform    string        `query:"platform" maxLength:"64" doc:"Only posts, messages and accounts of this network"`
	From        string        `query:"from" format:"date-time" doc:"Only what happened at or after this time"`
	Before      string        `query:"before" format:"date-time" doc:"Only what happened before this time"`
	Sort        string        `query:"sort" enum:"best,newest" default:"best"`
	Limit       int           `query:"limit" minimum:"1" maximum:"200" default:"20" doc:"Results in each group"`
}

type SearchOutput struct{ Body search.Findings }

type searchHandler struct {
	db      *bun.DB
	service *search.Service
}

func RegisterSearchRoutes(api huma.API, db *bun.DB, auth middleware.Authenticator) {
	h := newSearchHandler(db)
	huma.Register(api, huma.Operation{
		OperationID: "search-workspace", Method: http.MethodGet, Path: "/search",
		Summary:     "Search a workspace",
		Description: "Finds posts (with their thread parts and each network's own text), messages, notes, links, media and accounts in stored state. Returns what the caller may read directly: notes need edit access, and a review-only approver finds only the posts in their review scope.",
		Tags:        []string{tagWorkspaces}, Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, auth)}, Errors: []int{400, 403, 500},
	}, h.search)
}

func newSearchHandler(db *bun.DB) searchHandler {
	return searchHandler{db: db, service: search.New(db)}
}

func (h searchHandler) search(ctx context.Context, input *SearchInput) (*SearchOutput, error) {
	userID := middleware.GetUserID(ctx)
	access, err := h.access(ctx, input.WorkspaceID, userID)
	if err != nil {
		return nil, err
	}
	query := search.Query{
		WorkspaceID: strings.TrimSpace(input.WorkspaceID), Text: strings.TrimSpace(input.Text), Kinds: input.Kinds,
		Platform: strings.TrimSpace(input.Platform), Sort: input.Sort, Limit: input.Limit,
	}
	for _, bound := range []struct {
		value, name string
		target      *time.Time
	}{{input.From, "from", &query.From}, {input.Before, "before", &query.Before}} {
		if *bound.target, err = parseOptionalRFC3339(bound.value); err != nil {
			return nil, huma.Error400BadRequest(bound.name + " must use RFC3339")
		}
	}
	answer, err := h.service.Search(ctx, access, query)
	if err != nil {
		return nil, huma.Error500InternalServerError("could not search this workspace")
	}
	// Results belong to analytics, so review-only and token reads never carry them.
	if access.ReviewerID == "" && middleware.GetSessionID(ctx) != "" {
		if err := h.attachResults(ctx, query.WorkspaceID, answer); err != nil {
			return nil, err
		}
	}
	return &SearchOutput{Body: answer}, nil
}

// access repeats the rules of the direct reads: everyone may read what they can
// list, notes need edit access, and a review-only approver keeps their scope.
func (h searchHandler) access(ctx context.Context, workspaceID, userID string) (search.Access, error) {
	reviewOnly, err := requireReviewScope(ctx, h.db, workspaceID, userID)
	if err != nil {
		return search.Access{}, err
	}
	if reviewOnly {
		return search.Access{ReviewerID: userID}, nil
	}
	if err := requireWorkspaceLevel(ctx, h.db, workspaceID, userID, workspaceaccess.LevelRead); err != nil {
		return search.Access{}, err
	}
	access := search.Access{}
	if access.Edit, err = workspaceEditAllowed(ctx, h.db, workspaceID, userID); err != nil {
		return search.Access{}, huma.Error500InternalServerError(errValidateWorkspaceAccess)
	}
	if middleware.GetInstallationID(ctx) != "" {
		var accountIDs []string
		if err := h.db.NewSelect().Table("social_accounts").Column("id").Where("workspace_id = ?", workspaceID).Scan(ctx, &accountIDs); err != nil {
			return search.Access{}, huma.Error500InternalServerError("could not read account grants")
		}
		if access.Accounts, err = grantedExternalAccountIDs(ctx, h.db, workspaceID, accountIDs); err != nil {
			return search.Access{}, err
		}
	}
	return access, nil
}

func (h searchHandler) attachResults(ctx context.Context, workspaceID string, answer search.Findings) error {
	at := slices.IndexFunc(answer.Groups, func(group search.FindingGroup) bool { return group.Kind == search.KindPost })
	if at < 0 {
		return nil
	}
	posts := answer.Groups[at].Results
	postByRendition := map[string]string{}
	for _, post := range posts {
		if post.Status != "published" {
			continue
		}
		for renditionID, postID := range post.Renditions() {
			postByRendition[renditionID] = postID
		}
	}
	headlines, err := analytics.LoadHeadlines(ctx, h.db, workspaceID, postByRendition)
	if err != nil {
		return huma.Error500InternalServerError("could not load the results of these posts")
	}
	for index := range posts {
		if headline, ok := headlines[posts[index].ID]; ok {
			posts[index].Metric = &search.FindingMetric{Kind: headline.Kind, Value: headline.Value}
		}
	}
	return nil
}
