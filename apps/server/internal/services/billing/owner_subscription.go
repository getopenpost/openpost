package billing

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strconv"
	"time"

	"github.com/PaddleHQ/paddle-go-sdk/v5"
	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

type OwnerSubscription struct {
	Environment    string `json:"environment"`
	OrganizationID string `json:"organization_id"`
	Organization   string `json:"organization"`
	ID             string `json:"id"`
	Status         string `json:"status"`
	Plan           string `json:"plan"`
	Period         string `json:"period"`
	PriceID        string `json:"price_id"`
	PeriodEnd      string `json:"period_end"`
	NextBilledAt   string `json:"next_billed_at"`
	Amount         string `json:"amount"`
	Currency       string `json:"currency"`
	Scheduled      string `json:"scheduled"`
	EffectiveAt    string `json:"effective_at"`
	UpdatedAt      string `json:"updated_at"`
	Action         string `json:"action"`
	Pending        bool   `json:"pending"`
}

type OwnerSubscriptionChange struct {
	Confirmation OwnerConfirmation `json:"confirmation"`
	Subscription OwnerSubscription `json:"subscription"`
	Action       string            `json:"action" enum:"extend_trial,cancel,undo_cancel"`
	Days         int               `json:"days"`
}

type ownerEffect struct {
	EffectiveAt string `json:"effective_at"`
	PriceID     string `json:"price_id"`
}

// Paddle moves the trial period and the item's dates with the first charge.
// Never offer or confirm an extension from a partially updated subscription.
func trialEndsAt(sub *paddle.Subscription, date time.Time) bool {
	if date.IsZero() || sub.Status != paddle.SubscriptionStatusTrialing || sub.ScheduledChange != nil ||
		sub.CurrentBillingPeriod == nil || !parsePaddleTime(sub.CurrentBillingPeriod.EndsAt).Equal(date) ||
		!parsePaddleTime(pointerString(sub.NextBilledAt)).Equal(date) || len(sub.Items) != 1 {
		return false
	}
	item := sub.Items[0]
	return item.Status == paddle.SubscriptionItemStatusTrialing && item.TrialDates != nil &&
		parsePaddleTime(item.TrialDates.EndsAt).Equal(date) && parsePaddleTime(pointerString(item.NextBilledAt)).Equal(date)
}

func (s *Service) ownerStoredSubscription(org string, sub *paddle.Subscription) *bun.SelectQuery {
	return s.db.NewSelect().Model((*models.BillingSubscription)(nil)).
		Where("organization_id = ? AND provider = ? AND provider_subscription_id = ?", org, ProviderPaddle, sub.ID).
		Where("provider_customer_id = ? AND provider_price_id = ?", sub.CustomerID, sub.Items[0].Price.ID)
}

func matchesOwnerSubscription(sub *paddle.Subscription, local *models.BillingSubscription) bool {
	updated := parsePaddleTime(sub.UpdatedAt)
	return sub.ID == local.ProviderSubscriptionID && sub.CustomerID == local.ProviderCustomerID &&
		len(sub.Items) == 1 && sub.Items[0].Recurring && sub.Items[0].Quantity == 1 &&
		sub.Items[0].Price.ID == local.ProviderPriceID && !updated.IsZero() &&
		!updated.Before(local.ProviderUpdatedAt.Truncate(time.Microsecond))
}

func (r resolvedPaddleSubscription) matchesOwnerCheckout(org, subscription string) bool {
	return r.Attempt.OrganizationID == org && r.Attempt.ProviderSubscriptionID == subscription && r.Attempt.Status != "canceled"
}

func (s *Service) ownerSubscriptionSnapshot(ctx context.Context, org string) (OwnerSubscription, *paddle.Subscription, error) {
	env, err := s.ownerEnvironment()
	out := OwnerSubscription{Environment: env, OrganizationID: org}
	if err != nil {
		return out, nil, err
	}
	if err := s.db.NewSelect().Model((*models.Organization)(nil)).Column("name").Where("id = ?", org).Scan(ctx, &out.Organization); err != nil {
		return out, nil, ErrOwnerStale
	}
	var local models.BillingSubscription
	err = s.db.NewSelect().Model(&local).Where("organization_id = ? AND provider = ?", org, ProviderPaddle).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return out, nil, nil
	}
	if err != nil || local.ProviderSubscriptionID == "" || local.ProviderCustomerID == "" {
		return out, nil, ErrOwnerUnavailable
	}
	sub, err := s.api.GetSubscription(ctx, &paddle.GetSubscriptionRequest{SubscriptionID: local.ProviderSubscriptionID, IncludeNextTransaction: true, IncludeRecurringTransactionDetails: true})
	if err != nil || sub == nil {
		return out, nil, ErrOwnerUnavailable
	}
	if !matchesOwnerSubscription(sub, &local) {
		return out, nil, ErrOwnerStale
	}
	resolved, err := s.resolvePaddleSubscription(ctx, sub, nil)
	if err != nil || !resolved.matchesOwnerCheckout(org, sub.ID) || resolved.PlanID != local.PlanID {
		return out, nil, ErrOwnerStale
	}
	// A checkout or webhook can replace the local subscription while the
	// provider read is in flight, independently of the plan-change lock.
	current, err := s.ownerStoredSubscription(org, sub).
		Where("provider_updated_at IS NULL OR provider_updated_at <= ?", parsePaddleTime(sub.UpdatedAt)).
		Where("NOT EXISTS (SELECT 1 FROM billing_checkout_cancellations WHERE checkout_attempt_id = ?)", resolved.Attempt.CheckoutAttemptID).
		Exists(ctx)
	if err != nil || !current {
		return out, nil, ErrOwnerStale
	}
	s.populateOwnerSubscription(&out, sub, resolved)
	return out, sub, nil
}

