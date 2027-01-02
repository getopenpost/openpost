package handlers

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/google/uuid"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/config"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/openpost/backend/internal/services/publicationtracking"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

type PublicationReviewInput struct {
	PathID string `path:"id"`
	Body   struct {
		ExpectedRevision int    `json:"expected_revision" minimum:"1"`
		ReviewerID       string `json:"reviewer_id" minLength:"1"`
		Note             string `json:"note" maxLength:"4000"`
	}
}
type PublicationReviewDecisionInput struct {
	PathID   string `path:"id"`
	ReviewID string `path:"review_id"`
	Body     struct {
		ExpectedEpoch int    `json:"expected_epoch" minimum:"1"`
		Decision      string `json:"decision" enum:"approved,changes_requested"`
		Feedback      string `json:"feedback" maxLength:"4000"`
	}
}
type PublicationReviewResponse struct {
	models.PublicationReview
	RequestedByName string              `json:"requested_by_name" doc:"Display name of the team member who sent this version, or their username. Empty when they have set neither."`
	Snapshot        PublicationResponse `json:"snapshot"`
	Current         bool                `json:"current"`
}
type PublicationReviewOutput struct{ Body PublicationReviewResponse }
type PublicationReviewsOutput struct{ Body []PublicationReviewResponse }

func reviewResponse(review models.PublicationReview, post *models.Publication) (PublicationReviewResponse, error) {
	response := PublicationReviewResponse{PublicationReview: review, Current: post.ReviewID == review.ID && post.ReviewEpoch == review.Epoch}
	err := json.Unmarshal([]byte(review.SnapshotJSON), &response.Snapshot)
	return response, err
}

func (h *PublicationHandler) registerPublicationReviews(api huma.API) {
	huma.Register(api, huma.Operation{OperationID: "request-publication-review", Method: http.MethodPost, Path: "/publications/{id}/reviews", Summary: "Send this version to a client for required approval", Tags: []string{tagPublications}, MaxBodyBytes: 16384, Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)}, Errors: []int{403, 404, 409}}, h.requestPublicationReview)
	huma.Register(api, huma.Operation{OperationID: "decide-publication-review", Method: http.MethodPut, Path: "/publications/{id}/reviews/{review_id}", Summary: "Approve a submitted version or request changes", Tags: []string{tagPublications}, MaxBodyBytes: 16384, Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)}, Errors: []int{403, 404, 409}}, h.decidePublicationReview)
	huma.Register(api, huma.Operation{OperationID: "list-publication-reviews", Method: http.MethodGet, Path: "/publications/{id}/reviews", Summary: "Read the last 50 review requests and submitted versions", Tags: []string{tagPublications}, Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)}}, h.listPublicationReviews)
	h.registerPublicationReviewBatches(api)
	h.registerReviewLinks(api)
}

func (h *PublicationHandler) requestPublicationReview(ctx context.Context, input *PublicationReviewInput) (*PublicationReviewOutput, error) {
	if !config.ClientReviewsEnabled() {
		return nil, errClientReviewsDisabled()
	}
	userID := middleware.GetUserID(ctx)
	var response PublicationReviewResponse
	err := h.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		var err error
		response, _, err = h.requestPublicationReviewTx(ctx, tx, userID, "", "", input, true)
		if err != nil {
			return err
		}
		return nameReviewSenders(ctx, tx, &response)
	})
	if err != nil {
		return nil, publicationMutationHTTPError(err, "request post review")
	}
	return &PublicationReviewOutput{Body: response}, nil
}

func errClientReviewsDisabled() error {
	return huma.Error503ServiceUnavailable("client review admission is not enabled on this deployment")
}

