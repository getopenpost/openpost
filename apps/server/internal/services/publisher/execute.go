package publisher

import (
	"cmp"
	"context"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/openpost/backend/internal/diagnostics"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/lifecycle"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/services/workflows"
	"github.com/openpost/backend/internal/settingx"
	"github.com/openpost/backend/internal/telemetry"
	"github.com/openpost/backend/internal/textutil"
	"github.com/openpost/backend/internal/weblink"
	"github.com/uptrace/bun"
)

// publishRendition plans and delivers one rendition. A panic is recovered into
// a durable outcome that never permits a second unprotected send.
func (s *Service) publishRendition(
	ctx context.Context,
	publication *models.Publication,
	rendition *models.Rendition,
	authorization *models.PublicationAuthorization,
	intent providerreadiness.ExecutionIntent,
) (err error) {
	defer func() {
		if recovered := recover(); recovered != nil {
			err = s.recoverRenditionPanic(ctx, rendition.ID, authorization, &diagnostics.PanicError{
				Recovered: recovered, Frames: diagnostics.CaptureFrames(2),
			})
		}
	}()
	plan, err := s.buildDeliveryPlan(ctx, publication, rendition, authorization, intent)
	if err != nil {
		return err
	}
	return s.executePlan(ctx, plan)
}

// executePlan delivers a validated plan in order. Each output replies to the
// previous one; already published outputs are reused as thread parents.
func (s *Service) executePlan(ctx context.Context, plan *deliveryPlan) error {
	if provider, ok := plan.provider.(platform.ThreadPublisher); ok && len(plan.segments) > 1 &&
		!slices.ContainsFunc(plan.segments, func(segment preparedSegment) bool { return segment.published() }) {
		return s.executeThreadPlan(ctx, plan, provider)
	}
	publication, rendition := plan.publication, plan.rendition
	parentExternalID, rootExternalID := "", ""
	var rootExternalURL weblink.Link
	var lastOperationID string
	for i := range plan.segments {
		segment := &plan.segments[i]
		if segment.published() {
			if rootExternalID == "" {
				rootExternalID, rootExternalURL = segment.row.ExternalID, segment.row.ExternalURL
				if err := s.fencedTx(ctx, func(ctx context.Context, tx bun.Tx) error {
					return saveRenditionExternalIdentity(ctx, tx, rendition.ID, rootExternalID, rootExternalURL)
				}); err != nil {
					return err
				}
			}
			parentExternalID = segment.row.ExternalID
			continue
		}
		if i > 0 && parentExternalID == "" {
			return s.persistRenditionSegmentOutcome(ctx, segment.row, errThreadParentUnknown)
		}
		scope := plan.writeScope(segment.id, providerwrite.OperationPublish)
		result, err := s.publishPreparedSegment(ctx, plan, segment, scope, parentExternalID)
		if err != nil {
			return s.persistRenditionSegmentOutcome(ctx, segment.row, err)
		}
		externalID := result.ExternalID
		segment.externalID = externalID
		externalURL := cmp.Or(result.ExternalURL, weblink.Clean(publisherExternalURL(externalID)))
		if !plan.legacy {
			if err := s.completeSegments(ctx, rendition.ID, []string{segment.id}, externalID, externalURL, rootExternalID == ""); err != nil {
				return err
			}
			s.recordPublishedPost(ctx, publication.WorkspaceID, scope.operationID)
			s.recordPublicationLifecycleEvent(ctx, publication.WorkspaceID, publication.ID, rendition.ID, lifecycle.EventPublished, lifecycle.StatusSucceeded, "rendition segment published", map[string]any{
				"platform":     rendition.Platform,
				"segment_id":   segment.id,
				"position":     segment.row.Position,
				"external_id":  externalID,
				"external_url": externalURL,
			})
		}
		if rootExternalID == "" {
			rootExternalID, rootExternalURL = externalID, externalURL
		}
		parentExternalID = externalID
		lastOperationID = scope.operationID
	}
	return s.finishRendition(ctx, plan, rootExternalID, rootExternalURL, lastOperationID)
}

// threadDelivery is one post of a thread sent in a single provider call.
type threadDelivery struct {
	request *platform.PublishRequest
	media   []models.MediaAttachment
}

