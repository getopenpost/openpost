package mediageneration

import (
	"bytes"
	"context"
	"errors"
	"io"

	"github.com/openpost/backend/internal/ai"
)

const maxImageResultBytes = 50 << 20

// WorkspaceImages runs the models a Workspace key opens for the Image Editor,
// which keeps its own requests, review and undo.
func (s *Service) WorkspaceImages(ctx context.Context, workspaceID string) (ai.ImageProvider, error) {
	key, err := s.key(ctx, workspaceID)
	if errors.Is(err, ErrNotConnected) {
		return nil, ai.ErrMediaKey
	}
	if err != nil {
		return nil, err
	}
	return &workspaceImages{service: s, key: key}, nil
}

type workspaceImages struct {
	service *Service
	key     string
}

func (w *workspaceImages) SubmitImage(ctx context.Context, input ai.ImageRequest) (string, error) {
	request := ai.MediaRequest{Model: input.Model, Mode: input.Mode, Prompt: input.Prompt, Options: input.Options}
	if len(input.Source) > 0 {
		mode, err := w.service.mode(ctx, input.Model, input.Mode)
		if err != nil {
			return "", err
		}
		slot, found := imageInput(mode)
		if !found {
			return "", &ai.MediaRefused{Message: "This model cannot edit an image."}
		}
		link, err := w.service.provider.UploadMedia(ctx, w.key, "image/png", int64(len(input.Source)), bytes.NewReader(input.Source))
		if err != nil {
			return "", err
		}
		if slot.List {
			request.Inputs = map[string]any{slot.Name: []string{link}}
		} else {
			request.Inputs = map[string]any{slot.Name: link}
		}
	}
	job, err := w.service.provider.SubmitMedia(ctx, w.key, input.RequestID, request)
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

func (w *workspaceImages) ImageStatus(ctx context.Context, _, id string) (ai.ImageStatus, error) {
	job, err := w.service.provider.MediaJob(ctx, w.key, id)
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

func (w *workspaceImages) ImageResult(ctx context.Context, _, id string) ([]byte, error) {
	job, err := w.service.provider.MediaJob(ctx, w.key, id)
	if err != nil {
		return nil, err
	}
	if len(job.Outputs) == 0 {
		return nil, ai.ErrMediaUnavailable
	}
	body, err := w.service.provider.DownloadMedia(ctx, job.Outputs[0], maxImageResultBytes)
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

func (w *workspaceImages) ImageCost(ctx context.Context, _, id string) (*int64, error) {
	job, err := w.service.provider.MediaJob(ctx, w.key, id)
	if err == nil && job.State == ai.MediaJobFailed && job.CostMicrousd == nil {
		// No later charge follows a failed job.
		return new(int64), nil
	}
	return job.CostMicrousd, err
}