// requestPublicationReviewTx sends one post for review inside the caller's
// transaction. A non-empty workspaceID confines it to that workspace. A
// non-empty linkID sends it through that review link instead of to a named
// client. It reports whether a new review was created; false means an exact
// replay.
func (h *PublicationHandler) requestPublicationReviewTx(ctx context.Context, tx bun.Tx, userID, workspaceID, linkID string, input *PublicationReviewInput, notify bool) (PublicationReviewResponse, bool, error) {
	post, err := h.loadAuthorizedPublicationForMutationTx(ctx, tx, input.PathID, func(postWorkspaceID string) error {
		if workspaceID != "" && postWorkspaceID != workspaceID {
			return errPublicationNotFound
		}
		decision, err := workspaceDecision(ctx, tx, postWorkspaceID, userID, workspaceaccess.LevelEdit)
		if err != nil {
			return err
		}
		if !decision.Allowed {
			return huma.Error403Forbidden("workspace edit access required")
		}
		return nil
	})
	if err != nil {
		return PublicationReviewResponse{}, false, err
	}
	prior, err := replayPublicationReviewTx(ctx, tx, post, userID, linkID, input)
	if err != nil {
		return PublicationReviewResponse{}, false, err
	}
	if prior != nil {
		return *prior, false, nil
	}
	review, err := h.preparePublicationReviewTx(ctx, tx, post, userID, linkID, input)
	if err != nil {
		return PublicationReviewResponse{}, false, err
	}
	if _, err := tx.NewInsert().Model(&review).Exec(ctx); err != nil {
		return PublicationReviewResponse{}, false, err
	}
	post.ReviewID = review.ID
	post.ReviewEpoch = review.Epoch
	post.ReviewState = "pending"
	post.Revision++
	post.UpdatedAt = review.CreatedAt
	if _, err := tx.NewUpdate().Model(post).WherePK().Exec(ctx); err != nil {
		return PublicationReviewResponse{}, false, err
	}
	if notify {
		if err := h.notifyPublicationReview(ctx, tx, review, review.ReviewerID, "pending"); err != nil {
			return PublicationReviewResponse{}, false, err
		}
	}
	response, err := reviewResponse(review, post)
	return response, true, err
}

// Review decision failures. Each maps to one HTTP status for the single
// decision and to one per-item outcome for approve-all.
var (
	errReviewAccessDenied = errors.New("client approval access required")
	errReviewNotAssigned  = errors.New("only the assigned client can decide this review")
	errReviewSuperseded   = errors.New("this post changed; ask the author to send a new review")
	errReviewDecided      = errors.New("this post already has a review decision; refresh to see it")
	errReviewNotPending   = errors.New("this post changed after it was reviewed; send it for review again")
)

func reviewDecisionHTTPError(err error) error {
	switch {
	case errors.Is(err, errReviewAccessDenied), errors.Is(err, errReviewNotAssigned):
		return huma.Error403Forbidden(err.Error())
	case errors.Is(err, errReviewSuperseded), errors.Is(err, errReviewDecided), errors.Is(err, errReviewNotPending):
		return huma.Error409Conflict(err.Error())
	default:
		return publicationMutationHTTPError(err, "decide post review")
	}
}

// reviewDecider is who answers a review: a signed-in client, or whoever holds
// the link it was sent through. The caller has locked and checked the link.
type reviewDecider struct {
	UserID, LinkID, LinkWorkspaceID, TypedName string
}

// holds reports whether this review was sent to the decider. approver says
// whether a signed-in decider is a client of the workspace.
func (d reviewDecider) holds(review models.PublicationReview, approver bool) bool {
	if d.LinkID != "" {
		return review.LinkID == d.LinkID
	}
	return approver && review.LinkID == "" && review.ReviewerID == d.UserID
}

type publicationReviewDecision struct {
	PublicationID, ReviewID, WorkspaceID string
	ExpectedEpoch                        int
	Decision, Feedback                   string
}

func (h *PublicationHandler) decidePublicationReview(ctx context.Context, input *PublicationReviewDecisionInput) (*PublicationReviewOutput, error) {
	userID := middleware.GetUserID(ctx)
	var response PublicationReviewResponse
	err := h.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		var err error
		response, _, err = h.decidePublicationReviewTx(ctx, tx, reviewDecider{UserID: userID}, publicationReviewDecision{PublicationID: input.PathID, ReviewID: input.ReviewID, ExpectedEpoch: input.Body.ExpectedEpoch, Decision: input.Body.Decision, Feedback: input.Body.Feedback}, true)
		if err != nil {
			return err
		}
		return nameReviewSenders(ctx, tx, &response)
	})
	if err != nil {
		return nil, reviewDecisionHTTPError(err)
	}
	return &PublicationReviewOutput{Body: response}, nil
}

