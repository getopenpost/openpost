package handlers

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/config"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

const reviewInboxLimit = 100

// Approve-all outcomes, one per requested item.
const (
	reviewApprovalApproved       = "approved"
	reviewApprovalChanged        = "changed"
	reviewApprovalAlreadyDecided = "already_decided"
	reviewApprovalUnavailable    = "unavailable"
)

// reviewDecisionRecorded is the outcome of a decision that was just written.
const reviewDecisionRecorded = "recorded"

type PublicationReviewInboxInput struct {
	WorkspaceID string `query:"workspace_id" required:"true" minLength:"1"`
}
type PublicationReviewInboxBody struct {
	Items   []PublicationReviewResponse `json:"items" doc:"Reviews assigned to the caller that still await a decision, oldest first"`
	HasMore bool                        `json:"has_more" doc:"More pending reviews exist beyond this page of 100"`
}
type PublicationReviewInboxOutput struct{ Body PublicationReviewInboxBody }

type PublicationReviewApprovalItem struct {
	PublicationID string `json:"publication_id" minLength:"1"`
	ReviewID      string `json:"review_id" minLength:"1"`
	ExpectedEpoch int    `json:"expected_epoch" minimum:"1"`
}
type PublicationReviewApprovalsInput struct {
	Body struct {
		WorkspaceID string                          `json:"workspace_id" minLength:"1"`
		Items       []PublicationReviewApprovalItem `json:"items" minItems:"1" maxItems:"50"`
	}
}
type PublicationReviewApprovalResult struct {
	PublicationID string                     `json:"publication_id"`
	ReviewID      string                     `json:"review_id"`
	Outcome       string                     `json:"outcome" enum:"approved,changed,already_decided,unavailable" doc:"changed: the post was edited after it was sent and stays blocked. unavailable: not found or not assigned to the caller."`
	Review        *PublicationReviewResponse `json:"review,omitempty" doc:"Present when approved or already_decided"`
}
type PublicationReviewApprovalsBody struct {
	Results []PublicationReviewApprovalResult `json:"results" doc:"One result per requested item, in request order"`
}
type PublicationReviewApprovalsOutput struct {
	Body PublicationReviewApprovalsBody
}

type PublicationReviewBatchItem struct {
	ID               string `json:"id" minLength:"1"`
	ExpectedRevision int    `json:"expected_revision" minimum:"1"`
}
type PublicationReviewBatchInput struct {
	Body struct {
		WorkspaceID  string                       `json:"workspace_id" minLength:"1"`
		ReviewerID   string                       `json:"reviewer_id" minLength:"1"`
		Note         string                       `json:"note" maxLength:"4000"`
		Publications []PublicationReviewBatchItem `json:"publications" minItems:"1" maxItems:"20"`
	}
}
type PublicationReviewBatchBody struct {
	Reviews []PublicationReviewResponse `json:"reviews" doc:"One review per requested post, in request order"`
}
type PublicationReviewBatchOutput struct{ Body PublicationReviewBatchBody }

func (h *PublicationHandler) registerPublicationReviewBatches(api huma.API) {
	auth := huma.Middlewares{middleware.AuthMiddleware(api, h.auth)}
	huma.Register(api, huma.Operation{OperationID: "list-assigned-publication-reviews", Method: http.MethodGet, Path: "/publication-reviews", Summary: "List the posts waiting for your approval", Tags: []string{tagPublications}, Middlewares: auth, Errors: []int{400, 403, 503}}, h.listAssignedPublicationReviews)
	huma.Register(api, huma.Operation{OperationID: "approve-publication-reviews", Method: http.MethodPost, Path: "/publication-reviews/approvals", Summary: "Approve several submitted versions at once", Tags: []string{tagPublications}, MaxBodyBytes: 32768, Middlewares: auth, Errors: []int{400, 503}}, h.approvePublicationReviews)
	huma.Register(api, huma.Operation{OperationID: "request-publication-reviews", Method: http.MethodPost, Path: "/publication-reviews", Summary: "Send several posts to a client for required approval", Tags: []string{tagPublications}, MaxBodyBytes: 32768, Middlewares: auth, Errors: []int{400, 403, 404, 409, 503}}, h.requestPublicationReviews)
}

