package publisher

import (
	"context"
	"fmt"
	"log"
	"path/filepath"
	"strings"
	"time"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/openpost/backend/internal/services/publicationtracking"
	"github.com/openpost/backend/internal/textutil"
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
	if s.storage == nil {
		return platform.PublishResult{}, fmt.Errorf("media storage is not configured")
	}
	inputs := make([]platform.UploadMediaRequest, 0, len(media))
	for _, item := range media {
		reader, err := s.storage.Open(ctx, filepath.Base(item.FilePath))
		if err != nil {
			return platform.PublishResult{}, fmt.Errorf("opening media file %s: %w", item.FilePath, err)
		}
		defer reader.Close()
		inputs = append(inputs, platform.UploadMediaRequest{
			MimeType:   item.MimeType,
			Filename:   textutil.FirstNonEmptyRaw(item.OriginalFilename, filepath.Base(item.FilePath)),
			Size:       item.Size,
			Reader:     reader,
			Width:      item.Width,
			Height:     item.Height,
			DurationMS: item.DurationMS,
		})
	}
	return direct.PublishWithMedia(ctx, token, accountID, req, inputs)
}

func (s *Service) publishProviderWithUsage(
	ctx context.Context,
	scope providerWriteScope,
	phase string,
	req *platform.PublishRequest,
	media []models.MediaAttachment,
) (platform.PublishResult, error) {
	if scope.deliveryTarget == nil || scope.operationID == "" || scope.authorization == nil || scope.authorization.SocialAccountID == "" || scope.authorization.TargetKey == "" {
		return platform.PublishResult{}, fmt.Errorf("provider write ownership is required")
	}
	authorization := scope.authorization
	workspaceID, providerName := scope.publication.WorkspaceID, scope.account.Platform
	provider, token, accountID := scope.provider, scope.token, scope.account.AccountID
	fingerprint, err := providerPublishFingerprint(authorization, req, media)
	if err != nil {
		return platform.PublishResult{}, err
	}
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
		result, callErr := call(&requestCopy)
		s.settleProviderCost(dispatchCtx, reservation, callErr, isDefiniteUnbilledProviderFailure(callErr))
		return result, callErr
	}
	send := func(sendCtx context.Context, control *providerwrite.Control) (platform.PublishResult, error) {
		return dispatch(sendCtx, control, phase, func(request *platform.PublishRequest) (platform.PublishResult, error) {
			return s.publishProvider(sendCtx, provider, token, accountID, request, media)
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
	if resumer, ok := provider.(platform.PublishResumer); ok {
		resume = func(resumeCtx context.Context, control *providerwrite.Control, reference string) (platform.PublishResult, error) {
			return dispatch(resumeCtx, control, phase+"-resume", func(request *platform.PublishRequest) (platform.PublishResult, error) {
				return resumer.ResumePublish(resumeCtx, token, accountID, request, reference)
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
