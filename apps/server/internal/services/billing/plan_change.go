package billing

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log"
	"math/big"
	"strings"
	"time"

	"github.com/PaddleHQ/paddle-go-sdk/v5"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/textutil"
)

// planChangeTimeout bounds one plan change. Paddle collects the payment inside
// the request, so it can take far longer than a normal API call.
const planChangeTimeout = 90 * time.Second

// PlanChangeProblem says why a plan change was refused. Clients branch on it.
type PlanChangeProblem string

const (
	PlanChangeUnavailable     PlanChangeProblem = "plan_change_unavailable"
	PlanChangeSamePlan        PlanChangeProblem = "plan_change_same_plan"
	PlanChangePaymentDue      PlanChangeProblem = "plan_change_payment_due"
	PlanChangeCanceling       PlanChangeProblem = "plan_change_canceling"
	PlanChangeDoesNotFit      PlanChangeProblem = "plan_change_does_not_fit"
	PlanChangeAmountChanged   PlanChangeProblem = "plan_change_amount_changed"
	PlanChangeInProgress      PlanChangeProblem = "plan_change_in_progress"
	PlanChangeRenewing        PlanChangeProblem = "plan_change_renewing"
	PlanChangePaymentDeclined PlanChangeProblem = "plan_change_payment_declined"
)

// PlanChangeError is a refusal the person can act on. Message is shown as is.
type PlanChangeError struct {
	Problem PlanChangeProblem
	Message string
}

func (e *PlanChangeError) Error() string { return e.Message }

func planChangeRefused(problem PlanChangeProblem, format string, args ...any) error {
	return &PlanChangeError{Problem: problem, Message: fmt.Sprintf(format, args...)}
}

type PlanChangeInput struct {
	OrganizationID string
	PlanID         string
	BillingPeriod  string
}

type ConfirmPlanChangeInput struct {
	PlanChangeInput
	// ExpectedDueNow and ExpectedCurrency are the amount the person agreed to.
	ExpectedDueNow   string
	ExpectedCurrency string
}

// PlanChange holds Paddle's own figures, in the currency's lowest unit.
type PlanChange struct {
	PlanID          string
	BillingPeriod   string
	CurrencyCode    string
	DueNow          string
	UnusedCredit    string
	BalanceUsed     string
	CreditToBalance string
	NextTotal       string
	RecurringTotal  string
	RecurringTax    string
	NextBilledAt    string
	Trialing        bool
}

// BillingPeriodForPrice names the period a configured Paddle price bills for,
// or "" for a price that is no longer in the catalogue.
func (s *Service) BillingPeriodForPrice(priceID string) string {
	_, period := s.catalogPlanForPrice(priceID)
	return period
}

func (s *Service) catalogPlanForPrice(priceID string) (planID, period string) {
	if strings.TrimSpace(priceID) == "" {
		return "", ""
	}
	for id, plan := range s.paddle.Plans {
		switch priceID {
		case plan.PaddlePriceIDs.Monthly:
			return id, "monthly"
		case plan.PaddlePriceIDs.Annual:
			return id, "annual"
		}
	}
	return "", ""
}

func (s *Service) PreviewPlanChange(ctx context.Context, input PlanChangeInput) (PlanChange, error) {
	target, err := s.preparePlanChange(ctx, input)
	if err != nil {
		return PlanChange{}, err
	}
	return s.previewPlanChange(ctx, target)
}

