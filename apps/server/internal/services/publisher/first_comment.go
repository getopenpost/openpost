package publisher

import (
	"context"
	"errors"
	"fmt"
	"log"
	"slices"
	"time"

	"github.com/openpost/backend/internal/deliveryfailure"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/lifecycle"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/uptrace/bun"
)

// publishFirstComments adds the comment of every output that has one. The
// posts are live and recorded by now, so a comment only ever records its own
// outcome: it never fails a post or sends it again.
func (s *Service) publishFirstComments(ctx context.Context, plan *deliveryPlan) {
	poster, ok := plan.provider.(platform.FirstCommentPoster)
	if !ok {
		return
	}
	for i := range plan.segments {
		segment := &plan.segments[i]
		if segment.firstComment == "" || segment.externalID == "" {
			continue
		}
		claimed, err := s.claimFirstComment(ctx, plan, segment)
		if err != nil {
			log.Printf("[Publisher] claiming first comment for %s: %v", segment.id, err)
			continue
		}
		if claimed {
			s.publishFirstComment(ctx, plan, segment, poster)
		}
	}
}

// codeFirstCommentWaiting marks a comment that no worker has claimed yet, so it
// is certainly not on the post.
const codeFirstCommentWaiting = "first_comment_not_sent"

// storeWaitingFirstComments records the comments a post still needs, in the
// transaction that publishes it. A worker that stops before it sends one leaves
// a row for the next run, and the post says that its comment is missing.
func storeWaitingFirstComments(ctx context.Context, tx bun.Tx, plan *deliveryPlan) error {
	if plan.legacy {
		return nil
	}
	var waiting []*models.RenditionFirstComment
	for _, segment := range plan.segments {
		if segment.firstComment != "" && segment.externalID != "" {
			waiting = append(waiting, firstCommentFailure(segment.id, deliveryfailure.Failure{
				Kind: deliveryfailure.KindUnknown, Code: codeFirstCommentWaiting,
				Message: "OpenPost has not sent the first comment yet. If it does not appear soon, add it to the post yourself.",
			}))
		}
	}
	if len(waiting) == 0 {
		return nil
	}
	if _, err := tx.NewInsert().Model(&waiting).On("CONFLICT (rendition_segment_id) DO NOTHING").Exec(ctx); err != nil {
		return fmt.Errorf("storing first comments: %w", err)
	}
	return nil
}

// sendWaitingFirstComments sends the comments an earlier run of this job left
// behind. Their posts are published, so nothing else in the job returns to them.
func (s *Service) sendWaitingFirstComments(ctx context.Context, publication *models.Publication) error {
	execution, ok := providerwrite.JobExecutionFromContext(ctx)
	if !ok {
		return nil
	}
	var renditions []models.Rendition
	if err := s.db.NewSelect().Model(&renditions).
		Where("publication_id = ? AND status = ?", publication.ID, models.RenditionStatusPublished).
		Where("id IN (?)", s.db.NewSelect().Model((*models.RenditionFirstComment)(nil)).
			ColumnExpr("segment.rendition_id").
			Join("JOIN rendition_segments AS segment ON segment.id = rendition_first_comment.rendition_segment_id").
			Where("rendition_first_comment.error_code = ?", codeFirstCommentWaiting)).
		Order("position ASC", "id ASC").Scan(ctx); err != nil || len(renditions) == 0 {
		return err
	}
	// Another destination's job may be about to send its own comment.
	receipts, err := publicationauth.JobTargets(ctx, s.db, publication.ID, []string{execution.ID})
	if err != nil {
		return err
	}
	var results []error
	for i := range renditions {
		rendition := &renditions[i]
		owned := slices.IndexFunc(receipts, func(receipt models.PublicationAuthorization) bool { return receipt.RenditionID == rendition.ID })
		if owned < 0 {
			continue
		}
		plan, err := s.buildDeliveryPlan(ctx, publication, rendition, &receipts[owned], publisherReadinessIntent(receipts[owned].ExecutionIntent))
		if err == nil {
			s.publishFirstComments(ctx, plan)
			continue
		}
		log.Printf("[Publisher] preparing first comment for rendition %s: %v", rendition.ID, err)
		if failure := deliveryfailure.Classify(err); failure.Retryable {
			results = append(results, &RetryableError{Failure: failure, Provider: rendition.Platform, RenditionID: rendition.ID})
		}
	}
	if len(results) == 0 {
		return nil
	}
	return soonestContinuation(results)
}

// claimFirstComment takes a waiting comment right before it is sent. Nothing
// returns to a claimed comment after its worker stops, so the claim already
// says that the outcome is unknown. Only a known outcome replaces it, and the
// comment is never sent a second time.
func (s *Service) claimFirstComment(ctx context.Context, plan *deliveryPlan, segment *preparedSegment) (bool, error) {
	if plan.legacy {
		return true, nil
	}
	claimed := false
	err := s.fencedTx(ctx, func(ctx context.Context, tx bun.Tx) error {
		claim := firstCommentFailure(segment.id, unconfirmedFirstComment(plan.rendition.Platform))
		result, err := tx.NewUpdate().Model(claim).ExcludeColumn("created_at").WherePK().
			Where("error_code = ?", codeFirstCommentWaiting).Exec(ctx)
		if err != nil {
			return err
		}
		rows, err := result.RowsAffected()
		claimed = rows == 1
		return err
	})
	return claimed, err
}