// executeThreadPlan publishes a whole thread as one provider write. The
// provider identifies the thread by its first post, so every segment records
// that identity.
func (s *Service) executeThreadPlan(ctx context.Context, plan *deliveryPlan, provider platform.ThreadPublisher) error {
	publication, rendition := plan.publication, plan.rendition
	posts := make([]threadDelivery, 0, len(plan.segments))
	segmentIDs := make([]string, 0, len(plan.segments))
	for i := range plan.segments {
		segment := &plan.segments[i]
		req, err := s.prepareSegmentRequest(ctx, plan, segment, "")
		if err != nil {
			return s.persistRenditionSegmentOutcome(ctx, segment.row, err)
		}
		posts = append(posts, threadDelivery{request: req, media: segment.media})
		segmentIDs = append(segmentIDs, segment.id)
	}
	first := posts[0].request
	root := &platform.PublishRequest{
		WorkspaceID: publication.WorkspaceID, Content: first.Content, RenditionID: rendition.ID, Profile: rendition.Profile, OutputProfile: rendition.OutputProfile,
		Title: first.Title, Description: first.Description,
	}
	scope := plan.writeScope(rendition.ID, providerwrite.OperationPublish)
	result, err := s.writeWithFreshToken(ctx, scope, func(phase string) (platform.PublishResult, error) {
		return s.publishThreadWithUsage(ctx, scope, phase, provider, root, posts)
	})
	if err != nil {
		for i := range plan.segments {
			_ = s.persistRenditionSegmentOutcome(ctx, plan.segments[i].row, err)
		}
		return err
	}
	externalID := result.ExternalID
	externalURL := cmp.Or(result.ExternalURL, weblink.Clean(publisherExternalURL(externalID)))
	if err := s.completeSegments(ctx, rendition.ID, segmentIDs, externalID, externalURL, true); err != nil {
		return err
	}
	s.recordPublishedPost(ctx, publication.WorkspaceID, scope.operationID)
	for i, segment := range plan.segments {
		plan.segments[i].externalID = externalID
		s.recordPublicationLifecycleEvent(ctx, publication.WorkspaceID, publication.ID, rendition.ID, lifecycle.EventPublished, lifecycle.StatusSucceeded, "rendition segment published", map[string]any{
			"platform":     rendition.Platform,
			"segment_id":   segment.id,
			"position":     segment.row.Position,
			"external_id":  externalID,
			"external_url": externalURL,
		})
	}
	return s.finishRendition(ctx, plan, externalID, externalURL, scope.operationID)
}

// finishRendition records the published rendition and starts its follow-ups.
func (s *Service) finishRendition(ctx context.Context, plan *deliveryPlan, rootExternalID string, rootExternalURL weblink.Link, lastOperationID string) error {
	publication, rendition := plan.publication, plan.rendition
	publishedAt := time.Now().UTC()
	if err := s.completeRendition(ctx, plan, rootExternalID, rootExternalURL, publishedAt); err != nil {
		return err
	}
	var properties map[string]any
	if plan.legacy {
		s.recordPublishedPost(ctx, publication.WorkspaceID, lastOperationID)
	} else {
		properties = map[string]any{"segment_count": len(plan.segments)}
	}
	s.captureRenditionEvent(ctx, telemetry.EventRenditionPublished, publication, rendition, properties, rendition.ID, publishedAt)
	s.scheduleReposts(ctx, rendition.ID)
	s.publishFirstComments(ctx, plan)
	return nil
}

// publishPreparedSegment uploads one output's media and sends it.
func (s *Service) publishPreparedSegment(
	ctx context.Context,
	plan *deliveryPlan,
	segment *preparedSegment,
	scope providerWriteScope,
	replyToID string,
) (platform.PublishResult, error) {
	req, err := s.prepareSegmentRequest(ctx, plan, segment, replyToID)
	if err != nil {
		return platform.PublishResult{}, err
	}
	return s.publishWithFreshToken(ctx, scope, req, segment.media)
}

