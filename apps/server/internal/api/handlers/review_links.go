package handlers

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/config"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/ratelimit"
	"github.com/openpost/backend/internal/services/reviewlinks"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

type ReviewLinkPosts struct {
	WorkspaceID  string                       `json:"workspace_id" minLength:"1"`
	Note         string                       `json:"note" maxLength:"4000"`
	Publications []PublicationReviewBatchItem `json:"publications" minItems:"1" maxItems:"20"`
}
type CreateReviewLinkInput struct {
	Body struct {
		ReviewLinkPosts
		Days int `json:"days,omitempty" minimum:"1" maximum:"30" default:"14" doc:"How long the link works"`
	}
}
type CreatedReviewLink struct {
	NoStore string `header:"Cache-Control"`
	Body    struct {
		ID        string    `json:"id"`
		Token     string    `json:"token" doc:"Shown once. Share in the URL fragment only."`
		ExpiresAt time.Time `json:"expires_at"`
	}
}
type ResendReviewLinkInput struct {
	PathID string `path:"id" format:"uuid"`
	Body   ReviewLinkPosts
}
type ListReviewLinksInput struct {
	WorkspaceID   string `query:"workspace_id" required:"true" minLength:"1"`
	PublicationID string `query:"publication_id" doc:"Only links this post was last sent through"`
}
type ReviewLinkList struct {
	NoStore string `header:"Cache-Control"`
	Body    []reviewlinks.ReviewLinkInfo
}
type StopReviewLinkInput struct {
	PathID string `path:"id" format:"uuid"`
	Body   struct {
		WorkspaceID string `json:"workspace_id" minLength:"1"`
	}
}
type ReviewLinkToken struct {
	Token string `json:"token" pattern:"^[0-9a-f]{64}$"`
}
type OpenReviewLinkInput struct{ Body ReviewLinkToken }
type ReviewLinkPage struct {
	Status    string                           `json:"status" enum:"open,finished,stopped,expired,unavailable"`
	Workspace *reviewlinks.ReviewLinkWorkspace `json:"workspace,omitempty" doc:"Present while the link is open or finished"`
	ExpiresAt time.Time                        `json:"expires_at,omitzero"`
	Items     []reviewlinks.ReviewLinkItem     `json:"items" nullable:"false" doc:"The posts sent through this link, in the order they go out. Empty unless the link is open."`
}
type ReviewLinkHeaders struct {
	NoStore  string `header:"Cache-Control"`
	Referrer string `header:"Referrer-Policy"`
	Robots   string `header:"X-Robots-Tag"`
}
type OpenReviewLinkOutput struct {
	ReviewLinkHeaders
	Body ReviewLinkPage
}
type ReviewLinkDecisionItem struct {
	ReviewID string `json:"review_id" minLength:"1" maxLength:"64"`
	Epoch    int    `json:"epoch" minimum:"1" doc:"The version the person was shown"`
}
type DecideReviewLinkInput struct {
	Body struct {
		ReviewLinkToken
		Name     string                   `json:"name" minLength:"1" maxLength:"80" doc:"Who is answering. Kept with the decision; never verified."`
		Decision string                   `json:"decision" enum:"approved,changes_requested"`
		Feedback string                   `json:"feedback,omitempty" maxLength:"4000"`
		Items    []ReviewLinkDecisionItem `json:"items" minItems:"1" maxItems:"50"`
	}
}
type ReviewLinkDecisionResult struct {
	ReviewID string `json:"review_id"`
	Outcome  string `json:"outcome" enum:"recorded,changed,already_decided,unavailable" doc:"changed: the post is no longer the version that was shown, and nothing was recorded"`
}
type DecideReviewLinkOutput struct {
	ReviewLinkHeaders
	Body struct {
		Results []ReviewLinkDecisionResult `json:"results" nullable:"false"`
	}
}

func publicReviewLinkHeaders() ReviewLinkHeaders {
	return ReviewLinkHeaders{NoStore: "no-store", Referrer: "no-referrer", Robots: "noindex, nofollow"}
}

