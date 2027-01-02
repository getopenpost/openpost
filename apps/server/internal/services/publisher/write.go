package publisher

import (
	"context"
	"fmt"
	"io"
	"log"
	"strings"
	"time"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/openpost/backend/internal/services/publicationtracking"
	"github.com/uptrace/bun"
)

// writeReadiness is the readiness evidence resolved once per destination. Every
// provider write rechecks the live account against it, so write-time checks use
// the same policy mode as the authorization snapshot instead of re-deriving it
// from per-segment or per-reply settings.
type writeReadiness struct {
	connectorBacked bool
	capability      capabilities.Capability
	policyMode      string
	operation       providerreadiness.Operation
	intent          providerreadiness.ExecutionIntent
}

// providerWriteScope binds a single operation to its resolved destination.
// Ownership and logical hashes always come from the same authorization receipt.
type providerWriteScope struct {
	*deliveryTarget
	operationID string
	subject     string
	operation   string
	// guard says whether this may still go out.
	guard func(context.Context, bun.IDB) error
}

func publisherReadinessIntent(raw string) providerreadiness.ExecutionIntent {
	if providerreadiness.ExecutionIntent(strings.TrimSpace(raw)) == providerreadiness.ExecutionIntentCertificationTest {
		return providerreadiness.ExecutionIntentCertificationTest
	}
	return providerreadiness.ExecutionIntentProduction
}

func (s *Service) publishProvider(
	ctx context.Context,
	provider platform.Publisher,
	token, accountID string,
	req *platform.PublishRequest,
	media []models.MediaAttachment,
) (platform.PublishResult, error) {
	direct, ok := provider.(platform.DirectMediaPublisher)
	if !ok || len(media) == 0 {
		return provider.Publish(ctx, token, accountID, req)
	}
	inputs, closeMedia, err := s.openUploadMedia(ctx, media)
	defer closeMedia()
	if err != nil {
		return platform.PublishResult{}, err
	}
	return direct.PublishWithMedia(ctx, token, accountID, req, inputs)
}

// publishThreadProvider opens every post's files and sends the whole thread in
// one provider call. All files stay open until the call returns.
func (s *Service) publishThreadProvider(
	ctx context.Context,
	provider platform.ThreadPublisher,
	token, accountID string,
	req *platform.PublishRequest,
	posts []threadDelivery,
) (platform.PublishResult, error) {
	threadPosts := make([]platform.ThreadPost, 0, len(posts))
	for _, post := range posts {
		inputs, closeMedia, err := s.openUploadMedia(ctx, post.media)
		defer closeMedia()
		if err != nil {
			return platform.PublishResult{}, err
		}
		threadPosts = append(threadPosts, platform.ThreadPost{Request: post.request, Media: inputs})
	}
	return provider.PublishThread(ctx, token, accountID, req, threadPosts)
}

// openUploadMedia opens stored files for a direct upload. The returned close
// function is always safe to call, also after an error.
func (s *Service) openUploadMedia(ctx context.Context, media []models.MediaAttachment) ([]platform.UploadMediaRequest, func(), error) {
	var readers []io.Closer
	closeAll := func() {
		for _, reader := range readers {
			reader.Close()
		}
	}
	if len(media) == 0 {
		return nil, closeAll, nil
	}
	if s.storage == nil {
		return nil, closeAll, fmt.Errorf("media storage is not configured")
	}
	inputs := make([]platform.UploadMediaRequest, 0, len(media))
	for _, item := range media {
		reader, err := mediastore.OpenMedia(ctx, s.storage, item)
		if err != nil {
			return nil, closeAll, mediaAccessError(item, err)
		}
		readers = append(readers, reader)
		inputs = append(inputs, platform.UploadMediaRequest{
			MimeType:   item.MimeType,
			Filename:   mediastore.Filename(item),
			Size:       item.Size,
			Reader:     reader,
			Width:      item.Width,
			Height:     item.Height,
			DurationMS: item.DurationMS,
		})
	}
	return inputs, closeAll, nil
}

