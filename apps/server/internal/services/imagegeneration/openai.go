package imagegeneration

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/inflight"
	"github.com/openpost/backend/internal/services/aiusage"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

func stagedImageKey(id string) string { return "image-generation/" + id + ".json" }

func (s *Service) clearStaging(ctx context.Context, stored *record) error {
	if stored.imageProvider() != "openai" || !terminal(stored.State) {
		return nil
	}
	return s.storage.Delete(ctx, stagedImageKey(stored.ID))
}

// The direct Images API has no later download by receipt. Save its response
// under the run's stable key before Media admission, so retrying the import
// (even following a crash before the SQL commit) never resubmits the prompt.
func (s *Service) submitOpenAI(ctx context.Context, stored *record, input ai.ImageRequest, request ImageGenerationRequest, authority workspaceaccess.StoredAuthority) error {
	input.Model, input.UserID, input.Endpoint = request.Model, stored.UserID, stored.Endpoint
	result, err := s.direct.GenerateImage(ctx, input)
	defer result.Release()
	if err != nil {
		var exhausted *aiusage.Exhausted
		if errors.As(err, &exhausted) {
			return s.blocked(ctx, stored, exhausted)
		}
		return s.finishOpenAIError(ctx, stored, result, err)
	}
	staged, err := json.Marshal(result)
	if err == nil {
		stageCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 20*time.Second)
		_, err = s.storage.Save(stageCtx, stagedImageKey(stored.ID), bytes.NewReader(staged))
		cancel()
	}
	if err != nil {
		stored.State, stored.ErrorMessage = "failed", "OpenAI returned an image, but OpenPost could not store it. Check Media storage before trying again."
		return s.saveOpenAIResponse(ctx, stored, result)
	}
	// Persist both the receipt and the pixels before waiting for Media.
	stored.State = "saving"
	if err := s.saveOpenAIResponse(ctx, stored, result); err != nil {
		return err
	}
	ctx, release, err := inflight.WithUploadBuffer(ctx, stored.UserID, int64(len(result.Content))+maxPNGBytes)
	if err != nil {
		return ErrPending
	}
	defer release()
	result.Release()
	return s.importPixels(ctx, stored, request, authority, result.Content, "")
}

func (s *Service) recoverOpenAI(ctx context.Context, stored *record, request ImageGenerationRequest, authority workspaceaccess.StoredAuthority) error {
	ctx, release, err := inflight.WithUploadBuffer(ctx, stored.UserID, maxInputBytes+maxPNGBytes)
	if err != nil {
		return ErrPending
	}
	defer release()
	blob, err := s.storage.Open(ctx, stagedImageKey(stored.ID))
	if err != nil {
		if stored.State == "submitting" && errors.Is(err, fs.ErrNotExist) {
			return s.finishOpenAIError(ctx, stored, ai.ImageResponse{}, err)
		}
		return s.deliveryFailure(ctx, stored)
	}
	defer blob.Close()
	var result ai.ImageResponse
	// A base64-encoded 32 MiB PNG plus small receipt metadata.
	if err := json.NewDecoder(io.LimitReader(blob, 44<<20)).Decode(&result); err != nil {
		return s.deliveryFailure(ctx, stored)
	}
	if stored.State != "saving" {
		stored.State = "saving"
		if err := s.saveOpenAIResponse(ctx, stored, result); err != nil {
			return err
		}
	}
	return s.importPixels(ctx, stored, request, authority, result.Content, "")
}

func rejectedMessage(err error) string {
	if ai.RefusesAccount(err) {
		return ai.Unavailable
	}
	return "The image service did not accept this request. Change the prompt or the image, then try again."
}

func (s *Service) finishOpenAIError(ctx context.Context, stored *record, result ai.ImageResponse, err error) error {
	switch {
	case errors.Is(err, ai.ErrImageRejected):
		stored.State, stored.BillingState, stored.ErrorMessage = "failed", "not_charged", rejectedMessage(err)
	case result.CostMicrousd != nil:
		stored.State, stored.ErrorMessage = "failed", "OpenAI reported usage but did not return a usable image."
	default:
		stored.State, stored.ErrorMessage = "unknown", "OpenAI may have accepted the request. Check usage before generating again."
	}
	return s.saveOpenAIResponse(ctx, stored, result)
}

func (s *Service) saveOpenAIResponse(ctx context.Context, stored *record, result ai.ImageResponse) error {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	stored.ProviderRequestID, stored.CostMicrousd = result.RequestID, result.CostMicrousd
	if stored.CostMicrousd != nil {
		stored.BillingState = "estimated"
	} else if stored.BillingState == "pending" {
		stored.BillingState = "unknown"
	}
	return s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if err := saveOutcome(ctx, tx, stored); err != nil {
			return err
		}
		if err := aiusage.SetImageTokens(ctx, tx, "image:"+stored.ID, result.InputTokens, result.OutputTokens, result.TotalTokens); err != nil {
			return err
		}
		if terminal(stored.State) {
			s.notifyEnded(ctx, tx, stored)
		}
		return nil
	})
}