func (h *PublicationHandler) registerReviewLinks(api huma.API) {
	team := func(id, method, path, summary string) huma.Operation {
		return huma.Operation{OperationID: id, Method: method, Path: "/review-links" + path, Summary: summary, Tags: []string{tagPublications}, MaxBodyBytes: 32768, Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)}, Errors: []int{400, 403, 404, 409, 410, 503}}
	}
	public := func(id, path, summary string) huma.Operation {
		return huma.Operation{OperationID: id, Method: http.MethodPost, Path: "/review-links" + path, Summary: summary, Tags: []string{tagPublications}, MaxBodyBytes: 32768, Security: []map[string][]string{}, Description: "Requires a review link. Signed-in credentials are ignored, and the link grants nothing else.", Errors: []int{400, 410, 429}}
	}
	huma.Register(api, team("create-review-link", http.MethodPost, "", "Send posts for approval through a link"), h.createReviewLink)
	huma.Register(api, team("list-review-links", http.MethodGet, "", "List recent review links"), h.listReviewLinks)
	huma.Register(api, team("resend-review-link", http.MethodPost, "/{id}/posts", "Send new versions through an open review link"), h.resendReviewLink)
	huma.Register(api, team("stop-review-link", http.MethodPost, "/{id}/stop", "Stop a review link"), h.stopReviewLink)
	huma.Register(api, public("open-review-link", "/open", "Show the posts sent through a review link"), h.openReviewLink)
	huma.Register(api, public("decide-review-link", "/decide", "Approve posts or ask for changes through a review link"), h.decideReviewLink)
}

func reviewLinkError(err error, operation string) error {
	switch {
	case errors.Is(err, reviewlinks.ErrUnavailable):
		return huma.Error410Gone(err.Error())
	case errors.Is(err, reviewlinks.ErrBrowserRequired), errors.Is(err, reviewlinks.ErrNotAllowed):
		return huma.Error403Forbidden(err.Error())
	default:
		return publicationMutationHTTPError(err, operation)
	}
}