// prepareSegmentRequest uploads media that the provider does not take
// directly, marks the segment publishing and builds its request.
func (s *Service) prepareSegmentRequest(
	ctx context.Context,
	plan *deliveryPlan,
	segment *preparedSegment,
	replyToID string,
) (*platform.PublishRequest, error) {
	publication, rendition, account := plan.publication, plan.rendition, plan.account
	settings := segment.settings
	if segment.cover != nil {
		settings["cover_media_id"] = s.getPublicMediaURL(*segment.cover)
	}
	upload := *rendition
	upload.Title, upload.Body, upload.Description, upload.SettingsJSON = segment.title, segment.body, segment.description, mustPublisherJSON(settings)
	target := mediaUploadTarget{publication: publication, rendition: &upload, account: account, provider: plan.provider}
	_, publishesMediaDirectly := plan.provider.(platform.DirectMediaPublisher)
	platformMediaIDs := make([]string, 0, len(segment.media))
	mediaItems := make([]platform.MediaItem, 0, len(segment.media))
	for _, media := range segment.media {
		message, metadata := "media upload started", map[string]any{"platform": rendition.Platform, "media_id": media.ID}
		if !publishesMediaDirectly && providerFetchesMedia(account.Platform, rendition.Profile, settings, media.MimeType) {
			// Only a URL is prepared here; the provider downloads the file
			// later, and its failure is reported by the provider delivery.
			message, metadata["media_delivery"] = "media link prepared", lifecycle.MediaDeliveryProviderFetch
		}
		if !plan.legacy {
			message, metadata["segment_id"] = "segment "+message, segment.id
		}
		s.recordPublicationLifecycleEvent(ctx, publication.WorkspaceID, publication.ID, rendition.ID, lifecycle.EventUploadStarted, lifecycle.StatusStarted, message, metadata)
		if !publishesMediaDirectly {
			var mediaID string
			err := s.withFreshToken(ctx, plan.deliveryTarget, func(token string, _ bool) error {
				target.token = token
				var uploadErr error
				mediaID, uploadErr = s.platformMediaID(ctx, &target, media)
				return uploadErr
			})
			if err != nil {
				return nil, fmt.Errorf("media upload failed for %s: %w", media.ID, err)
			}
			platformMediaIDs = append(platformMediaIDs, mediaID)
		}
		mediaItems = append(mediaItems, platform.MediaItem{
			ID:               media.ID,
			MimeType:         media.MimeType,
			Size:             media.Size,
			Width:            media.Width,
			Height:           media.Height,
			DurationMS:       media.DurationMS,
			OriginalFilename: media.OriginalFilename,
		})
	}

	message, metadata := "provider publish started", map[string]any{"platform": rendition.Platform, "provider_key": plan.providerKey}
	if !plan.legacy {
		if err := s.markDeliveryPublishing(ctx, (*models.RenditionSegment)(nil), segment.id); err != nil {
			return nil, err
		}
		message, metadata["segment_id"], metadata["position"] = "rendition segment publish started", segment.id, segment.row.Position
	}
	req := &platform.PublishRequest{
		WorkspaceID:      publication.WorkspaceID,
		Content:          segment.body,
		RenditionID:      rendition.ID,
		Profile:          rendition.Profile,
		OutputProfile:    rendition.OutputProfile,
		Title:            segment.title,
		Description:      segment.description,
		SettingsJSON:     upload.SettingsJSON,
		Settings:         settings,
		PlatformMediaIDs: platformMediaIDs,
		MediaAltTexts:    segment.altTexts,
		MediaSettings:    segment.mediaSettings,
		Media:            mediaItems,
		ReplyToID:        replyToID,
		ContinuesPost:    replyToID != "",
	}
	s.recordPublicationLifecycleEvent(ctx, publication.WorkspaceID, publication.ID, rendition.ID, lifecycle.EventProviderProcessing, lifecycle.StatusStarted, message, metadata)
	return req, nil
}

func (s *Service) publishRenditionReply(
	ctx context.Context,
	reply publishJobPayload,
	authorization *models.PublicationAuthorization,
) error {
	rendition := new(models.Rendition)
	if err := s.db.NewSelect().Model(rendition).Where("id = ?", reply.RenditionID).Scan(ctx); err != nil {
		return fmt.Errorf("rendition not found: %w", err)
	}
	publication := new(models.Publication)
	if err := s.db.NewSelect().Model(publication).Where("id = ?", rendition.PublicationID).Scan(ctx); err != nil {
		return fmt.Errorf("publication not found: %w", err)
	}
	answersComment := reply.ParentID != "" && reply.ParentID != rendition.ExternalID
	settings, err := replySettings(rendition, answersComment, reply.Settings)
	if err != nil {
		return err
	}
	req := &platform.PublishRequest{
		WorkspaceID:    publication.WorkspaceID,
		Content:        reply.Body,
		Profile:        rendition.Profile,
		OutputProfile:  rendition.OutputProfile,
		Title:          rendition.Title,
		Description:    rendition.Description,
		Settings:       settings,
		SettingsJSON:   mustPublisherJSON(settings),
		ReplyToID:      textutil.FirstNonEmptyRaw(reply.ParentID, rendition.ExternalID),
		AnswersComment: answersComment,
	}
	if req.ReplyToID == "" {
		return fmt.Errorf("reply requires a parent external id")
	}
	target, err := s.resolveDeliveryTarget(ctx, publication, rendition, authorization, publisherReadinessIntent(authorization.ExecutionIntent))
	if err != nil {
		return err
	}
	scope := target.writeScope(rendition.ID, providerwrite.OperationReply)
	scope.guard = requireWorkflowRun(reply.WorkflowRunID)
	_, err = s.publishWithFreshToken(ctx, scope, req, nil)
	return err
}