func (h *PublicationHandler) listAssignedPublicationReviews(ctx context.Context, input *PublicationReviewInboxInput) (*PublicationReviewInboxOutput, error) {
	if !config.ClientReviewsEnabled() {
		return nil, errClientReviewsDisabled()
	}
	userID := middleware.GetUserID(ctx)
	workspaceID := strings.TrimSpace(input.WorkspaceID)
	if err := requireWorkspaceLevel(ctx, h.db, workspaceID, userID, workspaceaccess.LevelApprove); err != nil {
		return nil, err
	}
	// Only the publication's current, undecided epoch is actionable.
	var reviews []models.PublicationReview
	if err := h.db.NewSelect().Model(&reviews).Column(reviewListColumns...).
		Join("JOIN publications AS publication ON publication.review_id = publication_review.id AND publication.review_epoch = publication_review.epoch").
		Where("publication_review.workspace_id = ? AND publication.workspace_id = ?", workspaceID, workspaceID).
		Where("publication_review.reviewer_id = ? AND publication_review.decision = ''", userID).
		Where("publication.review_state = 'pending'").
		Order("publication_review.created_at ASC", "publication_review.id ASC").
		Limit(reviewInboxLimit + 1).Scan(ctx); err != nil {
		return nil, huma.Error500InternalServerError("list pending reviews")
	}
	body := PublicationReviewInboxBody{Items: make([]PublicationReviewResponse, 0, min(len(reviews), reviewInboxLimit)), HasMore: len(reviews) > reviewInboxLimit}
	for _, review := range reviews[:min(len(reviews), reviewInboxLimit)] {
		// The join guarantees this is the publication's current review.
		item, err := reviewResponse(review, &models.Publication{ReviewID: review.ID, ReviewEpoch: review.Epoch})
		if err != nil {
			return nil, huma.Error500InternalServerError("list pending reviews")
		}
		body.Items = append(body.Items, item)
	}
	if err := nameReviewSenders(ctx, h.db, pointersTo(body.Items)...); err != nil {
		return nil, huma.Error500InternalServerError("list pending reviews")
	}
	return &PublicationReviewInboxOutput{Body: body}, nil
}

func (h *PublicationHandler) approvePublicationReviews(ctx context.Context, input *PublicationReviewApprovalsInput) (*PublicationReviewApprovalsOutput, error) {
	if !config.ClientReviewsEnabled() {
		return nil, errClientReviewsDisabled()
	}
	userID := middleware.GetUserID(ctx)
	workspaceID := strings.TrimSpace(input.Body.WorkspaceID)
	order, err := sortedUniqueIndexes(input.Body.Items, func(item PublicationReviewApprovalItem) string { return item.PublicationID })
	if err != nil {
		return nil, err
	}
	results := make([]PublicationReviewApprovalResult, len(input.Body.Items))
	err = h.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		approvedByAuthor := map[string][]string{}
		for _, index := range order {
			item := input.Body.Items[index]
			result, review, err := h.approveOnePublicationReviewTx(ctx, tx, userID, workspaceID, item)
			if err != nil {
				return err
			}
			results[index] = result
			if result.Outcome == reviewApprovalApproved {
				approvedByAuthor[review.RequestedBy] = append(approvedByAuthor[review.RequestedBy], review.ID)
			}
		}
		if h.notifications != nil && len(approvedByAuthor) > 0 {
			var client models.User
			if err := tx.NewSelect().Model(&client).Column("display_name", "username").Where("id = ?", userID).Scan(ctx); err != nil {
				return err
			}
			name := cmp.Or(strings.TrimSpace(client.DisplayName), strings.TrimSpace(client.Username))
			if err := h.notifyBatchApprovalsTx(ctx, tx, reviewDecider{UserID: userID}, name, workspaceID, approvedByAuthor); err != nil {
				return err
			}
		}
		decided := make([]*PublicationReviewResponse, 0, len(results))
		for _, result := range results {
			if result.Review != nil {
				decided = append(decided, result.Review)
			}
		}
		return nameReviewSenders(ctx, tx, decided...)
	})
	if err != nil {
		return nil, publicationMutationHTTPError(err, "approve post reviews")
	}
	return &PublicationReviewApprovalsOutput{Body: PublicationReviewApprovalsBody{Results: results}}, nil
}

