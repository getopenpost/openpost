package imagegeneration

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/services/aiusage"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

// HandleJob advances a saved request. A lease fences import and accounting;
// submitting without a receipt is terminally ambiguous after interruption.
func (s *Service) HandleJob(ctx context.Context, payload string) error {
	var input struct {
		RunID string `json:"run_id"`
	}
	if json.Unmarshal([]byte(payload), &input) != nil || input.RunID == "" {
		return ErrInvalid
	}
	if s == nil || s.storage == nil || s.importer == nil {
		return ErrUnavailable
	}
	var stored record
	if err := s.db.NewSelect().Model(&stored).Where("id = ?", input.RunID).Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return err
	}
	if terminal(stored.State) && (stored.ProviderRequestID == "" || stored.BillingState != "pending") {
		return s.clearStaging(ctx, &stored)
	}
	return s.advanceLeased(ctx, &stored)
}

func (s *Service) advanceLeased(ctx context.Context, stored *record) error {
	timeout := 2 * time.Minute
	if stored.imageProvider() == "openai" {
		timeout = 4*time.Minute + 30*time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	now := time.Now().UTC()
	token := uuid.NewString()
	leaseUntil := now.Add(timeout + time.Minute)
	claim, err := s.db.NewUpdate().Model((*record)(nil)).Set("lease_token = ?", token).Set("lease_expires_at = ?", leaseUntil).Where("id = ? AND (lease_expires_at IS NULL OR lease_expires_at < ?)", stored.ID, now).Exec(ctx)
	if err != nil {
		return err
	}
	count, err := claim.RowsAffected()
	if err != nil {
		return err
	}
	if count == 0 {
		return ErrPending
	}
	stored.LeaseToken = token
	defer func() {
		finish, stop := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer stop()
		_, _ = s.db.NewUpdate().Model((*record)(nil)).Set("lease_token = ''").Set("lease_expires_at = NULL").Where("id = ? AND lease_token = ?", stored.ID, token).Exec(finish)
	}()
	// Re-read after claiming, since another completed lease may race.
	if err = s.db.NewSelect().Model(stored).Where("id = ? AND lease_token = ?", stored.ID, token).Scan(ctx); err != nil {
		return err
	}
	if err := s.advance(ctx, stored); err != nil {
		return err
	}
	return s.clearStaging(ctx, stored)
}

func terminal(state string) bool {
	return state == "completed" || state == "failed" || state == "unknown"
}

func (s *Service) advance(ctx context.Context, stored *record) error {
	provider, err := s.providerFor(ctx, stored)
	keyGone := errors.Is(err, ai.ErrMediaKey)
	if err != nil && !keyGone {
		return ErrUnavailable
	}
	if stored.imageProvider() != "openai" && provider == nil && !keyGone {
		return ErrUnavailable
	}
	stored.provider = provider
	if terminal(stored.State) {
		return s.reconcileCost(ctx, stored)
	}
	stored.unanswered = stored.lostAnswer()
	if keyGone {
		return s.fail(ctx, stored, messageAccountKey)
	}
	var request ImageGenerationRequest
	var authority workspaceaccess.StoredAuthority
	if json.Unmarshal([]byte(stored.RequestJSON), &request) != nil || json.Unmarshal([]byte(stored.AuthorityJSON), &authority) != nil {
		return s.fail(ctx, stored, "The saved image request is invalid.")
	}
	if stored.imageProvider() == "openai" {
		if stored.State != "queued" || stored.ProviderRequestID != "" {
			return s.recoverOpenAI(ctx, stored, request, authority)
		}
		if s.direct == nil {
			return ErrUnavailable
		}
		return s.submit(ctx, stored, request, authority)
	}
	return s.advanceFal(ctx, stored, request, authority)
}

func (s *Service) advanceFal(ctx context.Context, stored *record, request ImageGenerationRequest, authority workspaceaccess.StoredAuthority) error {
	if stored.State == "submitting" && stored.ProviderRequestID == "" && !stored.usesAccount() {
		stored.State, stored.ErrorMessage, stored.BillingState = "unknown", "The provider may have accepted this request, but its receipt was not received. Check fal before starting another generation.", "unknown"
		return s.end(ctx, stored)
	}
	if stored.ProviderRequestID == "" {
		return s.submit(ctx, stored, request, authority)
	}
	status, err := stored.provider.ImageStatus(ctx, stored.Endpoint, stored.ProviderRequestID)
	if err != nil {
		if time.Since(stored.CreatedAt) > 24*time.Hour {
			return s.fail(ctx, stored, "The provider result could not be recovered. The request receipt is retained for support.")
		}
		return ErrPending
	}
	if status.Failed {
		if status.Message != "" {
			return s.fail(ctx, stored, status.Message)
		}
		return s.fail(ctx, stored, stored.providerName()+" could not create this image. Review the prompt or try another image.")
	}
	if status.State != "completed" {
		if stored.usesAccount() && time.Since(stored.CreatedAt) > 24*time.Hour {
			return s.fail(ctx, stored, "The provider did not finish this image.")
		}
		stored.State = status.State
		if err = s.save(ctx, stored); err != nil {
			return err
		}
		return ErrPending
	}
	return s.importResult(ctx, stored, request, authority)
}

func (s *Service) submit(ctx context.Context, stored *record, request ImageGenerationRequest, authority workspaceaccess.StoredAuthority) error {
	decision, err := workspaceaccess.NewAuthorizer(s.db).AuthorizeStored(ctx, authority, workspaceaccess.LevelEdit)
	if err != nil {
		return err
	}
	if !decision.Allowed {
		return s.fail(ctx, stored, "Workspace access no longer allows image generation.")
	}
	input, err := s.providerInput(ctx, request)
	input.RequestID = stored.ID
	if err != nil {
		return s.fail(ctx, stored, "The source image or selection is no longer available or exceeds the image limits.")
	}
	stored.State = "submitting"
	err = s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if err := recordDispatch(ctx, tx, stored, request, authority.OrganizationID); err != nil {
			return err
		}
		return saveRecord(ctx, tx, stored)
	})
	if err != nil {
		return err
	}
	if stored.imageProvider() == "openai" {
		return s.submitOpenAI(ctx, stored, input, request, authority)
	}
	receipt, submitErr := stored.provider.SubmitImage(ctx, input)
	// Persist receipts even if the worker is shutting down or the request timed out.
	writeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	if submitErr != nil && stored.usesAccount() {
		return s.accountSubmitError(writeCtx, stored, submitErr)
	}
	if submitErr != nil {
		if errors.Is(submitErr, ai.ErrImageRejected) {
			return s.fail(writeCtx, stored, "fal rejected this request. Review the prompt, image and provider configuration before trying again.")
		}
		stored.State, stored.ErrorMessage, stored.BillingState = "unknown", "The provider may have accepted this request, but its receipt was not received. Check fal before starting another generation.", "unknown"
		return s.end(writeCtx, stored)
	}
	stored.ProviderRequestID, stored.State = receipt, "queued"
	if err = s.save(writeCtx, stored); err != nil {
		return err
	}
	return ErrPending
}