// decidePublicationReviewTx records the assigned client's decision inside the
// caller's transaction. It reports whether it wrote; false means the same
// decision was already recorded and is returned as a replay.
func (h *PublicationHandler) decidePublicationReviewTx(ctx context.Context, tx bun.Tx, decider reviewDecider, input publicationReviewDecision, notify bool) (PublicationReviewResponse, bool, error) {
	post, review, err := h.loadAssignedPublicationReviewTx(ctx, tx, decider, input)
	if err != nil {
		return PublicationReviewResponse{}, false, err
	}
	feedback := strings.TrimSpace(input.Feedback)
	if review.Decision != "" {
		if review.Decision == input.Decision && review.Feedback == feedback {
			response, err := reviewResponse(review, post)
			return response, false, err
		}
		return PublicationReviewResponse{}, false, errReviewDecided
	}
	if post.ReviewState != "pending" {
		return PublicationReviewResponse{}, false, errReviewNotPending
	}
	if input.Decision == "changes_requested" && feedback == "" {
		return PublicationReviewResponse{}, false, huma.Error400BadRequest("describe the changes you need")
	}
	if input.Decision == "approved" {
		// An approval must cover what would publish; RequireReview rejects
		// any other version, so refuse it here rather than record a dead grant.
		same, err := reviewFingerprintsMatch(ctx, tx, post.ID, review.FingerprintsJSON)
		if err != nil {
			return PublicationReviewResponse{}, false, err
		}
		if !same {
			return PublicationReviewResponse{}, false, errReviewSuperseded
		}
	}
	review.Decision = input.Decision
	review.Feedback = feedback
	review.DecidedAt = time.Now().UTC()
	review.DecidedByName = decider.TypedName
	if _, err := tx.NewUpdate().Model(&review).Column("decision", "feedback", "decided_at", "decided_by_name").WherePK().Exec(ctx); err != nil {
		return PublicationReviewResponse{}, false, err
	}
	post.ReviewState = review.Decision
	post.Revision++
	post.UpdatedAt = review.DecidedAt
	if _, err := tx.NewUpdate().Model(post).WherePK().Exec(ctx); err != nil {
		return PublicationReviewResponse{}, false, err
	}
	if notify {
		if err := h.notifyPublicationReview(ctx, tx, review, review.RequestedBy, review.Decision); err != nil {
			return PublicationReviewResponse{}, false, err
		}
	}
	response, err := reviewResponse(review, post)
	return response, true, err
}

func reviewFingerprintsMatch(ctx context.Context, tx bun.Tx, publicationID, stored string) (bool, error) {
	current, err := publicationauth.ReviewFingerprints(ctx, tx, publicationID)
	if err != nil {
		return false, err
	}
	// jsonb re-serializes the stored value, so compare decoded snapshots.
	var submitted, now []publicationauth.Snapshot
	if err := json.Unmarshal([]byte(stored), &submitted); err != nil {
		return false, nil
	}
	if err := json.Unmarshal([]byte(current), &now); err != nil {
		return false, err
	}
	return slices.Equal(submitted, now), nil
}

type PublicationReviewsInput struct {
	PathID string `path:"id"`
}

// Both lists show the submitted snapshot. Fingerprints stay in the review transaction.
var reviewListColumns = []string{"id", "publication_id", "workspace_id", "requested_by", "reviewer_id", "epoch", "includes_schedule", "snapshot_json", "note", "decision", "feedback", "created_at", "decided_at", "link_id", "decided_by_name"}

func (h *PublicationHandler) listPublicationReviews(ctx context.Context, input *PublicationReviewsInput) (*PublicationReviewsOutput, error) {
	userID := middleware.GetUserID(ctx)
	var reviews []models.PublicationReview
	post, err := h.loadPublicationInReviewScope(ctx, input.PathID, userID)
	if err != nil {
		return nil, err
	}
	reviewOnly, err := requireReviewScope(ctx, h.db, post.WorkspaceID, userID)
	if err != nil {
		return nil, err
	}
	query := h.db.NewSelect().Model(&reviews).Column(reviewListColumns...).Where("publication_id = ?", post.ID).Limit(50)
	if reviewOnly {
		// Versions sent to another client are earlier drafts of this post.
		query = query.Where("reviewer_id = ?", userID)
	}
	if err := query.Order("created_at DESC").Scan(ctx); err != nil {
		return nil, err
	}
	response := make([]PublicationReviewResponse, 0, len(reviews))
	for _, review := range reviews {
		item, err := reviewResponse(review, post)
		if err != nil {
			return nil, err
		}
		response = append(response, item)
	}
	if err := nameReviewSenders(ctx, h.db, pointersTo(response)...); err != nil {
		return nil, err
	}
	return &PublicationReviewsOutput{Body: response}, nil
}

