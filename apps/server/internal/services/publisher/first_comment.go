package publisher

import (
	"context"
	"log"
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

// claimFirstComment records that the comment is about to be sent. A comment
// whose answer was lost keeps that record, and is never sent a second time.
func (s *Service) claimFirstComment(ctx context.Context, plan *deliveryPlan, segment *preparedSegment) (bool, error) {
	if plan.legacy {
		return true, nil
	}
	claimed := false
	err := s.fencedTx(ctx, func(ctx context.Context, tx bun.Tx) error {
		result, err := tx.NewInsert().Model(&models.RenditionFirstComment{
			RenditionSegmentID: segment.id, Status: models.RenditionStatusPublishing,
		}).On("CONFLICT (rendition_segment_id) DO NOTHING").Exec(ctx)
		if err != nil {
			return err
		}
		rows, err := result.RowsAffected()
		claimed = rows == 1
		return err
	})
	return claimed, err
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
	err := s.withFreshToken(ctx, target, func(token string, _ bool) error {
		if reviewErr := publicationauth.RequireReview(ctx, s.db, publication.ID); reviewErr != nil {
			return reviewErr
		}
		if leaseErr := providerwrite.RequireCurrentJobExecution(ctx, s.db, ""); leaseErr != nil {
			return leaseErr
		}
		var postErr error
		commentID, postErr = poster.PostFirstComment(ctx, token, target.account.AccountID, segment.externalID, segment.firstComment)
		return postErr
	})
	outcome := models.RenditionFirstComment{RenditionSegmentID: segment.id, Status: models.RenditionStatusPublished, ExternalID: commentID, UpdatedAt: time.Now().UTC()}
	if err != nil {
		failure := deliveryfailure.Classify(err).Named(rendition.Platform)
		outcome.Status, outcome.ExternalID = models.RenditionStatusFailed, ""
		outcome.ErrorMessage, outcome.ErrorKind, outcome.ErrorCode, outcome.ErrorHTTPStatus = failure.Message, failure.Kind, failure.Code, failure.HTTPStatus
		if diagnostic := platform.ProviderErrorDiagnostic(err); diagnostic != "" {
			log.Printf("[Publisher] First comment for rendition %s failed (%s)", rendition.ID, diagnostic)
		}
	}
	if saveErr := s.saveFirstComment(ctx, plan, &outcome); saveErr != nil {
		log.Printf("[Publisher] recording first comment for %s: %v", segment.id, saveErr)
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
