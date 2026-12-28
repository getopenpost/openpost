package analytics

import (
	"context"
	"errors"
	"log"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/usage"
)

// Reserve the full requested resource count before I/O. Partial responses and
// transport failures retain conservative exposure; provider invoices remain
// authoritative. We do not assume X's owner discount or best-effort daily dedup.
func (s *Service) reserveAnalyticsReadCost(ctx context.Context, account models.SocialAccount, operation string, units int64) (func(error), error) {
	if account.PublishingConnectionID != "" || account.Platform != "x" || s.usage == nil {
		return func(error) {}, nil
	}
	return s.reserveXRead(ctx, account, operation, units, false)
}

// External X discovery requires positive, durable metering even if a policy
// was removed between account eligibility and this provider request.
func (s *Service) reserveXRead(ctx context.Context, account models.SocialAccount, operation string, units int64, requireBudget bool) (func(error), error) {
	if s.usage == nil {
		return nil, xReadCostUnavailable()
	}
	key := "analytics:" + uuid.NewString()
	reserved, err := s.usage.ReserveProviderCost(ctx, usage.ProviderCostEventInput{WorkspaceID: account.WorkspaceID, Provider: usage.ProviderX, Operation: operation, OperationKey: key, Units: units, OccurredAt: s.now()})
	if errors.Is(err, usage.ErrProviderCostBudgetExceeded) {
		return nil, xReadCostUnavailable()
	}
	if err != nil {
		return nil, err
	}
	if requireBudget && (!reserved.Enabled || !reserved.Reserved || reserved.CostMicrousd <= 0) {
		if reserved.Reserved {
			if err := s.usage.ReleaseProviderCost(ctx, key); err != nil {
				return nil, err
			}
		}
		return nil, xReadCostUnavailable()
	}
	if !reserved.Enabled {
		return func(error) {}, nil
	}
	return s.settleXRead(ctx, key), nil
}

func (s *Service) settleXRead(ctx context.Context, key string) func(error) {
	return func(readErr error) {
		settleCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		var settleErr error
		var httpErr *platform.HTTPError
		var analyticsErr *platform.AnalyticsError
		switch {
		case readErr == nil:
			_, settleErr = s.usage.ConfirmProviderCost(settleCtx, key)
		case errors.As(readErr, &httpErr) && httpErr.StatusCode >= http.StatusBadRequest && httpErr.StatusCode < http.StatusInternalServerError:
			settleErr = s.usage.ReleaseProviderCost(settleCtx, key)
		case errors.As(readErr, &analyticsErr) && analyticsErr.Code == "credits_depleted":
			settleErr = s.usage.ReleaseProviderCost(settleCtx, key)
		default:
			settleErr = s.usage.MarkProviderCostUnknown(settleCtx, key)
		}
		if settleErr != nil {
			log.Printf("[Analytics] provider cost settlement failed: %v", settleErr)
		}
	}
}

func xReadCostUnavailable() error {
	return &platform.AnalyticsError{Status: platform.AnalyticsStatusRateLimited, Code: "provider_budget_exceeded", RetryAfter: 24 * time.Hour}
}