// ChangePlan applies the plan the person confirmed. It asks Paddle for the
// amount again first, so nobody pays something other than what they saw.
func (s *Service) ChangePlan(ctx context.Context, input ConfirmPlanChangeInput) (PlanChange, error) {
	// A closed tab must not leave a paid change unrecorded.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), planChangeTimeout)
	defer cancel()
	if s.db == nil {
		return PlanChange{}, fmt.Errorf("billing database is not configured")
	}
	release, err := s.lockPlanChange(ctx, input.OrganizationID)
	if err != nil {
		return PlanChange{}, err
	}
	defer release()

	target, err := s.preparePlanChange(ctx, input.PlanChangeInput)
	if err != nil {
		return PlanChange{}, err
	}
	change, err := s.previewPlanChange(ctx, target)
	if err != nil {
		return PlanChange{}, err
	}
	if !samePlanChangeAmount(change, input.ExpectedDueNow, input.ExpectedCurrency) {
		return PlanChange{}, planChangeRefused(PlanChangeAmountChanged, "The amount changed since you opened this. Check it again.")
	}
	request := &paddle.UpdateSubscriptionRequest{
		SubscriptionID: target.subscription.ID,
		Items: paddle.NewPatchField([]paddle.UpdateSubscriptionItems{
			*paddle.NewUpdateSubscriptionItemsSubscriptionUpdateItemFromCatalog(target.item()),
		}),
		ProrationBillingMode: paddle.NewPatchField(target.prorationMode()),
	}
	if !target.trialing() {
		request.OnPaymentFailure = paddle.NewPatchField(paddle.SubscriptionOnPaymentFailurePreventChange)
	}
	updated, err := s.api.UpdateSubscription(ctx, request)
	if err != nil {
		return PlanChange{}, planChangeProviderError("changing Paddle subscription", err)
	}
	if err := s.reconcileSubscription(ctx, updated, nil); err != nil {
		// Paddle has already made the change. Its webhook repeats this write.
		log.Printf("billing: recording plan change for organization %s: %v", input.OrganizationID, err)
	}
	if updated != nil && updated.NextBilledAt != nil {
		change.NextBilledAt = *updated.NextBilledAt
	}
	return change, nil
}

type planChangeTarget struct {
	subscription *paddle.Subscription
	planID       string
	period       string
	priceID      string
}

func (t planChangeTarget) trialing() bool {
	return t.subscription.Status == paddle.SubscriptionStatusTrialing
}

// prorationMode is the only mode Paddle accepts while trialing, and otherwise
// one that also works when the billing period changes.
func (t planChangeTarget) prorationMode() paddle.ProrationBillingMode {
	if t.trialing() {
		return paddle.ProrationBillingModeDoNotBill
	}
	return paddle.ProrationBillingModeProratedImmediately
}

func (t planChangeTarget) item() *paddle.SubscriptionUpdateItemFromCatalog {
	return &paddle.SubscriptionUpdateItemFromCatalog{PriceID: t.priceID, Quantity: 1}
}

// preparePlanChange decides from Paddle's current subscription, not from the
// local copy, which a late webhook can leave behind.
func (s *Service) preparePlanChange(ctx context.Context, input PlanChangeInput) (planChangeTarget, error) {
	planID := strings.ToLower(strings.TrimSpace(input.PlanID))
	period := normalizeBillingPeriod(input.BillingPeriod)
	priceID, err := s.planFor(planID, period)
	if err != nil {
		return planChangeTarget{}, err
	}
	current, subscription, err := s.changeablePlan(ctx, input.OrganizationID)
	if err != nil {
		return planChangeTarget{}, err
	}
	if livePriceID, _ := subscriptionCatalogIDs(subscription); livePriceID == priceID {
		if livePriceID != current.ProviderPriceID {
			// An earlier change reached Paddle but not this database.
			if err := s.reconcileSubscription(ctx, subscription, nil); err != nil {
				return planChangeTarget{}, err
			}
		}
		return planChangeTarget{}, planChangeRefused(PlanChangeSamePlan, "You're already on this plan.")
	}
	if err := s.checkPlanFits(ctx, input.OrganizationID, current.PlanID, planID); err != nil {
		return planChangeTarget{}, err
	}
	return planChangeTarget{subscription: subscription, planID: planID, period: period, priceID: priceID}, nil
}