// Invalidate after authored changes, in the same transaction that owns the
// Publication lock. Schedule changes matter only when timing was submitted.
func (h *PublicationHandler) invalidatePublicationReviewTx(ctx context.Context, tx bun.Tx, post *models.Publication, domains []string) (bool, error) {
	if post.ReviewID == "" || len(domains) == 0 {
		return false, nil
	}
	var review models.PublicationReview
	if err := tx.NewSelect().Model(&review).Where("id = ?", post.ReviewID).Scan(ctx); err != nil {
		return false, err
	}
	changed := false
	for _, domain := range domains {
		if domain != "schedule" || review.IncludesSchedule {
			changed = true
		}
	}
	if !changed {
		return false, nil
	}
	// Keep authored times visible for the next review; remove only delivery jobs.
	if err := h.deletePendingPrimaryPublicationJobsTx(ctx, tx, post.ID); err != nil {
		return false, err
	}
	if _, err := tx.NewUpdate().Model((*models.Rendition)(nil)).Set("status = ?", models.RenditionStatusDraft).Where("publication_id = ? AND status = ?", post.ID, models.RenditionStatusScheduled).Exec(ctx); err != nil {
		return false, err
	}
	post.ReviewEpoch++
	post.ReviewState = "needs_review"
	post.Status = models.PublicationStatusDraft
	post.ActualRunAt = time.Time{}
	_, err := tx.NewUpdate().Model(post).Column("review_epoch", "review_state", "status", "actual_run_at").WherePK().Exec(ctx)
	return true, err
}

func (h *PublicationHandler) notifyPublicationReview(ctx context.Context, tx bun.Tx, review models.PublicationReview, recipientID, state string) error {
	if h.notifications == nil {
		return nil
	}
	outcome, err := notifications.NewPostReviewOutcome(notifications.PostReviewFacts{RecipientUserID: recipientID, WorkspaceID: review.WorkspaceID, PublicationID: review.PublicationID, ReviewID: review.ID, State: state, LinkName: review.DecidedByName})
	if err != nil {
		return err
	}
	return h.notifications.RecordWithDB(ctx, tx, outcome)
}

func replayPublicationReviewTx(ctx context.Context, tx bun.Tx, post *models.Publication, userID, linkID string, input *PublicationReviewInput) (*PublicationReviewResponse, error) {
	// Replay a lost submission response only for this exact submitted
	// version, author, reviewer, link and note. A later edit cannot reuse it,
	// and neither can a new link, which would then hold no post at all.
	if post.ReviewID != "" && post.Revision == input.Body.ExpectedRevision+1 && post.ReviewState == "pending" {
		var previous models.PublicationReview
		if err := tx.NewSelect().Model(&previous).Where("id = ?", post.ReviewID).Scan(ctx); err != nil {
			return nil, err
		}
		prior, err := reviewResponse(previous, post)
		if err != nil {
			return nil, err
		}
		if previous.RequestedBy == userID && previous.LinkID == linkID && previous.ReviewerID == strings.TrimSpace(input.Body.ReviewerID) && previous.Note == strings.TrimSpace(input.Body.Note) && prior.Snapshot.Revision == input.Body.ExpectedRevision && prior.Current {
			return &prior, nil
		}
	}
	return nil, nil
}

