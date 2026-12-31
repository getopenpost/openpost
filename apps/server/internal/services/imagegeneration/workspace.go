package imagegeneration

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/openpost/backend/internal/ai"
)

const (
	workspaceProvider     = "studiorouter"
	workspaceSubmitWindow = time.Hour
)

func workspaceEndpoint(r ImageGenerationRequest) string { return r.Provider + "/" + r.Mode }

func (r *record) usesWorkspaceKey() bool {
	return strings.HasPrefix(r.Endpoint, workspaceProvider+"/")
}

func validateWorkspaceModel(r ImageGenerationRequest) error {
	options, err := json.Marshal(r.Options)
	if err != nil || len(options) > 64<<10 || r.Provider != workspaceProvider || r.Model == "" || r.Mode == "" {
		return ErrInvalid
	}
	// These models take no mask, so filling a selection needs a built-in one.
	if !slices.Contains([]string{"generate", "edit"}, r.Operation) {
		return ErrInvalid
	}
	return nil
}

// providerFor returns the provider that accepted, or will accept, the request.
func (s *Service) providerFor(ctx context.Context, stored *record) (ai.ImageProvider, error) {
	if !stored.usesWorkspaceKey() {
		return s.provider, nil
	}
	if s.workspaceImages == nil {
		return nil, ErrUnavailable
	}
	return s.workspaceImages(ctx, stored.WorkspaceID)
}

func (r *record) providerName() string {
	if r.usesWorkspaceKey() {
		return "Studio Router"
	}
	return "fal"
}

// workspaceSubmitError settles a submission the provider did not accept. The
// run ID identifies the request, so a missing answer is safe to ask for again.
func (s *Service) workspaceSubmitError(ctx context.Context, stored *record, err error) error {
	var refused *ai.MediaRefused
	switch {
	case errors.As(err, &refused):
		return s.fail(ctx, stored, refused.Message)
	case errors.Is(err, ai.ErrMediaKey):
		return s.fail(ctx, stored, "Studio Router does not accept this API key. Replace it in Settings.")
	case time.Since(stored.CreatedAt) > workspaceSubmitWindow:
		return s.fail(ctx, stored, "Studio Router did not answer. Try again later.")
	}
	return ErrPending
}
