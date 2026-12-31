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
	accountSubmitWindow = time.Hour

	messageAccountKey = "The provider does not accept the saved API key. An admin can change it in Settings."
)

// AccountImages opens image models behind a generation key.
type AccountImages interface {
	ImageAccount(ctx context.Context, workspaceID, provider string) (ai.MediaAccount, error)
	OpenImages(ctx context.Context, workspaceID string, account ai.MediaAccount) (ai.ImageProvider, error)
}

const (
	workspaceKeyPrefix = "workspace-key/"
	serverKeyPrefix    = "server-key/"
)

// accountEndpoint pins the account and mode, whatever is configured later.
func accountEndpoint(account ai.MediaAccount, mode string) string {
	prefix := workspaceKeyPrefix
	if account.ServerKey {
		prefix = serverKeyPrefix
	}
	return prefix + account.Provider + "/" + mode
}

// account is empty for a request to a built-in model.
func (r *record) account() ai.MediaAccount {
	rest, server := strings.CutPrefix(r.Endpoint, serverKeyPrefix)
	if !server {
		var own bool
		if rest, own = strings.CutPrefix(r.Endpoint, workspaceKeyPrefix); !own {
			return ai.MediaAccount{}
		}
	}
	provider, _, _ := strings.Cut(rest, "/")
	return ai.MediaAccount{Provider: provider, ServerKey: server}
}

func (r *record) usesAccount() bool { return r.account().Provider != "" }

func validateAccountModel(r ImageGenerationRequest) error {
	options, err := json.Marshal(r.Options)
	if err != nil || len(options) > 64<<10 || r.Model == "" || r.Mode == "" {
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
	if !stored.usesAccount() {
		return s.provider, nil
	}
	if s.accounts == nil {
		return nil, ErrUnavailable
	}
	return s.accounts.OpenImages(ctx, stored.WorkspaceID, stored.account())
}

func (r *record) providerName() string {
	if r.usesAccount() {
		return "The provider"
	}
	return "fal"
}

// lostAnswer reports whether an earlier request went out and its answer never came.
func (r *record) lostAnswer() bool {
	return r.usesAccount() && r.State == "submitting" && r.ProviderRequestID == ""
}

// accountSubmitError settles a submission the provider did not accept. The
// run ID identifies the request, so a missing answer is safe to ask for again.
func (s *Service) accountSubmitError(ctx context.Context, stored *record, err error) error {
	var refused *ai.MediaRefused
	switch {
	case errors.As(err, &refused):
		return s.fail(ctx, stored, refused.Message)
	case errors.Is(err, ai.ErrMediaKey):
		return s.fail(ctx, stored, messageAccountKey)
	case time.Since(stored.CreatedAt) > accountSubmitWindow:
		// The request may have arrived even though its answer did not.
		stored.unanswered = true
		return s.fail(ctx, stored, "The provider did not answer. Try again later.")
	}
	return ErrPending
}