// changeablePlan loads the local subscription and Paddle's current version of
// it, and refuses the ones Paddle cannot change.
func (s *Service) changeablePlan(ctx context.Context, organizationID string) (models.BillingSubscription, *paddle.Subscription, error) {
	var current models.BillingSubscription
	if s.db == nil {
		return current, nil, fmt.Errorf("billing database is not configured")
	}
	err := s.db.NewSelect().Model(&current).Where("organization_id = ?", organizationID).Scan(ctx)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return current, nil, fmt.Errorf("loading billing subscription: %w", err)
	}
	if err != nil || current.Provider != ProviderPaddle || strings.TrimSpace(current.ProviderSubscriptionID) == "" {
		return current, nil, planChangeRefused(PlanChangeUnavailable, "This organization has no paid plan to change.")
	}
	if err := s.ensureAPI(); err != nil {
		return current, nil, err
	}
	subscription, err := s.api.GetSubscription(ctx, &paddle.GetSubscriptionRequest{SubscriptionID: current.ProviderSubscriptionID})
	if err != nil {
		return current, nil, planChangeProviderError("fetching current Paddle subscription", err)
	}
	if subscription == nil || subscription.ID != current.ProviderSubscriptionID {
		return current, nil, fmt.Errorf("paddle returned another subscription")
	}
	return current, subscription, changeableSubscription(subscription)
}

func changeableSubscription(subscription *paddle.Subscription) error {
	switch subscription.Status {
	case paddle.SubscriptionStatusActive, paddle.SubscriptionStatusTrialing:
	case paddle.SubscriptionStatusPastDue:
		return planChangeRefused(PlanChangePaymentDue, "Your last payment failed. Update your payment method, then change your plan.")
	default:
		return planChangeRefused(PlanChangeUnavailable, "This organization has no paid plan to change.")
	}
	// Paddle would keep the cancellation, so the person would pay for a plan
	// that still ends.
	if subscription.ScheduledChange != nil {
		return planChangeRefused(PlanChangeCanceling, "Your plan is set to end. Choose “Don’t cancel” in the customer portal first.")
	}
	return nil
}

func (s *Service) previewPlanChange(ctx context.Context, target planChangeTarget) (PlanChange, error) {
	request := &paddle.PreviewSubscriptionUpdateRequest{
		SubscriptionID: target.subscription.ID,
		Items: paddle.NewPatchField([]paddle.PreviewSubscriptionUpdateItems{
			*paddle.NewPreviewSubscriptionUpdateItemsSubscriptionUpdateItemFromCatalog(target.item()),
		}),
		ProrationBillingMode: paddle.NewPatchField(target.prorationMode()),
	}
	if !target.trialing() {
		request.OnPaymentFailure = paddle.NewPatchField(paddle.SubscriptionOnPaymentFailurePreventChange)
	}
	preview, err := s.api.PreviewSubscriptionUpdate(ctx, request)
	if err != nil {
		return PlanChange{}, planChangeProviderError("previewing Paddle subscription change", err)
	}
	if preview == nil {
		return PlanChange{}, fmt.Errorf("paddle returned no plan change preview")
	}
	change := PlanChange{
		PlanID: target.planID, BillingPeriod: target.period, Trialing: target.trialing(),
		CurrencyCode: string(preview.CurrencyCode),
		DueNow:       "0", UnusedCredit: "0", BalanceUsed: "0", CreditToBalance: "0",
		RecurringTotal: preview.RecurringTransactionDetails.Totals.Total,
		RecurringTax:   textutil.FirstNonEmpty(preview.RecurringTransactionDetails.Totals.Tax, "0"),
		NextBilledAt:   pointerString(preview.NextBilledAt),
	}
	change.NextTotal = change.RecurringTotal
	if preview.NextTransaction != nil {
		change.NextTotal = preview.NextTransaction.Details.Totals.GrandTotal
	}
	if preview.ImmediateTransaction != nil {
		totals := preview.ImmediateTransaction.Details.Totals
		change.DueNow = totals.GrandTotal
		change.BalanceUsed = textutil.FirstNonEmpty(totals.Credit, "0")
		change.CreditToBalance = textutil.FirstNonEmpty(totals.CreditToBalance, "0")
	}
	if preview.UpdateSummary != nil {
		change.UnusedCredit = strings.TrimPrefix(textutil.FirstNonEmpty(preview.UpdateSummary.Credit.Amount, "0"), "-")
	}
	for _, amount := range []string{change.DueNow, change.UnusedCredit, change.BalanceUsed, change.CreditToBalance, change.NextTotal, change.RecurringTotal, change.RecurringTax} {
		if value, ok := new(big.Int).SetString(amount, 10); !ok || value.Sign() < 0 {
			return PlanChange{}, fmt.Errorf("paddle returned an unreadable plan change amount %q", amount)
		}
	}
	return change, nil
}