// recordDispatch adds what the instance pays for to the ledger. A Workspace
// key pays for itself.
func recordDispatch(ctx context.Context, db bun.IDB, stored *record, request ImageGenerationRequest, organizationID string) error {
	model, operation := stored.Endpoint, request.Operation
	switch account := stored.account(); {
	case account.ServerKey:
		model = request.Model
	case account.Provider != "":
		return nil
	case stored.imageProvider() == "openai":
		model, operation = request.Model, "image_"+request.Operation
	}
	identity := aiusage.EditorIdentity{WorkspaceID: stored.WorkspaceID, UserID: stored.UserID, ProjectID: stored.ProjectID, RunID: "image:" + stored.ID}
	_, err := aiusage.RecordGenerationDispatch(ctx, db, identity, organizationID, stored.imageProvider(), model, operation)
	return err
}

func (s *Service) importResult(ctx context.Context, stored *record, request ImageGenerationRequest, authority workspaceaccess.StoredAuthority) error {
	// Keep paid success visible even when downloading or Media admission fails.
	stored.State = "saving"
	if err := s.save(ctx, stored); err != nil {
		return err
	}
	content, err := stored.provider.ImageResult(ctx, stored.Endpoint, stored.ProviderRequestID)
	if err != nil {
		return s.deliveryFailure(ctx, stored)
	}
	return s.importPixels(ctx, stored, request, authority, content)
}