func (h *PublicationHandler) preparePublicationReviewTx(ctx context.Context, tx bun.Tx, post *models.Publication, userID, linkID string, input *PublicationReviewInput) (models.PublicationReview, error) {
	if post.Revision != input.Body.ExpectedRevision {
		return models.PublicationReview{}, h.publicationRevisionConflict(ctx, tx, post, input.Body.ExpectedRevision)
	}
	if post.Status != models.PublicationStatusDraft {
		return models.PublicationReview{}, huma.Error409Conflict("This post is scheduled. Cancel the schedule before you send it for review.")
	}
	reviewer := strings.TrimSpace(input.Body.ReviewerID)
	if linkID == "" {
		valid, err := tx.NewSelect().Model((*models.WorkspaceMember)(nil)).Where("workspace_id = ? AND user_id = ? AND role = ? AND status = ?", post.WorkspaceID, reviewer, models.WorkspaceRoleApprover, models.WorkspaceMemberStatusActive).Exists(ctx)
		if err != nil {
			return models.PublicationReview{}, err
		}
		if !valid {
			return models.PublicationReview{}, huma.Error400BadRequest("choose an active client in this workspace")
		}
	}
	snapshot, err := h.loadPublicationResponseTx(ctx, tx, post)
	if err != nil {
		return models.PublicationReview{}, err
	}
	// Where a post came from is not part of what a client is asked about.
	snapshot.CopiedFrom = nil
	encoded, err := json.Marshal(snapshot)
	if err != nil {
		return models.PublicationReview{}, err
	}
	includesSchedule := !post.ScheduledAt.IsZero()
	for _, rendition := range snapshot.Renditions {
		includesSchedule = includesSchedule || rendition.ScheduleOverride != ""
	}
	// The reviewed destinations must be the ones that get published.
	if err := publicationtracking.Lock(ctx, tx, post.ID, nil, nil); err != nil {
		if errors.Is(err, publicationtracking.ErrUnavailable) {
			return models.PublicationReview{}, huma.Error409Conflict(err.Error())
		}
		return models.PublicationReview{}, err
	}
	fingerprints, err := publicationauth.ReviewFingerprints(ctx, tx, post.ID)
	if err != nil {
		return models.PublicationReview{}, err
	}
	review := models.PublicationReview{FingerprintsJSON: fingerprints, ID: uuid.NewString(), PublicationID: post.ID, WorkspaceID: post.WorkspaceID, RequestedBy: userID, ReviewerID: reviewer, LinkID: linkID, Epoch: post.ReviewEpoch + 1, IncludesSchedule: includesSchedule, SnapshotJSON: string(encoded), Note: strings.TrimSpace(input.Body.Note), CreatedAt: time.Now().UTC()}
	return review, nil
}

func (h *PublicationHandler) loadAssignedPublicationReviewTx(ctx context.Context, tx bun.Tx, decider reviewDecider, input publicationReviewDecision) (*models.Publication, models.PublicationReview, error) {
	approver := false
	post, err := h.loadAuthorizedPublicationForMutationTx(ctx, tx, input.PublicationID, func(workspaceID string) error {
		if input.WorkspaceID != "" && workspaceID != input.WorkspaceID {
			return errReviewAccessDenied
		}
		if decider.LinkID != "" {
			if workspaceID != decider.LinkWorkspaceID {
				return errReviewAccessDenied
			}
			return nil
		}
		decision, err := workspaceDecision(ctx, tx, workspaceID, decider.UserID, workspaceaccess.LevelApprove)
		if err != nil {
			return err
		}
		if !decision.Allowed {
			return errReviewAccessDenied
		}
		approver = decision.Role == models.WorkspaceRoleApprover
		return nil
	})
	if err != nil {
		return nil, models.PublicationReview{}, err
	}
	// Check assignment before the epoch so a caller who is not the reviewer
	// learns nothing about the review's progress.
	var review models.PublicationReview
	if err := tx.NewSelect().Model(&review).Where("id = ? AND publication_id = ?", input.ReviewID, post.ID).Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, models.PublicationReview{}, errReviewNotAssigned
		}
		return nil, models.PublicationReview{}, err
	}
	if !decider.holds(review, approver) {
		return nil, models.PublicationReview{}, errReviewNotAssigned
	}
	if post.ReviewID != input.ReviewID || post.ReviewEpoch != input.ExpectedEpoch {
		return nil, models.PublicationReview{}, errReviewSuperseded
	}
	return post, review, nil
}