// samePlanChangeAmount allows the cents that unused time loses while someone
// reads the confirmation: a thousandth of the new recurring price, and at least
// two of the currency's lowest unit. Everything else asks for a new preview.
func samePlanChangeAmount(change PlanChange, expectedDueNow, expectedCurrency string) bool {
	if !strings.EqualFold(change.CurrencyCode, strings.TrimSpace(expectedCurrency)) {
		return false
	}
	due, dueOK := new(big.Int).SetString(change.DueNow, 10)
	expected, expectedOK := new(big.Int).SetString(strings.TrimSpace(expectedDueNow), 10)
	recurring, recurringOK := new(big.Int).SetString(change.RecurringTotal, 10)
	if !dueOK || !expectedOK || !recurringOK {
		return false
	}
	tolerance := new(big.Int).Div(recurring, big.NewInt(1000))
	if minimum := big.NewInt(2); tolerance.Cmp(minimum) < 0 {
		tolerance = minimum
	}
	return new(big.Int).Abs(due.Sub(due, expected)).Cmp(tolerance) <= 0
}

// checkPlanFits looks only at the limits that shrink, so an organization that
// is already over a limit can still change its billing period.
func (s *Service) checkPlanFits(ctx context.Context, organizationID, currentPlanID, targetPlanID string) error {
	target := s.paddle.Plans[targetPlanID]
	current := s.paddle.Plans[currentPlanID]
	shrinks := func(key entitlements.LimitKey) (int64, bool) { return shrinkingLimit(current, target, key) }
	var workspaces []models.Workspace
	if err := s.db.NewSelect().Model(&workspaces).Column("id", "name").
		Where("organization_id = ?", organizationID).OrderExpr("created_at, id").Scan(ctx); err != nil {
		return fmt.Errorf("counting workspaces for plan change: %w", err)
	}
	if limit, ok := shrinks(entitlements.LimitWorkspaces); ok && int64(len(workspaces)) > limit {
		return planChangeRefused(PlanChangeDoesNotFit, "%s includes %s. You have %d.", target.Name, counted(limit, "workspace", "workspaces"), len(workspaces))
	}
	peopleLimit, peopleShrink := shrinks(entitlements.LimitTeamMembers)
	accountLimit, accountsShrink := shrinks(entitlements.LimitSocialAccounts)
	for _, workspace := range workspaces {
		if peopleShrink {
			people, err := s.workspacePeople(ctx, workspace.ID)
			if err != nil {
				return err
			}
			if people > peopleLimit {
				return planChangeRefused(PlanChangeDoesNotFit, "%s includes %s in each workspace. %s has %d, counting open invitations.", target.Name, counted(peopleLimit, "person", "people"), workspace.Name, people)
			}
		}
		if accountsShrink {
			if err := s.checkAccountsFit(ctx, workspace, target.Name, accountLimit); err != nil {
				return err
			}
		}
	}
	return nil
}

// shrinkingLimit returns the target's limit when it is below the current one. A
// plan that left the catalogue has no known limits, so every limit counts.
func shrinkingLimit(current, target PlanConfig, key entitlements.LimitKey) (int64, bool) {
	limit, limited := target.Limits[key]
	if !limited || limit < 0 {
		return 0, false
	}
	currentLimit, currentLimited := current.Limits[key]
	return limit, !currentLimited || currentLimit < 0 || limit < currentLimit
}

func (s *Service) checkAccountsFit(ctx context.Context, workspace models.Workspace, planName string, limit int64) error {
	accounts, err := s.db.NewSelect().Model((*models.SocialAccount)(nil)).
		Where("workspace_id = ? AND is_active = ?", workspace.ID, true).Count(ctx)
	if err != nil {
		return fmt.Errorf("counting social accounts for plan change: %w", err)
	}
	if accounts > limit {
		return planChangeRefused(PlanChangeDoesNotFit, "%s includes %s in each workspace. %s has %d.", planName, counted(limit, "social account", "social accounts"), workspace.Name, accounts)
	}
	return nil
}