func (h *PublicationHandler) createReviewLink(ctx context.Context, input *CreateReviewLinkInput) (*CreatedReviewLink, error) {
	out := &CreatedReviewLink{NoStore: "no-store"}
	err := h.sendThroughReviewLink(ctx, input.Body.ReviewLinkPosts, func(ctx context.Context, tx bun.Tx, userID, workspaceID string) (string, error) {
		link, token, err := reviewlinks.Create(ctx, tx, userID, workspaceID, input.Body.Days)
		out.Body.ID, out.Body.Token, out.Body.ExpiresAt = link.ID, token, link.ExpiresAt
		return link.ID, err
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

func (h *PublicationHandler) resendReviewLink(ctx context.Context, input *ResendReviewLinkInput) (*struct{}, error) {
	return nil, h.sendThroughReviewLink(ctx, input.Body, func(ctx context.Context, tx bun.Tx, _, workspaceID string) (string, error) {
		link, err := reviewlinks.Reopen(ctx, tx, workspaceID, input.PathID)
		return link.ID, err
	})
}

// sendThroughReviewLink submits posts to a link in one transaction, so a post
// that cannot be sent leaves no half-filled link behind.
func (h *PublicationHandler) sendThroughReviewLink(ctx context.Context, input ReviewLinkPosts, open func(context.Context, bun.Tx, string, string) (string, error)) error {
	if !config.ClientReviewsEnabled() {
		return errClientReviewsDisabled()
	}
	userID, workspaceID := middleware.GetUserID(ctx), strings.TrimSpace(input.WorkspaceID)
	order, err := sortedUniqueIndexes(input.Publications, func(item PublicationReviewBatchItem) string { return item.ID })
	if err != nil {
		return err
	}
	if err := reviewlinks.AuthorizeSender(ctx, h.db, workspaceActor(ctx, userID), workspaceID); err != nil {
		return reviewLinkError(err, "send posts through a link")
	}
	err = h.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockWorkspace(ctx, tx, workspaceID); err != nil {
			return err
		}
		if err := reviewlinks.AuthorizeSender(ctx, tx, workspaceActor(ctx, userID), workspaceID); err != nil {
			return err
		}
		linkID, err := open(ctx, tx, userID, workspaceID)
		if err != nil {
			return err
		}
		for _, index := range order {
			item := input.Publications[index]
			single := &PublicationReviewInput{PathID: item.ID}
			single.Body.ExpectedRevision, single.Body.Note = item.ExpectedRevision, reviewlinks.CleanNote(input.Note)
			review, _, err := h.requestPublicationReviewTx(ctx, tx, userID, workspaceID, linkID, single, false)
			if err != nil {
				return identifyBatchPost(item.ID, err)
			}
			if err := reviewlinks.Record(ctx, tx, reviewlinks.Event{LinkID: linkID, WorkspaceID: workspaceID, Action: reviewlinks.ActionSent, PublicationID: review.PublicationID, ReviewID: review.ID, Epoch: review.Epoch, ActorID: userID}); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return reviewLinkError(err, "send posts through a link")
	}
	return nil
}

func (h *PublicationHandler) listReviewLinks(ctx context.Context, input *ListReviewLinksInput) (*ReviewLinkList, error) {
	workspaceID := strings.TrimSpace(input.WorkspaceID)
	if err := requireWorkspaceLevel(ctx, h.db, workspaceID, middleware.GetUserID(ctx), workspaceaccess.LevelEdit); err != nil {
		return nil, err
	}
	links, err := reviewlinks.List(ctx, h.db, workspaceID, strings.TrimSpace(input.PublicationID))
	if err != nil {
		return nil, huma.Error500InternalServerError("list review links")
	}
	return &ReviewLinkList{NoStore: "no-store", Body: links}, nil
}

func (h *PublicationHandler) stopReviewLink(ctx context.Context, input *StopReviewLinkInput) (*struct{}, error) {
	userID, workspaceID := middleware.GetUserID(ctx), strings.TrimSpace(input.Body.WorkspaceID)
	if err := requireWorkspaceLevel(ctx, h.db, workspaceID, userID, workspaceaccess.LevelEdit); err != nil {
		return nil, err
	}
	if err := reviewlinks.Stop(ctx, h.db, userID, workspaceID, input.PathID); err != nil {
		return nil, huma.Error500InternalServerError("stop review link")
	}
	return nil, nil
}

// allowReviewLinkUse bounds guesses and floods. The limiter keeps only hashes
// of its keys, for as long as the window lasts.
func (h *PublicationHandler) allowReviewLinkUse(ctx context.Context, action, token string, perAddress, perLink int) error {
	const window = 10 * time.Minute
	if h.linkLimiter.Allow(ratelimit.Per("review-link-"+action, perAddress, window), middleware.NetworkCaller(ctx)) && h.linkLimiter.Allow(ratelimit.Per("review-link-"+action, perLink, window), ratelimit.Grant(token)) {
		return nil
	}
	return huma.Error429TooManyRequests("too many tries; wait a few minutes and try again")
}

func (h *PublicationHandler) openReviewLink(ctx context.Context, input *OpenReviewLinkInput) (*OpenReviewLinkOutput, error) {
	if err := h.allowReviewLinkUse(ctx, "open", input.Body.Token, 120, 240); err != nil {
		return nil, err
	}
	failed := func() (*OpenReviewLinkOutput, error) {
		return nil, huma.Error500InternalServerError("open review link")
	}
	out := &OpenReviewLinkOutput{ReviewLinkHeaders: publicReviewLinkHeaders(), Body: ReviewLinkPage{Status: reviewlinks.StatusUnavailable, Items: []reviewlinks.ReviewLinkItem{}}}
	link, err := reviewlinks.ByToken(ctx, h.db, input.Body.Token)
	if errors.Is(err, reviewlinks.ErrUnavailable) {
		return out, nil
	}
	if err != nil {
		return failed()
	}
	if out.Body.Status, err = link.Status(ctx, h.db); err != nil {
		return failed()
	}
	if out.Body.Status != reviewlinks.StatusOpen && out.Body.Status != reviewlinks.StatusFinished {
		return out, nil
	}
	workspace, err := link.Workspace(ctx, h.db, h.mediaSigner)
	if err != nil {
		return failed()
	}
	out.Body.Workspace = &workspace
	if out.Body.Status == reviewlinks.StatusFinished {
		return out, nil
	}
	if out.Body.Items, err = link.Items(ctx, h.db, h.mediaSigner); err != nil {
		return failed()
	}
	if len(out.Body.Items) == 0 {
		// Every post was deleted or sent on to someone else.
		out.Body.Status = reviewlinks.StatusFinished
		return out, nil
	}
	out.Body.ExpiresAt = link.ExpiresAt
	if err := link.MarkOpened(ctx, h.db); err != nil {
		return failed()
	}
	return out, nil
}

func (h *PublicationHandler) decideReviewLink(ctx context.Context, input *DecideReviewLinkInput) (*DecideReviewLinkOutput, error) {
	if err := h.allowReviewLinkUse(ctx, "decide", input.Body.Token, 60, 120); err != nil {
		return nil, err
	}
	name, feedback := reviewlinks.CleanName(input.Body.Name), reviewlinks.CleanNote(input.Body.Feedback)
	if name == "" {
		return nil, huma.Error400BadRequest("enter your name")
	}
	if input.Body.Decision == reviewlinks.ActionChangesRequested && (feedback == "" || len(input.Body.Items) != 1) {
		return nil, huma.Error400BadRequest("describe the changes you need on one post")
	}
	if input.Body.Decision == reviewlinks.ActionApproved {
		feedback = ""
	}
	link, err := reviewlinks.ByToken(ctx, h.db, input.Body.Token)
	if err != nil {
		return nil, reviewLinkError(err, "decide post review")
	}
	out := &DecideReviewLinkOutput{ReviewLinkHeaders: publicReviewLinkHeaders()}
	err = h.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		out.Body.Results, err = h.decideReviewLinkTx(ctx, tx, link, name, input.Body.Decision, feedback, input.Body.Items)
		return err
	})
	if err != nil {
		return nil, reviewLinkError(err, "decide post review")
	}
	return out, nil
}

func (h *PublicationHandler) decideReviewLinkTx(ctx context.Context, tx bun.Tx, link reviewlinks.Link, name, decision, feedback string, items []ReviewLinkDecisionItem) ([]ReviewLinkDecisionResult, error) {
	link, err := link.Lock(ctx, tx)
	if err != nil {
		return nil, err
	}
	status, err := link.Status(ctx, tx)
	if err != nil {
		return nil, err
	}
	// A finished link still answers a repeated request, so a lost response to
	// the last approval does not read as a failure. It records nothing new.
	if status != reviewlinks.StatusOpen && status != reviewlinks.StatusFinished {
		return nil, reviewlinks.ErrUnavailable
	}
	reviews, err := link.Reviews(ctx, tx)
	if err != nil {
		return nil, err
	}
	posts := make(map[string]string, len(reviews))
	for _, review := range reviews {
		posts[review.ID] = review.PublicationID
	}
	order, err := sortedUniqueIndexes(items, func(item ReviewLinkDecisionItem) string { return posts[item.ReviewID] + "/" + item.ReviewID })
	if err != nil {
		return nil, err
	}
	decider := reviewDecider{LinkID: link.ID, LinkWorkspaceID: link.WorkspaceID, TypedName: name}
	results := make([]ReviewLinkDecisionResult, len(items))
	approvedByAuthor := map[string][]string{}
	for _, index := range order {
		item := items[index]
		results[index] = ReviewLinkDecisionResult{ReviewID: item.ReviewID, Outcome: reviewApprovalChanged}
		postID := posts[item.ReviewID]
		if postID == "" {
			// A newer version, another reviewer or a deletion replaced it.
			continue
		}
		outcome, response, err := h.decideOnePublicationReviewTx(ctx, tx, decider, publicationReviewDecision{PublicationID: postID, ReviewID: item.ReviewID, WorkspaceID: link.WorkspaceID, ExpectedEpoch: item.Epoch, Decision: decision, Feedback: feedback}, len(items) == 1)
		if err != nil {
			return nil, err
		}
		results[index].Outcome = outcome
		if outcome != reviewDecisionRecorded {
			continue
		}
		approvedByAuthor[response.RequestedBy] = append(approvedByAuthor[response.RequestedBy], response.ID)
		if err := reviewlinks.Record(ctx, tx, reviewlinks.Event{LinkID: link.ID, WorkspaceID: link.WorkspaceID, Action: decision, PublicationID: postID, ReviewID: item.ReviewID, Epoch: item.Epoch, TypedName: name}); err != nil {
			return nil, err
		}
	}
	if len(items) > 1 {
		if err := h.notifyBatchApprovalsTx(ctx, tx, decider, name, link.WorkspaceID, approvedByAuthor); err != nil {
			return nil, err
		}
	}
	return results, link.FinishIfAnswered(ctx, tx)
}