// approveOnePublicationReviewTx approves one item of a batch for a signed-in client.
func (h *PublicationHandler) approveOnePublicationReviewTx(ctx context.Context, tx bun.Tx, userID, workspaceID string, item PublicationReviewApprovalItem) (PublicationReviewApprovalResult, models.PublicationReview, error) {
	result := PublicationReviewApprovalResult{PublicationID: item.PublicationID, ReviewID: item.ReviewID}
	outcome, response, err := h.decideOnePublicationReviewTx(ctx, tx, reviewDecider{UserID: userID}, publicationReviewDecision{PublicationID: item.PublicationID, ReviewID: item.ReviewID, WorkspaceID: workspaceID, ExpectedEpoch: item.ExpectedEpoch, Decision: "approved"}, false)
	if err != nil {
		return result, models.PublicationReview{}, err
	}
	result.Outcome = outcome
	if outcome == reviewDecisionRecorded {
		result.Outcome = reviewApprovalApproved
	}
	if response == nil {
		return result, models.PublicationReview{}, nil
	}
	result.Review = response
	return result, response.PublicationReview, nil
}

// decideOnePublicationReviewTx runs the single-decision path inside a
// savepoint, so an item that is changed or unavailable leaves no writes and
// does not abort the others. Unexpected failures abort the whole request.
func (h *PublicationHandler) decideOnePublicationReviewTx(ctx context.Context, tx bun.Tx, decider reviewDecider, input publicationReviewDecision, notify bool) (string, *PublicationReviewResponse, error) {
	if _, err := tx.ExecContext(ctx, "SAVEPOINT publication_review_decision"); err != nil {
		return "", nil, err
	}
	response, written, err := h.decidePublicationReviewTx(ctx, tx, decider, input, notify)
	if err == nil {
		if _, err := tx.ExecContext(ctx, "RELEASE SAVEPOINT publication_review_decision"); err != nil {
			return "", nil, err
		}
		if written {
			return reviewDecisionRecorded, &response, nil
		}
		return reviewApprovalAlreadyDecided, &response, nil
	}
	outcome, known := reviewApprovalOutcome(err)
	if !known {
		return "", nil, err
	}
	if _, err := tx.ExecContext(ctx, "ROLLBACK TO SAVEPOINT publication_review_decision"); err != nil {
		return "", nil, err
	}
	return outcome, nil, nil
}

func reviewApprovalOutcome(err error) (string, bool) {
	switch {
	case errors.Is(err, errReviewDecided):
		return reviewApprovalAlreadyDecided, true
	case errors.Is(err, errReviewSuperseded), errors.Is(err, errReviewNotPending):
		return reviewApprovalChanged, true
	case errors.Is(err, errReviewAccessDenied), errors.Is(err, errReviewNotAssigned),
		errors.Is(err, errPublicationNotFound), errors.Is(err, errPublicationNotEditable),
		errors.Is(err, errPublicationAlreadyProcessing):
		return reviewApprovalUnavailable, true
	}
	var status huma.StatusError
	if errors.As(err, &status) && status.GetStatus() >= 400 && status.GetStatus() < 500 {
		return reviewApprovalUnavailable, true
	}
	return "", false
}

func (h *PublicationHandler) notifyBatchApprovalsTx(ctx context.Context, tx bun.Tx, decider reviewDecider, name, workspaceID string, approvedByAuthor map[string][]string) error {
	if h.notifications == nil || len(approvedByAuthor) == 0 {
		return nil
	}
	authors := make([]string, 0, len(approvedByAuthor))
	for author := range approvedByAuthor {
		authors = append(authors, author)
	}
	slices.Sort(authors)
	for _, author := range authors {
		outcome, err := notifications.NewPostReviewBatchOutcome(notifications.PostReviewBatchFacts{RecipientUserID: author, WorkspaceID: workspaceID, State: "approved", ReviewIDs: approvedByAuthor[author], ActorName: name, ThroughLink: decider.LinkID != ""})
		if err != nil {
			return err
		}
		if err := h.notifications.RecordWithDB(ctx, tx, outcome); err != nil {
			return err
		}
	}
	return nil
}