func requireWriteOwnership(scope providerWriteScope) error {
	if scope.deliveryTarget == nil || scope.operationID == "" || scope.authorization == nil || scope.authorization.SocialAccountID == "" || scope.authorization.TargetKey == "" {
		return fmt.Errorf("provider write ownership is required")
	}
	return nil
}

func (s *Service) publishProviderWithUsage(
	ctx context.Context,
	scope providerWriteScope,
	phase string,
	req *platform.PublishRequest,
	media []models.MediaAttachment,
) (platform.PublishResult, error) {
	if err := requireWriteOwnership(scope); err != nil {
		return platform.PublishResult{}, err
	}
	fingerprint, err := providerPublishFingerprint(scope.authorization, req, media)
	if err != nil {
		return platform.PublishResult{}, err
	}
	provider, token, accountID := scope.provider, scope.token, scope.account.AccountID
	return s.executeProviderWrite(ctx, scope, phase, req, fingerprint, func(ctx context.Context, request *platform.PublishRequest) (platform.PublishResult, error) {
		return s.publishProvider(ctx, provider, token, accountID, request, media)
	}, s.providerResume(provider, token, accountID, media))
}

type resumeProviderFunc func(ctx context.Context, request *platform.PublishRequest, reference string) (platform.PublishResult, error)

// providerResume returns how the provider continues an unfinished write, or nil
// when it can only be looked up.
func (s *Service) providerResume(provider platform.Publisher, token, accountID string, media []models.MediaAttachment) resumeProviderFunc {
	switch resumer := provider.(type) {
	case platform.DirectMediaResumer:
		return func(ctx context.Context, request *platform.PublishRequest, reference string) (platform.PublishResult, error) {
			inputs, closeMedia, err := s.openUploadMedia(ctx, media)
			defer closeMedia()
			if err != nil {
				return platform.PublishResult{}, err
			}
			return resumer.ResumePublishWithMedia(ctx, token, accountID, request, inputs, reference)
		}
	case platform.PublishResumer:
		return func(ctx context.Context, request *platform.PublishRequest, reference string) (platform.PublishResult, error) {
			return resumer.ResumePublish(ctx, token, accountID, request, reference)
		}
	default:
		return nil
	}
}

// publishThreadWithUsage sends a whole thread as one fenced provider write.
// A retry or restarted worker reconciles the stored reference instead of
// sending the thread again.
func (s *Service) publishThreadWithUsage(
	ctx context.Context,
	scope providerWriteScope,
	phase string,
	provider platform.ThreadPublisher,
	req *platform.PublishRequest,
	posts []threadDelivery,
) (platform.PublishResult, error) {
	if err := requireWriteOwnership(scope); err != nil {
		return platform.PublishResult{}, err
	}
	fingerprints := make([]string, 0, len(posts))
	for _, post := range posts {
		fingerprint, err := providerPublishFingerprint(scope.authorization, post.request, post.media)
		if err != nil {
			return platform.PublishResult{}, err
		}
		fingerprints = append(fingerprints, fingerprint)
	}
	fingerprint, err := providerwrite.Fingerprint("provider-thread-v1", fingerprints)
	if err != nil {
		return platform.PublishResult{}, err
	}
	token, accountID := scope.token, scope.account.AccountID
	return s.executeProviderWrite(ctx, scope, phase, req, fingerprint, func(ctx context.Context, request *platform.PublishRequest) (platform.PublishResult, error) {
		return s.publishThreadProvider(ctx, provider, token, accountID, request, posts)
	}, nil)
}

