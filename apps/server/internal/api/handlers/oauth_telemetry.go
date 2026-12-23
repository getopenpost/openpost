package handlers

import (
	"context"
	"errors"
	"log"

	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/account_saver"
	"github.com/openpost/backend/internal/services/publishingconnections"
	"github.com/openpost/backend/internal/telemetry"
)

// accountsConnected answers a finished sign-in and records it, whichever way
// the network was connected.
func (h *OAuthHandler) accountsConnected(ctx context.Context, workspaceID string, accounts []*models.SocialAccount) AccountConnectionResponse {
	first := accounts[0]
	h.captureDestinationConnected(ctx, middleware.GetUserID(ctx), workspaceID, first.Platform, len(accounts), first.ClaimedFirst)
	return h.normalizedAccountConnectionResponse(workspaceID, accounts, first.ClaimedFirst)
}

func (h *OAuthHandler) captureDestinationConnected(ctx context.Context, userID, workspaceID, platformName string, accountCount int, firstConnection bool) {
	h.captureConnection(ctx, telemetry.Event{
		Name: telemetry.EventDestinationConnected, DistinctID: userID, WorkspaceID: workspaceID,
		Properties: map[string]any{"platform": platformName, "account_count": accountCount, "first_connection": firstConnection},
	})
}

func (h *OAuthHandler) captureDestinationConnectionFailed(ctx context.Context, platformName, reason string, workspaceIDs ...string) {
	event := telemetry.Event{
		Name: telemetry.EventDestinationConnectionFailed, DistinctID: middleware.GetUserID(ctx),
		Properties: map[string]any{"platform": platformName, "reason": reason},
	}
	if len(workspaceIDs) > 0 {
		event.WorkspaceID = workspaceIDs[0]
	}
	if event.DistinctID == "" && event.WorkspaceID == "" {
		return // Anybody can open a callback address; nobody was connecting anything.
	}
	h.captureConnection(ctx, event)
}

func (h *OAuthHandler) captureConnection(ctx context.Context, event telemetry.Event) {
	if h.telemetry == nil {
		return
	}
	if err := h.telemetry.Capture(ctx, event); err != nil {
		log.Printf("Failed to enqueue account connection telemetry: %v", err)
	}
}

func (h *OAuthHandler) captureZernioFailure(ctx context.Context, workspaceID, network string, err error) {
	if reason := zernioFailureReason(err); reason != "" {
		h.captureDestinationConnectionFailed(ctx, network, reason, workspaceID)
	}
}

// zernioFailureReason is empty while Zernio is still confirming the sign-in,
// because the page asks again and that is not a failure.
func zernioFailureReason(err error) string {
	var limit account_saver.SocialAccountLimitError
	switch {
	case err == nil, errors.Is(err, publishingconnections.ErrPending):
		return ""
	case errors.As(err, &limit):
		return "account_limit"
	case errors.Is(err, publishingconnections.ErrPlan):
		return "plan_required"
	case errors.Is(err, publishingconnections.ErrState):
		return "invalid_state"
	case errors.Is(err, publishingconnections.ErrForbidden):
		return "workspace_access_denied"
	case errors.Is(err, publishingconnections.ErrLogin), errors.Is(err, publishingconnections.ErrHosted):
		return "provider_unavailable"
	case errors.Is(err, publishingconnections.ErrConflict):
		return "identity_mismatch"
	case errors.Is(err, publishingconnections.ErrDiscovery):
		return "connection_unverified"
	default:
		return "other"
	}
}
