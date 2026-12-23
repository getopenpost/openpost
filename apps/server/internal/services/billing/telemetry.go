package billing

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log"

	"github.com/PaddleHQ/paddle-go-sdk/v5"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/telemetry"
	"github.com/uptrace/bun"
)

// SetTelemetry reports trials, payments and cancellations as Paddle confirms them.
func (s *Service) SetTelemetry(recorder telemetry.Recorder) { s.telemetry = recorder }

// subscriptionChange is the stored subscription before a newer snapshot replaced
// it. Paddle sends several events for one change. Only the one that is stored
// finds a difference, so each step is reported once.
type subscriptionChange struct {
	before models.BillingSubscription
	stored bool
}

func (c *subscriptionChange) readBefore(ctx context.Context, tx bun.Tx, organizationID string) error {
	err := tx.NewSelect().Model(&c.before).Where("organization_id = ?", organizationID).Scan(ctx)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("loading the current billing subscription: %w", err)
	}
	return nil
}

func (s *Service) captureSubscriptionChange(ctx context.Context, userID string, change subscriptionChange, after *models.BillingSubscription) {
	if s.telemetry == nil || !change.stored {
		return
	}
	for _, event := range s.subscriptionEvents(change.before, after) {
		event.DistinctID, event.WorkspaceID, event.Timestamp = userID, after.WorkspaceID, after.ProviderUpdatedAt
		if err := s.telemetry.Capture(ctx, event); err != nil {
			log.Printf("Failed to enqueue subscription telemetry: %v", err)
		}
	}
}

const (
	statusTrialing = string(paddle.SubscriptionStatusTrialing)
	statusActive   = string(paddle.SubscriptionStatusActive)
	statusPastDue  = string(paddle.SubscriptionStatusPastDue)
	statusCanceled = string(paddle.SubscriptionStatusCanceled)
)

// subscriptionStatusEvent names what a new status means, or is empty when it
// is no step anybody asks about, such as a late payment that arrived.
func subscriptionStatusEvent(before, after string) string {
	switch {
	case before == after:
		return ""
	case after == statusTrialing && before == "":
		return telemetry.EventTrialStarted
	case after == statusActive && (before == "" || before == statusTrialing):
		return telemetry.EventSubscriptionStarted
	case after == statusPastDue:
		return telemetry.EventSubscriptionPastDue
	case after == statusCanceled:
		return telemetry.EventSubscriptionCanceled
	}
	return ""
}

func (s *Service) subscriptionEvents(before models.BillingSubscription, after *models.BillingSubscription) []telemetry.Event {
	if before.ProviderSubscriptionID != after.ProviderSubscriptionID {
		before = models.BillingSubscription{}
	}
	planID, period := s.catalogPlanForPrice(after.ProviderPriceID)
	var events []telemetry.Event
	add := func(name string, extra map[string]any) {
		properties := map[string]any{"plan_id": planID, "billing_period": period}
		for key, value := range extra {
			properties[key] = value
		}
		events = append(events, telemetry.Event{Name: name, Properties: properties})
	}
	duringTrial := map[string]any{"during_trial": before.Status == statusTrialing || after.Status == statusTrialing}

	switch name := subscriptionStatusEvent(before.Status, after.Status); name {
	case "":
	case telemetry.EventSubscriptionStarted:
		add(name, map[string]any{"after_trial": before.Status == statusTrialing})
	case telemetry.EventSubscriptionCanceled:
		add(name, duringTrial)
	default:
		add(name, nil)
	}
	if previousPlan, previousPeriod := s.catalogPlanForPrice(before.ProviderPriceID); previousPlan != "" && before.ProviderPriceID != after.ProviderPriceID {
		add(telemetry.EventSubscriptionPlanChanged, map[string]any{"previous_plan_id": previousPlan, "previous_billing_period": previousPeriod})
	}
	if after.CancelAtPeriodEnd && !before.CancelAtPeriodEnd {
		add(telemetry.EventSubscriptionCancelRequested, duringTrial)
	}
	return events
}