func firstCommentFailure(segmentID string, failure deliveryfailure.Failure) *models.RenditionFirstComment {
	return &models.RenditionFirstComment{
		RenditionSegmentID: segmentID, Status: models.RenditionStatusFailed,
		ErrorMessage: failure.Message, ErrorKind: failure.Kind, ErrorCode: failure.Code, ErrorHTTPStatus: failure.HTTPStatus,
		UpdatedAt: time.Now().UTC(),
	}
}

func unconfirmedFirstComment(provider string) deliveryfailure.Failure {
	failure := deliveryfailure.Unconfirmed()
	failure.Message = "The provider did not confirm the first comment. Check the post before you add it yourself."
	return failure.Named(provider)
}

// unsentFirstComment explains a comment that is certainly not on the post.
// Messages that promise another try or ask to publish again are about posts.
func unsentFirstComment(provider string, err error) deliveryfailure.Failure {
	failure := deliveryfailure.Classify(err)
	if failure.Retryable {
		failure.Retryable, failure.RetryAfter = false, 0
		failure.Message = "The provider did not accept the first comment. Add it to the post yourself."
	}
	return failure.Named(provider)
}

func (s *Service) publishFirstComment(ctx context.Context, plan *deliveryPlan, segment *preparedSegment, poster platform.FirstCommentPoster) {
	target := plan.deliveryTarget
	publication, rendition := target.publication, target.rendition
	record := func(event, status, message string, details map[string]any) {
		details["platform"], details["provider_key"] = rendition.Platform, rendition.Platform
		s.recordPublicationLifecycleEvent(ctx, publication.WorkspaceID, publication.ID, rendition.ID, event, status, message, details)
	}
	record(lifecycle.EventProviderProcessing, lifecycle.StatusStarted, "first comment publish started", map[string]any{"parent_external_id": segment.externalID})
	var commentID string
	// An unknown outcome stays out of the error, because a refreshed token
	// would send the comment again.
	var unconfirmed error
	err := s.withFreshToken(ctx, target, func(token string, _ bool) error {
		if reviewErr := publicationauth.RequireReview(ctx, s.db, publication.ID); reviewErr != nil {
			return reviewErr
		}
		if leaseErr := providerwrite.RequireCurrentJobExecution(ctx, s.db, ""); leaseErr != nil {
			return leaseErr
		}
		var postErr error
		commentID, postErr = poster.PostFirstComment(ctx, token, target.account.AccountID, segment.externalID, segment.firstComment)
		if postErr != nil && !platform.FirstCommentRefused(rendition.Platform, postErr) {
			unconfirmed = postErr
			return nil
		}
		return postErr
	})
	outcome := &models.RenditionFirstComment{RenditionSegmentID: segment.id, Status: models.RenditionStatusPublished, ExternalID: commentID, UpdatedAt: time.Now().UTC()}
	switch {
	case unconfirmed != nil:
		outcome = firstCommentFailure(segment.id, unconfirmedFirstComment(rendition.Platform))
	case err != nil:
		outcome = firstCommentFailure(segment.id, unsentFirstComment(rendition.Platform, err))
	}
	if diagnostic := platform.ProviderErrorDiagnostic(errors.Join(err, unconfirmed)); diagnostic != "" {
		log.Printf("[Publisher] First comment for rendition %s did not succeed (%s)", rendition.ID, diagnostic)
	}
	if saveErr := s.saveFirstComment(ctx, plan, outcome); saveErr != nil {
		log.Printf("[Publisher] recording first comment for %s: %v", segment.id, saveErr)
	}
	if unconfirmed != nil {
		record(lifecycle.EventProviderProcessing, lifecycle.StatusInfo, "first comment not confirmed", map[string]any{
			"error_kind": outcome.ErrorKind, "error_code": outcome.ErrorCode,
		})
		return
	}
	if err != nil {
		record(lifecycle.EventModerationActionFailed, lifecycle.StatusFailed, "first comment publish failed", map[string]any{
			"error_kind": outcome.ErrorKind, "error_code": outcome.ErrorCode, "http_status": outcome.ErrorHTTPStatus,
		})
		return
	}
	record(lifecycle.EventCommentActionSucceeded, lifecycle.StatusSucceeded, "first comment published", map[string]any{"comment_external_id": commentID})
}

func (s *Service) saveFirstComment(ctx context.Context, plan *deliveryPlan, outcome *models.RenditionFirstComment) error {
	if plan.legacy {
		return nil
	}
	return s.fencedTx(ctx, func(ctx context.Context, tx bun.Tx) error {
		_, err := tx.NewUpdate().Model(outcome).ExcludeColumn("created_at").WherePK().Exec(ctx)
		return err
	})
}