func (s *Service) importPixels(ctx context.Context, stored *record, request ImageGenerationRequest, authority workspaceaccess.StoredAuthority, content []byte) error {
	content, err := outputPNG(content, request)
	if err != nil {
		return s.fail(ctx, stored, "The generated image could not be safely decoded.")
	}
	decision, err := workspaceaccess.NewAuthorizer(s.db).AuthorizeStored(ctx, authority, workspaceaccess.LevelEdit)
	if err != nil {
		return err
	}
	if !decision.Allowed {
		return s.fail(ctx, stored, "Workspace access changed before the image could be saved.")
	}
	media, err := s.importer.ImportGeneratedImage(ctx, MediaImport{Provider: stored.imageProvider(), WorkspaceID: stored.WorkspaceID, ParentMediaID: stored.SourceMediaID, ProjectID: request.ProjectID, PageID: request.PageID, RunID: stored.ID, Recipe: recipeJSON(request, stored.ProviderRequestID), Content: content})
	if err != nil {
		return s.deliveryFailure(ctx, stored)
	}
	stored.ResultMediaID, stored.State, stored.ErrorMessage = media.ID, "completed", ""
	if err = s.end(ctx, stored); err != nil {
		return err
	}
	return s.reconcileCost(ctx, stored)
}

func (s *Service) deliveryFailure(ctx context.Context, stored *record) error {
	if time.Since(stored.CreatedAt) > 24*time.Hour {
		if stored.State == "submitting" {
			return s.finishOpenAIError(ctx, stored, ai.ImageResponse{}, ErrPending)
		}
		return s.fail(ctx, stored, "The generated image could not be saved. The provider receipt and any reported cost are retained.")
	}
	stored.ErrorMessage = "OpenPost is retrying the Media save without generating again."
	if err := s.save(ctx, stored); err != nil {
		return err
	}
	return ErrPending
}

func (s *Service) fail(ctx context.Context, stored *record, message string) error {
	stored.State, stored.ErrorMessage = "failed", message
	if stored.ProviderRequestID == "" && stored.BillingState == "pending" {
		stored.BillingState = "not_charged"
		if stored.unanswered {
			stored.BillingState = "unknown"
		}
	}
	if err := s.end(ctx, stored); err != nil {
		return err
	}
	return s.reconcileCost(ctx, stored)
}

func (s *Service) reconcileCost(ctx context.Context, stored *record) error {
	if stored.imageProvider() == "openai" || stored.ProviderRequestID == "" || stored.BillingState != "pending" {
		return nil
	}
	// Without its key the cost cannot be read, but the wait for it still ends.
	if stored.provider != nil {
		cost, err := stored.provider.ImageCost(ctx, stored.Endpoint, stored.ProviderRequestID)
		if err == nil && cost != nil {
			stored.CostMicrousd, stored.BillingState = cost, "reported"
			return s.save(ctx, stored)
		}
	}
	if time.Since(stored.CreatedAt) > 72*time.Hour {
		stored.BillingState = "unknown"
		return s.save(ctx, stored)
	}
	return ErrBillingPending
}

func saveRecord(ctx context.Context, db bun.IDB, stored *record) error {
	stored.UpdatedAt = time.Now().UTC()
	result, err := db.NewUpdate().Model(stored).Column("state", "provider_request_id", "result_media_id", "billing_state", "cost_microusd", "error_message", "updated_at").Where("id = ? AND lease_token = ?", stored.ID, stored.LeaseToken).Exec(ctx)
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err == nil && count != 1 {
		return ErrConflict
	}
	return err
}

func (s *Service) save(ctx context.Context, stored *record) error {
	return s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		return saveOutcome(ctx, tx, stored)
	})
}

// end saves the state no later attempt changes and tells the person who asked.
func (s *Service) end(ctx context.Context, stored *record) error {
	return s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if err := saveOutcome(ctx, tx, stored); err != nil {
			return err
		}
		s.notifyEnded(ctx, tx, stored)
		return nil
	})
}

func saveOutcome(ctx context.Context, tx bun.Tx, stored *record) error {
	if err := saveRecord(ctx, tx, stored); err != nil {
		return err
	}
	return aiusage.SetGenerationOutcome(ctx, tx, "image:"+stored.ID, stored.ProviderRequestID, stored.State, stored.CostMicrousd)
}

func (r *record) imageProvider() string {
	if r.Endpoint == ai.OpenAIImageEndpoint(false) || r.Endpoint == ai.OpenAIImageEndpoint(true) {
		return "openai"
	}
	if r.usesAccount() {
		return r.account().Provider
	}
	return "fal"
}