// requireWorkflowRun refuses a reply whose run was cancelled or failed. A worker
// that had the reply in hand at that moment, or repeats it later, stops here.
// Cancelling a run locks the jobs of its replies, so the job comes first: what is
// read after that is the last word.
func requireWorkflowRun(runID string) func(context.Context, bun.IDB) error {
	if runID == "" {
		return nil
	}
	return func(ctx context.Context, db bun.IDB) error {
		if err := providerwrite.RequireCurrentJobExecution(ctx, db, ""); err != nil {
			return err
		}
		active, err := workflows.RunActive(ctx, db, runID)
		if err == nil && !active {
			err = errRunEnded
		}
		return err
	}
}

// replySettings sends a reply where the post went. A follow-up under our own
// post also keeps its audience, while an answer to a comment takes the audience
// of that comment, which the adapter reads from the network.
func replySettings(rendition *models.Rendition, answersComment bool, chosen map[string]any) (map[string]any, error) {
	post, err := settingx.DecodePersisted[any](rendition.SettingsJSON, "rendition settings")
	if err != nil {
		return nil, err
	}
	kept := []string{"channel_id", "visibility"}
	if answersComment {
		kept = kept[:1]
	}
	settings := map[string]any{}
	for _, key := range kept {
		if value, set := post[key]; set {
			settings[key] = value
		}
	}
	maps.Copy(settings, chosen)
	return settings, nil
}

func (s *Service) publishWithFreshToken(ctx context.Context, scope providerWriteScope, req *platform.PublishRequest, media []models.MediaAttachment) (platform.PublishResult, error) {
	return s.writeWithFreshToken(ctx, scope, func(phase string) (platform.PublishResult, error) {
		return s.publishProviderWithUsage(ctx, scope, phase, req, media)
	})
}

// writeWithFreshToken runs a fenced provider write and repeats it once under
// a refreshed token phase when the provider reports an expired token.
func (s *Service) writeWithFreshToken(ctx context.Context, scope providerWriteScope, write func(phase string) (platform.PublishResult, error)) (platform.PublishResult, error) {
	var result platform.PublishResult
	err := s.withFreshToken(ctx, scope.deliveryTarget, func(_ string, refreshed bool) error {
		phase := scope.operation
		if refreshed {
			phase += "-token-refresh"
			if scope.operation == "publish" {
				s.recordPublicationLifecycleEvent(ctx, scope.publication.WorkspaceID, scope.publication.ID, scope.rendition.ID, lifecycle.EventUploadResumed, lifecycle.StatusStarted, "provider publish retried after token refresh", map[string]any{
					"platform": scope.rendition.Platform, "provider_key": scope.providerKey,
				})
			}
		}
		var publishErr error
		result, publishErr = write(phase)
		return publishErr
	})
	return result, err
}

// withFreshToken runs a provider call and, when the provider reports an
// expired OAuth token, refreshes the credential once and repeats the call.
// Later calls on the same target use the refreshed token.
func (s *Service) withFreshToken(ctx context.Context, target *deliveryTarget, call func(token string, refreshed bool) error) error {
	err := call(target.token, false)
	if err == nil || !target.refreshable || !isExpiredTokenError(err) {
		return err
	}
	token, refreshErr := s.tm.ForceRefreshAccessToken(ctx, target.account.ID)
	if refreshErr != nil {
		return &credentialError{operation: target.providerKey + " token refresh failed after expiry", cause: refreshErr}
	}
	target.token = token
	return call(token, true)
}

func isExpiredTokenError(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "expiredtoken") ||
		strings.Contains(msg, "token has expired") ||
		(strings.Contains(msg, "expired") && strings.Contains(msg, "token"))
}

func validatePublishingTarget(
	ctx context.Context,
	provider platform.Publisher,
	accessToken, accountID string,
	settings map[string]interface{},
) error {
	validator, ok := provider.(platform.PublishingTargetValidator)
	if !ok {
		return nil
	}
	if err := validator.ValidatePublishingTarget(ctx, accessToken, accountID, settings); err != nil {
		return fmt.Errorf("publishing target validation failed: %w", err)
	}
	return nil
}