// executeProviderWrite runs one provider mutation behind the durable write
// fence, with readiness, quota and cost admission before every send.
func (s *Service) executeProviderWrite(
	ctx context.Context,
	scope providerWriteScope,
	phase string,
	req *platform.PublishRequest,
	fingerprint string,
	publish func(context.Context, *platform.PublishRequest) (platform.PublishResult, error),
	resumeProvider resumeProviderFunc,
) (platform.PublishResult, error) {
	authorization := scope.authorization
	workspaceID, providerName := scope.publication.WorkspaceID, scope.account.Platform
	provider, token, accountID := scope.provider, scope.token, scope.account.AccountID
	execution, _ := providerwrite.JobExecutionFromContext(ctx)
	input := providerwrite.Input{
		OperationID: scope.operationID, JobID: execution.ID,
		AuthorizationID: authorization.ID, WorkspaceID: workspaceID,
		PublicationID: authorization.PublicationID, RenditionID: authorization.RenditionID,
		SocialAccountID: authorization.SocialAccountID, TargetKey: authorization.TargetKey,
		Provider: providerName, Operation: scope.operation,
		PayloadFingerprint: fingerprint,
	}
	// dispatch performs one admitted provider call. Readiness and quota are
	// rechecked immediately before every send, including resumed sends.
	dispatch := func(dispatchCtx context.Context, control *providerwrite.Control, dispatchPhase string, call func(*platform.PublishRequest) (platform.PublishResult, error)) (platform.PublishResult, error) {
		if readinessErr := s.requireProviderWriteReadiness(dispatchCtx, scope); readinessErr != nil {
			return platform.PublishResult{}, readinessErr
		}
		reservation, reserveErr := s.reserveProviderDispatch(dispatchCtx, scope, dispatchPhase, req)
		if reserveErr != nil {
			return platform.PublishResult{}, reserveErr
		}
		requestCopy := *req
		control.BindPublishRequest(&requestCopy)
		if scope.guard != nil {
			control.GuardPublishRequest(&requestCopy, scope.guard)
		}
		result, callErr := call(&requestCopy)
		s.settleProviderCost(dispatchCtx, reservation, callErr, isDefiniteUnbilledProviderFailure(callErr))
		return result, callErr
	}
	send := func(sendCtx context.Context, control *providerwrite.Control) (platform.PublishResult, error) {
		return dispatch(sendCtx, control, phase, func(request *platform.PublishRequest) (platform.PublishResult, error) {
			return publish(sendCtx, request)
		})
	}
	var reconcile providerwrite.ReconcileFunc
	if reconciler, ok := provider.(platform.PublishRequestReconciler); ok {
		reconcile = func(reconcileCtx context.Context, reference string) (platform.PublishResult, error) {
			requestCopy := *req
			return reconciler.ReconcilePublishRequest(reconcileCtx, token, accountID, &requestCopy, reference)
		}
	} else if reconciler, ok := provider.(platform.PublishReconciler); ok {
		reconcile = func(reconcileCtx context.Context, reference string) (platform.PublishResult, error) {
			return reconciler.ReconcilePublish(reconcileCtx, token, accountID, reference)
		}
	}
	var resume providerwrite.ResumeFunc
	if resumeProvider != nil {
		resume = func(resumeCtx context.Context, control *providerwrite.Control, reference string) (platform.PublishResult, error) {
			return dispatch(resumeCtx, control, phase+"-resume", func(request *platform.PublishRequest) (platform.PublishResult, error) {
				return resumeProvider(resumeCtx, request, reference)
			})
		}
	}
	result, err := providerwrite.New(s.db).Execute(ctx, input, send, reconcile, resume)
	settleCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	if settleErr := s.settleProviderUsage(settleCtx, workspaceID, scope); settleErr != nil {
		log.Printf("[Publisher] monthly usage settlement failed; reservation retained: %v", settleErr)
	}
	return result, err
}

// requireProviderWriteReadiness is the late fence before each provider call. It
// reloads the account inside its workspace so a destination moved, disabled,
// or degraded during a long thread stops before its next write.
func (s *Service) requireProviderWriteReadiness(ctx context.Context, scope providerWriteScope) error {
	authorization := scope.authorization
	if s == nil || s.readiness == nil {
		return &providerreadiness.NotReadyError{
			Decision: providerreadiness.UnavailableDecision(providerreadiness.OperationPublishImmediate),
		}
	}
	if scope.readiness == nil {
		return fmt.Errorf("provider write readiness is required")
	}
	if authorization.PublicationID != "" {
		if err := publicationauth.RequireReview(ctx, s.db, authorization.PublicationID); err != nil {
			return err
		}
		if err := publicationtracking.Require(ctx, s.db, authorization.PublicationID, authorization.RenditionID); err != nil {
			return err
		}
	}
	var account models.SocialAccount
	if err := s.db.NewSelect().Model(&account).
		Where("id = ?", authorization.SocialAccountID).
		Where("workspace_id = ?", scope.publication.WorkspaceID).
		Where("platform = ?", scope.account.Platform).
		Scan(ctx); err != nil {
		return fmt.Errorf("loading provider readiness account: %w", err)
	}
	return s.decideWriteReadiness(ctx, account, *scope.readiness)
}

