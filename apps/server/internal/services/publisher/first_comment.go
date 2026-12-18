package publisher

import (
	"context"
	"encoding/json"
	"log"
	"strings"

	"github.com/openpost/backend/internal/deliveryfailure"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/lifecycle"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/services/publicationauth"
)

// firstCommentSettingsForSegments resolves the follow-up comment settings.
// first_comment is segment-scoped, so the root output owns the child
// operation; destination settings remain the fallback.
func firstCommentSettingsForSegments(destination map[string]interface{}, segments []preparedSegment) map[string]interface{} {
	if len(segments) == 0 {
		return destination
	}
	root := segments[0]
	if root.settings != nil {
		return root.settings
	}
	settings := map[string]interface{}{}
	if root.row != nil {
		_ = json.Unmarshal([]byte(root.row.SettingsJSON), &settings)
	}
	return mergePublisherSettings(destination, settings)
}

func (plan *deliveryPlan) firstCommentMessage() string {
	if comment := plan.firstComment; comment != nil {
		if comment.Status == models.RenditionStatusPublished {
			return ""
		}
		if comment.BodyOverride != nil {
			return *comment.BodyOverride
		}
		return comment.Body
	}
	settings := firstCommentSettingsForSegments(plan.baseSettings, plan.segments)
	return platform.FirstCommentMessage(plan.rendition.Platform, settings)
}

// publishFirstCommentBestEffort posts the configured first comment as a
// post-success child operation. The parent rendition is already persisted as
// published; a comment failure records its own outcome and never fails or
// republishes the parent.
func (s *Service) publishFirstCommentBestEffort(
	ctx context.Context,
	plan *deliveryPlan,
	externalID string,
) {
	target := plan.deliveryTarget
	publication, rendition := target.publication, target.rendition
	platformName := rendition.Platform
	comment := plan.firstComment
	message := plan.firstCommentMessage()
	if strings.TrimSpace(message) == "" || strings.TrimSpace(externalID) == "" {
		return
	}
	poster, ok := target.provider.(platform.FirstCommentPoster)
	if !ok {
		return
	}
	s.recordPublicationLifecycleEvent(ctx, publication.WorkspaceID, publication.ID, rendition.ID, lifecycle.EventProviderProcessing, lifecycle.StatusStarted, "first comment publish started", map[string]any{
		"platform":           platformName,
		"provider_key":       platformName,
		"parent_external_id": externalID,
	})
	var commentID string
	err := s.withFreshToken(ctx, target, func(token string, _ bool) error {
		if reviewErr := publicationauth.RequireReview(ctx, s.db, publication.ID); reviewErr != nil {
			return reviewErr
		}
		if leaseErr := providerwrite.RequireCurrentJobExecution(ctx, s.db, ""); leaseErr != nil {
			return leaseErr
		}
		var postErr error
		commentID, postErr = poster.PostFirstComment(ctx, token, target.account.AccountID, externalID, message)
		return postErr
	})
	if err != nil {
		failure := deliveryfailure.Classify(err).Named(platformName)
		if comment != nil {
			// A best-effort comment has no automatic retry job.
			failure.Retryable = false
			if saveErr := s.persistDeliveryFailure(ctx, (*models.RenditionSegment)(nil), comment.ID, failure); saveErr != nil {
				log.Printf("[Publisher] recording first comment failure for %s: %v", rendition.ID, saveErr)
			}
		}
		metadata := map[string]any{
			"platform":     platformName,
			"provider_key": platformName,
			"error_kind":   failure.Kind,
			"error_code":   failure.Code,
			"http_status":  failure.HTTPStatus,
		}
		if diagnostic := platform.ProviderErrorDiagnostic(err); diagnostic != "" {
			log.Printf("[Publisher] First comment for rendition %s failed (%s)", rendition.ID, diagnostic)
		}
		s.recordPublicationLifecycleEvent(ctx, publication.WorkspaceID, publication.ID, rendition.ID, lifecycle.EventModerationActionFailed, lifecycle.StatusFailed, "first comment publish failed", metadata)
		return
	}
	if comment != nil {
		if saveErr := s.completeSegments(ctx, rendition.ID, []string{comment.ID}, commentID, "", false); saveErr != nil {
			log.Printf("[Publisher] recording first comment for %s: %v", rendition.ID, saveErr)
		}
	}
	s.recordPublicationLifecycleEvent(ctx, publication.WorkspaceID, publication.ID, rendition.ID, lifecycle.EventCommentActionSucceeded, lifecycle.StatusSucceeded, "first comment published", map[string]any{
		"platform":            platformName,
		"provider_key":        platformName,
		"comment_external_id": commentID,
	})
}