func (s *Service) populateOwnerSubscription(out *OwnerSubscription, sub *paddle.Subscription, resolved resolvedPaddleSubscription) {
	out.ID = sub.ID
	out.Status = string(sub.Status)
	out.Plan = resolved.Plan.Name
	out.PriceID = resolved.PriceID
	out.Period = s.BillingPeriodForPrice(out.PriceID)
	out.Currency = string(sub.CurrencyCode)
	out.NextBilledAt = pointerString(sub.NextBilledAt)
	out.UpdatedAt = sub.UpdatedAt
	if sub.CurrentBillingPeriod != nil {
		out.PeriodEnd = sub.CurrentBillingPeriod.EndsAt
	}
	if sub.ScheduledChange != nil {
		out.Scheduled = string(sub.ScheduledChange.Action)
		out.EffectiveAt = sub.ScheduledChange.EffectiveAt
	}
	if sub.NextTransaction != nil {
		out.Amount = sub.NextTransaction.Details.Totals.GrandTotal
	} else if out.Scheduled == "cancel" {
		out.Amount = sub.RecurringTransactionDetails.Totals.GrandTotal
	}
	if _, err := strconv.ParseUint(out.Amount, 10, 53); err != nil {
		out.Amount = ""
	}
	out.Action = out.availableAction(sub, s.now().Add(30*time.Minute))
}

func (out *OwnerSubscription) availableAction(sub *paddle.Subscription, cutoff time.Time) string {
	next := parsePaddleTime(out.NextBilledAt)
	end := parsePaddleTime(out.PeriodEnd)
	priced := out.Amount != "" && out.Currency != ""
	if next.After(cutoff) && trialEndsAt(sub, next) && priced {
		return "extend_trial"
	}
	if sub.Status != paddle.SubscriptionStatusActive || !end.After(cutoff) {
		return ""
	}
	if sub.ScheduledChange == nil && next.Equal(end) {
		return "cancel"
	}
	if out.Scheduled == "cancel" && parsePaddleTime(out.EffectiveAt).Equal(end) && priced {
		return "undo_cancel"
	}
	return ""
}

func (s *Service) OwnerSubscription(ctx context.Context, org string) (OwnerSubscription, error) {
	out, sub, err := s.ownerSubscriptionSnapshot(ctx, org)
	if err != nil || sub == nil {
		return out, err
	}
	ops, err := s.pendingOwnerWrites(ctx, out.Environment, org)
	if err != nil {
		return out, err
	}
	for _, op := range ops {
		var effect ownerEffect
		var before OwnerSubscription
		if op.ProviderID != out.ID {
			continue
		}
		if json.Unmarshal(op.Effect, &effect) != nil || json.Unmarshal(op.BeforeState, &before) != nil ||
			before.ID != op.ProviderID || before.OrganizationID != org || before.Action != op.Action ||
			!s.reconcileOwnerEffect(ctx, sub, before, effect) || s.finishOwnerWrite(ctx, op.ID, op.ProviderID, true, nil) != nil {
			out.Pending = true
			out.Action = ""
		}
	}
	return out, nil
}

// Normal webhook reconciliation may immediately cancel a late checkout. An
// owner refresh must never issue that second, unaudited provider write.
type ownerReconciliationAPI struct{ PaddleAPI }

func (ownerReconciliationAPI) CancelSubscription(context.Context, *paddle.CancelSubscriptionRequest) (*paddle.Subscription, error) {
	return nil, ErrOwnerStale
}

func (effect ownerEffect) matchesSubscription(sub *paddle.Subscription, before OwnerSubscription, date time.Time) bool {
	if sub == nil || sub.ID != before.ID || len(sub.Items) != 1 || !sub.Items[0].Recurring || sub.Items[0].Quantity != 1 ||
		sub.Items[0].Price.ID != effect.PriceID || !parsePaddleTime(sub.UpdatedAt).After(parsePaddleTime(before.UpdatedAt)) {
		return false
	}
	return !date.IsZero() && sub.CurrentBillingPeriod != nil && parsePaddleTime(sub.CurrentBillingPeriod.EndsAt).Equal(date)
}