// workspacePeople counts places the way invitations do: active members plus
// invitations that can still be accepted.
func (s *Service) workspacePeople(ctx context.Context, workspaceID string) (int64, error) {
	members, err := s.db.NewSelect().Model((*models.WorkspaceMember)(nil)).
		Where("workspace_id = ? AND status = ?", workspaceID, models.WorkspaceMemberStatusActive).Count(ctx)
	if err != nil {
		return 0, fmt.Errorf("counting members for plan change: %w", err)
	}
	invitations, err := s.db.NewSelect().Model((*models.WorkspaceInvitation)(nil)).
		Where("workspace_id = ? AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?", workspaceID, s.now().UTC()).Count(ctx)
	if err != nil {
		return 0, fmt.Errorf("counting invitations for plan change: %w", err)
	}
	return members + invitations, nil
}

func counted(count int64, one, many string) string {
	if count == 1 {
		return "1 " + one
	}
	return fmt.Sprintf("%d %s", count, many)
}

// lockPlanChange lets one plan change run per organization across processes.
// It is a session lock on its own connection, so no transaction stays open
// while Paddle collects the payment.
func (s *Service) lockPlanChange(ctx context.Context, organizationID string) (func(), error) {
	const key = "hashtextextended('openpost:billing-plan-change:' || $1::text, 0)"
	conn, err := s.db.DB.Conn(ctx)
	if err != nil {
		return nil, fmt.Errorf("locking plan change: %w", err)
	}
	var locked bool
	if err := conn.QueryRowContext(ctx, "SELECT pg_try_advisory_lock("+key+")", organizationID).Scan(&locked); err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("locking plan change: %w", err)
	}
	if !locked {
		_ = conn.Close()
		return nil, planChangeRefused(PlanChangeInProgress, "Your plan is already being changed. Wait a moment, then check it here.")
	}
	return func() {
		unlockCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		_, _ = conn.ExecContext(unlockCtx, "SELECT pg_advisory_unlock("+key+")", organizationID)
		_ = conn.Close()
	}, nil
}

func planChangeProviderError(action string, err error) error {
	matches := func(targets ...error) bool {
		for _, target := range targets {
			if errors.Is(err, target) {
				return true
			}
		}
		return false
	}
	switch {
	case matches(paddle.ErrSubscriptionLockedRenewal):
		return planChangeRefused(PlanChangeRenewing, "Your plan is about to renew. Try again in an hour.")
	case matches(paddle.ErrSubscriptionLockedProcessing, paddle.ErrSubscriptionLockedPendingChanges,
		paddle.ErrSubscriptionOutstandingTransaction, paddle.ErrSubscriptionCreditCreationAgainstProcessingTransaction,
		paddle.ErrSubscriptionCreditCreationAgainstUncompletedTransactionNotAllowed):
		return planChangeRefused(PlanChangeInProgress, "Paddle is still working on your last payment. Try again in a few minutes.")
	case matches(paddle.ErrSubscriptionPaymentDeclined):
		return planChangeRefused(PlanChangePaymentDeclined, "Your payment didn't go through, so your plan stays the same. Update your payment method and try again.")
	case matches(paddle.ErrSubscriptionMissingPaymentMethodCannotUpdate):
		return planChangeRefused(PlanChangePaymentDeclined, "Add a payment method first, then change your plan.")
	case matches(paddle.ErrSubscriptionUpdateWhenPastDue):
		return planChangeRefused(PlanChangePaymentDue, "Your last payment failed. Update your payment method, then change your plan.")
	case matches(paddle.ErrSubscriptionImmediateChargeHourLimitExceeded, paddle.ErrSubscriptionImmediateCharge24HourLimitExceeded):
		return planChangeRefused(PlanChangeInProgress, "You changed your plan too many times today. Try again tomorrow.")
	}
	return fmt.Errorf("%s: %w", action, err)
}