func (s *Service) decideWriteReadiness(ctx context.Context, account models.SocialAccount, readiness writeReadiness) error {
	if readiness.connectorBacked {
		return nil
	}
	if s == nil || s.readiness == nil {
		return &providerreadiness.NotReadyError{
			Decision: providerreadiness.UnavailableDecision(providerreadiness.OperationPublishImmediate),
		}
	}
	decision := s.readiness.DecideAccountPublication(
		ctx, account, readiness.capability, readiness.operation, readiness.intent, readiness.policyMode,
	)
	if !decision.Publishable {
		return &providerreadiness.NotReadyError{Decision: decision}
	}
	return nil
}

type providerPublishLogicalPayload struct {
	AuthorizationID string                            `json:"authorization_id,omitempty"`
	ContentHash     string                            `json:"content_hash,omitempty"`
	MediaHash       string                            `json:"media_hash,omitempty"`
	SettingsHash    string                            `json:"settings_hash,omitempty"`
	Content         string                            `json:"content"`
	Profile         string                            `json:"profile"`
	OutputProfile   string                            `json:"output_profile"`
	Title           string                            `json:"title"`
	Description     string                            `json:"description"`
	ReplyToID       string                            `json:"reply_to_id"`
	SettingsJSON    string                            `json:"settings_json,omitempty"`
	Settings        map[string]interface{}            `json:"settings,omitempty"`
	MediaAltTexts   []string                          `json:"media_alt_texts,omitempty"`
	MediaSettings   []map[string]interface{}          `json:"media_settings,omitempty"`
	Media           []providerPublishMediaFingerprint `json:"media"`
}

type providerPublishMediaFingerprint struct {
	ID               string `json:"id"`
	FileHash         string `json:"file_hash"`
	MimeType         string `json:"mime_type"`
	Size             int64  `json:"size"`
	DurationMS       int64  `json:"duration_ms"`
	OriginalFilename string `json:"original_filename"`
}

func providerPublishFingerprint(
	authorization *models.PublicationAuthorization,
	req *platform.PublishRequest,
	media []models.MediaAttachment,
) (string, error) {
	if req == nil {
		return "", fmt.Errorf("provider publish request is required")
	}
	payload := providerPublishLogicalPayload{
		AuthorizationID: authorization.ID,
		ContentHash:     authorization.ContentHash,
		MediaHash:       authorization.MediaHash,
		SettingsHash:    authorization.SettingsHash,
		Content:         req.Content,
		Profile:         req.Profile,
		OutputProfile:   req.OutputProfile,
		Title:           req.Title,
		Description:     req.Description,
		ReplyToID:       req.ReplyToID,
		Media:           make([]providerPublishMediaFingerprint, 0, len(media)),
	}
	// Authorization receipts already hash the exact logical settings, media,
	// and ordered descriptors. Do not fingerprint hydrated provider URLs here:
	// their short-lived signatures change between safe retries even though the
	// authorized payload did not.
	if authorization.ID == "" {
		payload.SettingsJSON = req.SettingsJSON
		payload.Settings = req.Settings
		payload.MediaAltTexts = req.MediaAltTexts
		payload.MediaSettings = req.MediaSettings
	}
	for _, item := range media {
		payload.Media = append(payload.Media, providerPublishMediaFingerprint{
			ID: item.ID, FileHash: item.FileHash, MimeType: item.MimeType,
			Size: item.Size, DurationMS: item.DurationMS,
			OriginalFilename: item.OriginalFilename,
		})
	}
	return providerwrite.Fingerprint("provider-publish-v2", payload)
}