func ownerActionApplied(action string, sub *paddle.Subscription, date time.Time) bool {
	switch action {
	case "extend_trial":
		return trialEndsAt(sub, date)
	case "cancel":
		return sub.Status == paddle.SubscriptionStatusActive && sub.ScheduledChange != nil && sub.ScheduledChange.Action == "cancel" && parsePaddleTime(sub.ScheduledChange.EffectiveAt).Equal(date)
	case "undo_cancel":
		return sub.Status == paddle.SubscriptionStatusActive && sub.ScheduledChange == nil && parsePaddleTime(pointerString(sub.NextBilledAt)).Equal(date)
	default:
		return false
	}
}

func (s *Service) reconcileOwnerEffect(ctx context.Context, sub *paddle.Subscription, before OwnerSubscription, effect ownerEffect) bool {
	date := parsePaddleTime(effect.EffectiveAt)
	if !effect.matchesSubscription(sub, before, date) || !ownerActionApplied(before.Action, sub, date) {
		return false
	}
	// A provider response must still belong to the same stored organization
	// and customer before it can enter the normal reconciliation path.
	matched, err := s.ownerStoredSubscription(before.OrganizationID, sub).Exists(ctx)
	if err != nil || !matched {
		return false
	}
	resolved, err := s.resolvePaddleSubscription(ctx, sub, nil)
	if err != nil || !resolved.matchesOwnerCheckout(before.OrganizationID, sub.ID) {
		return false
	}
	copySub := *sub
	copySub.ManagementURLs = paddle.SubscriptionManagementURLs{}
	copySub.NextTransaction = nil
	copySub.RecurringTransactionDetails = paddle.TransactionDetailsPreview{}
	reader := *s
	reader.api = ownerReconciliationAPI{s.api}
	if reader.reconcileSubscription(ctx, &copySub, nil) != nil {
		return false
	}
	// Reconciliation deliberately ignores superseded snapshots. Check the
	// stored effect before releasing the pending operation.
	applied, err := s.ownerStoredSubscription(before.OrganizationID, sub).
		Where("status = ? AND current_period_end = ? AND cancel_at_period_end = ?", sub.Status, date, before.Action == "cancel").
		Where("provider_updated_at = ?", parsePaddleTime(sub.UpdatedAt)).Exists(ctx)
	return err == nil && applied
}

func (input OwnerSubscriptionChange) prepareUpdate() (ownerEffect, *paddle.UpdateSubscriptionRequest, error) {
	current := input.Subscription
	effect := ownerEffect{EffectiveAt: current.PeriodEnd, PriceID: current.PriceID}
	update := &paddle.UpdateSubscriptionRequest{SubscriptionID: current.ID}
	switch input.Action {
	case "extend_trial":
		if input.Days != 3 && input.Days != 7 && input.Days != 14 {
			return ownerEffect{}, nil, ErrOwnerInput
		}
		effect.EffectiveAt = parsePaddleTime(current.NextBilledAt).AddDate(0, 0, input.Days).Format(time.RFC3339Nano)
		update.NextBilledAt = paddle.NewPatchField(effect.EffectiveAt)
		update.ProrationBillingMode = paddle.NewPatchField(paddle.ProrationBillingModeDoNotBill)
	case "undo_cancel", "cancel":
		if input.Days != 0 {
			return ownerEffect{}, nil, ErrOwnerInput
		}
		update.ScheduledChange = paddle.NewNullPatchField[*paddle.SubscriptionScheduledChange]()
	default:
		return ownerEffect{}, nil, ErrOwnerInput
	}
	return effect, update, nil
}

func (s *Service) ChangeOwnerSubscription(ctx context.Context, actor, session, org string, input OwnerSubscriptionChange) error {
	confirm := input.Confirmation
	if err := s.authorizeOwnerWrite(ctx, actor, session, confirm); err != nil {
		return err
	}
	unlock, err := s.lockPlanChange(ctx, org)
	if err != nil {
		return ErrOwnerStale
	}
	defer unlock()
	current, err := s.OwnerSubscription(ctx, org)
	if err != nil {
		return err
	}
	if current != input.Subscription || current.Action == "" || current.Action != input.Action {
		return ErrOwnerStale
	}
	effect, update, err := input.prepareUpdate()
	if err != nil {
		return err
	}
	if err := s.beginOwnerWrite(ctx, actor, session, org, input.Action, current.ID, current.ID, confirm, current, effect); err != nil {
		return err
	}
	var sub *paddle.Subscription
	if input.Action == "cancel" {
		sub, err = s.api.CancelSubscription(ctx, &paddle.CancelSubscriptionRequest{SubscriptionID: current.ID, EffectiveFrom: paddle.PtrTo(paddle.EffectiveFromNextBillingPeriod)})
	} else {
		sub, err = s.api.UpdateSubscription(ctx, update)
	}
	confirmed := err == nil && s.reconcileOwnerEffect(ctx, sub, current, effect)
	return s.finishOwnerWrite(ctx, confirm.ID, current.ID, confirmed, err)
}