func (h *PublicationHandler) requestPublicationReviews(ctx context.Context, input *PublicationReviewBatchInput) (*PublicationReviewBatchOutput, error) {
	if !config.ClientReviewsEnabled() {
		return nil, errClientReviewsDisabled()
	}
	userID := middleware.GetUserID(ctx)
	workspaceID := strings.TrimSpace(input.Body.WorkspaceID)
	order, err := sortedUniqueIndexes(input.Body.Publications, func(item PublicationReviewBatchItem) string { return item.ID })
	if err != nil {
		return nil, err
	}
	reviews := make([]PublicationReviewResponse, len(input.Body.Publications))
	err = h.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		created := false
		for _, index := range order {
			item := input.Body.Publications[index]
			single := &PublicationReviewInput{PathID: item.ID}
			single.Body.ExpectedRevision = item.ExpectedRevision
			single.Body.ReviewerID = input.Body.ReviewerID
			single.Body.Note = input.Body.Note
			review, isNew, err := h.requestPublicationReviewTx(ctx, tx, userID, workspaceID, "", single, false)
			if err != nil {
				return identifyBatchPost(item.ID, err)
			}
			reviews[index] = review
			created = created || isNew
		}
		if err := nameReviewSenders(ctx, tx, pointersTo(reviews)...); err != nil {
			return err
		}
		if !created || h.notifications == nil {
			return nil
		}
		ids := make([]string, 0, len(reviews))
		for _, review := range reviews {
			ids = append(ids, review.ID)
		}
		outcome, err := notifications.NewPostReviewBatchOutcome(notifications.PostReviewBatchFacts{RecipientUserID: reviews[0].ReviewerID, WorkspaceID: workspaceID, State: "pending", ReviewIDs: ids})
		if err != nil {
			return err
		}
		return h.notifications.RecordWithDB(ctx, tx, outcome)
	})
	if err != nil {
		return nil, publicationMutationHTTPError(err, "request post reviews")
	}
	return &PublicationReviewBatchOutput{Body: PublicationReviewBatchBody{Reviews: reviews}}, nil
}

// nameReviewSenders fills requested_by_name, so the reviewer can see who sent
// a post without reading the team list. It uses the name notifications use for
// a person: the display name, else the username. It never falls back to the
// email address, which the approver role is not otherwise shown.
func nameReviewSenders(ctx context.Context, db bun.IDB, reviews ...*PublicationReviewResponse) error {
	if len(reviews) == 0 {
		return nil
	}
	senderIDs := make([]string, 0, len(reviews))
	for _, review := range reviews {
		senderIDs = append(senderIDs, review.RequestedBy)
	}
	var senders []models.User
	if err := db.NewSelect().Model(&senders).Column("id", "display_name", "username").Where("id IN (?)", bun.List(senderIDs)).Scan(ctx); err != nil {
		return err
	}
	names := make(map[string]string, len(senders))
	for _, sender := range senders {
		names[sender.ID] = cmp.Or(strings.TrimSpace(sender.DisplayName), strings.TrimSpace(sender.Username))
	}
	for _, review := range reviews {
		review.RequestedByName = names[review.RequestedBy]
	}
	return nil
}

func pointersTo[T any](items []T) []*T {
	pointers := make([]*T, len(items))
	for index := range items {
		pointers[index] = &items[index]
	}
	return pointers
}

// identifyBatchPost names the post that failed a batch. Revision conflicts
// already carry the post identity in their metadata.
func identifyBatchPost(publicationID string, err error) error {
	var status huma.StatusError
	if !errors.As(err, &status) || status.GetStatus() != http.StatusConflict {
		return err
	}
	if errors.Is(err, errPublicationNotFound) {
		return err
	}
	var model *huma.ErrorModel
	if errors.As(err, &model) {
		return huma.Error409Conflict(fmt.Sprintf("post %s: %s", publicationID, model.Detail))
	}
	return err
}

// sortedUniqueIndexes orders items by publication ID so every batch takes
// publication locks in the same order, and rejects duplicates.
func sortedUniqueIndexes[T any](items []T, key func(T) string) ([]int, error) {
	order := make([]int, len(items))
	for index := range items {
		order[index] = index
	}
	slices.SortStableFunc(order, func(a, b int) int { return strings.Compare(key(items[a]), key(items[b])) })
	for position := 1; position < len(order); position++ {
		if key(items[order[position]]) == key(items[order[position-1]]) {
			return nil, huma.Error400BadRequest("each post can appear only once in a batch")
		}
	}
	return order, nil
}
