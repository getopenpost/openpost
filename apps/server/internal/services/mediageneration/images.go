package mediageneration

import (
	"bytes"
	"context"
	"errors"
	"io"

	"github.com/openpost/backend/internal/ai"
)

const maxImageResultBytes = 50 << 20

// ImageAccount names the account a new Image Editor request belongs to. The
// Image Editor keeps its own requests, review and undo.
func (s *Service) ImageAccount(ctx context.Context, workspaceID, provider string) (ai.MediaAccount, error) {
	if s.source(provider) == nil {
		return ai.MediaAccount{}, ai.ErrMediaKey
	}
	chosen, err := s.choose(ctx, s.db, workspaceID)
	if err != nil && !errors.Is(err, ErrNotConnected) {
		return ai.MediaAccount{}, err
	}
	server := err == nil && chosen.own == nil && chosen.ID == provider
	return ai.MediaAccount{Provider: provider, ServerKey: server}, nil
}

// OpenImages runs the image models of an account.
func (s *Service) OpenImages(ctx context.Context, workspaceID string, account ai.MediaAccount) (ai.ImageProvider, error) {
	at, err := s.accountAccess(ctx, workspaceID, account)
	if errors.Is(err, ErrNotConnected) {
		return nil, ai.ErrMediaKey
	}
	if err != nil {
		return nil, err
	}
	return &accountImages{at}, nil
}

type accountImages struct{ access }

func (w *accountImages) SubmitImage(ctx context.Context, input ai.ImageRequest) (string, error) {
	model, err := w.catalog.find(ctx, input.Model)
	if err != nil {
		return "", err
	}
	if model.ID != "" && model.Type != "image" {
		return "", &ai.MediaRefused{Message: "This model does not make images."}
	}
	request := ai.MediaRequest{Model: input.Model, Mode: input.Mode, Prompt: input.Prompt, Options: input.Options}
	if len(input.Source) > 0 {
		mode, err := w.catalog.mode(ctx, input.Model, input.Mode)
		if err != nil {
			return "", err
		}
		slot, found := imageInput(mode)
		if !found {
			return "", &ai.MediaRefused{Message: "This model cannot edit an image."}
		}
		link, err := w.UploadMedia(ctx, w.key, "image/png", int64(len(input.Source)), bytes.NewReader(input.Source))
		if err != nil {
			return "", err
		}
		if slot.List {
			request.Inputs = map[string]any{slot.Name: []string{link}}
		} else {
			request.Inputs = map[string]any{slot.Name: link}
		}
	}
	job, err := w.SubmitMedia(ctx, w.key, input.RequestID, request)
	return job.ID, err
}

// imageInput finds where a mode takes a picture, preferring one it needs.
func imageInput(mode ai.GenerationMode) (slot ai.GenerationInput, found bool) {
	for _, input := range mode.Inputs {
		if input.Type != "image" || (found && !input.Required) {
			continue
		}
		slot, found = input, true
		if input.Required {
			break
		}
	}
	return slot, found
}

func (w *accountImages) ImageStatus(ctx context.Context, _, id string) (ai.ImageStatus, error) {
	job, err := w.MediaJob(ctx, w.key, id)
	if err != nil {
		return ai.ImageStatus{}, err
	}
	switch job.State {
	case ai.MediaJobSucceeded:
		return ai.ImageStatus{State: "completed"}, nil
	case ai.MediaJobFailed:
		return ai.ImageStatus{State: "completed", Failed: true, Message: job.Message}, nil
	default:
		return ai.ImageStatus{State: "generating"}, nil
	}
}

func (w *accountImages) ImageResult(ctx context.Context, _, id string) ([]byte, error) {
	job, err := w.MediaJob(ctx, w.key, id)
	if err != nil {
		return nil, err
	}
	if len(job.Outputs) == 0 {
		return nil, ai.ErrMediaUnavailable
	}
	body, err := w.DownloadMedia(ctx, job.Outputs[0], maxImageResultBytes)
	if err != nil {
		return nil, err
	}
	defer body.Close()
	content, err := io.ReadAll(io.LimitReader(body, maxImageResultBytes+1))
	if err != nil || len(content) > maxImageResultBytes {
		return nil, ai.ErrMediaUnavailable
	}
	return content, nil
}

func (w *accountImages) ImageCost(ctx context.Context, _, id string) (*int64, error) {
	job, err := w.MediaJob(ctx, w.key, id)
	if err == nil && job.State == ai.MediaJobFailed && job.CostMicrousd == nil {
		// No later charge follows a failed job.
		return new(int64), nil
	}
	return job.CostMicrousd, err
}
