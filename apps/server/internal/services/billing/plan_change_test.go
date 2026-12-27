package billing

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/PaddleHQ/paddle-go-sdk/v5"
	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

var planChangeNow = time.Date(2026, 12, 23, 12, 0, 0, 0, time.UTC)

type planChangeFixture struct {
	db      *bun.DB
	api     *fakePaddleAPI
	service *Service
}

// newPlanChangeFixture stores the subscription through reconciliation, the way
// a real checkout does, so later changes start from production-shaped rows.
func newPlanChangeFixture(t *testing.T, planID, period string, status paddle.SubscriptionStatus) *planChangeFixture {
	t.Helper()
	db := newBillingTestDB(t)
	_, err := db.NewUpdate().Model((*models.Workspace)(nil)).Set("organization_id = ?", "org-1").Where("id = ?", "ws-1").Exec(t.Context())
	require.NoError(t, err)
	service := NewService(db, "", PaddleConfig{Plans: testCatalog()})
	service.SetNowForTest(func() time.Time { return planChangeNow })
	api := &fakePaddleAPI{customer: &paddle.Customer{ID: "ctm_1", Email: "owner@example.com"}}
	service.api = api
	priceID, err := service.planFor(planID, period)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.BillingCheckoutAttempt{
		CheckoutAttemptID: "chkat_recovery", OrganizationID: "org-1", WorkspaceID: "ws-1", UserID: "user-1",
		Provider: ProviderPaddle, ProviderPriceID: priceID, PlanID: planID, BillingPeriod: period,
		Status: "created", CreatedAt: planChangeNow.Add(-time.Hour), UpdatedAt: planChangeNow,
	}).Exec(t.Context())
	require.NoError(t, err)
	api.subscription = planChangeSubscription(priceID, status, planChangeNow)
	require.NoError(t, service.reconcileSubscription(t.Context(), api.subscription, nil))
	return &planChangeFixture{db: db, api: api, service: service}
}

func planChangeSubscription(priceID string, status paddle.SubscriptionStatus, updatedAt time.Time) *paddle.Subscription {
	subscription := recoverySubscription(updatedAt)
	subscription.Status = status
	subscription.Items[0].Price.ID = priceID
	subscription.NextBilledAt = paddle.PtrTo("2027-01-06T17:42:26.74Z")
	return subscription
}

func (f *planChangeFixture) stored(t *testing.T) models.BillingSubscription {
	t.Helper()
	var subscription models.BillingSubscription
	require.NoError(t, f.db.NewSelect().Model(&subscription).Where("organization_id = ?", "org-1").Scan(t.Context()))
	return subscription
}

// Trimmed from responses of Paddle's sandbox API.
const (
	trialToAnnualPreview = `{"status":"trialing","currency_code":"USD","next_billed_at":"2027-01-06T17:42:26.74Z",
		"immediate_transaction":null,"update_summary":null,
		"next_transaction":{"details":{"totals":{"tax":"5423","total":"29000","grand_total":"29000","credit_to_balance":"0"}}},
		"recurring_transaction_details":{"totals":{"tax":"5423","total":"29000","grand_total":"29000"}}}`
	monthlyToAnnualPreview = `{"status":"active","currency_code":"USD","next_billed_at":"2027-12-23T17:41:06.798Z",
		"immediate_transaction":{"details":{"totals":{"tax":"5019","total":"26840","grand_total":"26840","credit_to_balance":"0"}}},
		"next_transaction":{"details":{"totals":{"tax":"5423","total":"29000","grand_total":"29000","credit_to_balance":"0"}}},
		"recurring_transaction_details":{"totals":{"tax":"5423","total":"29000","grand_total":"29000"}},
		"update_summary":{"credit":{"amount":"-2160","currency_code":"USD"},"charge":{"amount":"29000","currency_code":"USD"},"result":{"action":"charge","amount":"26840","currency_code":"USD"}}}`
	annualToMonthlyPreview = `{"status":"active","currency_code":"USD","next_billed_at":"2027-01-23T17:45:50.481Z",
		"immediate_transaction":{"details":{"totals":{"tax":"-4881","total":"-26100","grand_total":"0","credit_to_balance":"26100"}}},
		"next_transaction":{"details":{"totals":{"tax":"542","total":"2900","grand_total":"2900","credit_to_balance":"0"}}},
		"recurring_transaction_details":{"totals":{"tax":"542","total":"2900","grand_total":"2900"}},
		"update_summary":{"credit":{"amount":"-29000","currency_code":"USD"},"charge":{"amount":"2900","currency_code":"USD"},"result":{"action":"credit","amount":"26100","currency_code":"USD"}}}`
)

func previewFixture(t *testing.T, raw string) *paddle.SubscriptionPreview {
	t.Helper()
	var preview paddle.SubscriptionPreview
	require.NoError(t, json.Unmarshal([]byte(raw), &preview))
	return &preview
}

func requestJSON(t *testing.T, request any) string {
	t.Helper()
	raw, err := json.Marshal(request)
	require.NoError(t, err)
	return string(raw)
}

func confirmed(planID, period, due string) ConfirmPlanChangeInput {
	return ConfirmPlanChangeInput{
		PlanChangeInput: PlanChangeInput{OrganizationID: "org-1", PlanID: planID, BillingPeriod: period},
		ExpectedDueNow:  due, ExpectedCurrency: "USD",
	}
}

func requireRefused(t *testing.T, err error, problem PlanChangeProblem, message string) {
	t.Helper()
	var refused *PlanChangeError
	require.ErrorAs(t, err, &refused)
	require.Equal(t, problem, refused.Problem)
	require.Contains(t, refused.Message, message)
}

func TestTrialPlanChangeBillsNothingUntilTheTrialEnds(t *testing.T) {
	t.Parallel()
	f := newPlanChangeFixture(t, "founder", "monthly", paddle.SubscriptionStatusTrialing)
	f.api.preview = previewFixture(t, trialToAnnualPreview)
	f.api.updated = planChangeSubscription("pri_founder_year", paddle.SubscriptionStatusTrialing, planChangeNow.Add(time.Minute))

	change, err := f.service.ChangePlan(t.Context(), confirmed("founder", "annual", "0"))
	require.NoError(t, err)
	require.Equal(t, PlanChange{
		PlanID: "founder", BillingPeriod: "annual", CurrencyCode: "USD", DueNow: "0", UnusedCredit: "0", BalanceUsed: "0", CreditToBalance: "0",
		NextTotal: "29000", RecurringTotal: "29000", RecurringTax: "5423", NextBilledAt: "2027-01-06T17:42:26.74Z", Trialing: true,
	}, change)
	require.Len(t, f.api.updateInputs, 1)
	require.JSONEq(t, `{"items":[{"price_id":"pri_founder_year","quantity":1}],"proration_billing_mode":"do_not_bill"}`, requestJSON(t, f.api.updateInputs[0]))
	require.Equal(t, "annual", f.service.BillingPeriodForPrice(f.stored(t).ProviderPriceID))
}

func TestActivePlanChangeAppliesLimitsAtOnceAndWebhookReplayIsANoOp(t *testing.T) {
	t.Parallel()
	f := newPlanChangeFixture(t, "founder", "monthly", paddle.SubscriptionStatusActive)
	f.api.preview = previewFixture(t, monthlyToAnnualPreview)
	f.api.updated = planChangeSubscription("pri_team_year", paddle.SubscriptionStatusActive, planChangeNow.Add(time.Minute))

	// The person saw 27 cents more a few minutes ago, which is ordinary drift.
	change, err := f.service.ChangePlan(t.Context(), confirmed("team", "annual", "26867"))
	require.NoError(t, err)
	require.Equal(t, "26840", change.DueNow)
	require.Equal(t, "2160", change.UnusedCredit)
	require.Equal(t, "0", change.CreditToBalance)
	require.Len(t, f.api.updateInputs, 1)
	require.JSONEq(t, `{"items":[{"price_id":"pri_team_year","quantity":1}],"proration_billing_mode":"prorated_immediately","on_payment_failure":"prevent_change"}`, requestJSON(t, f.api.updateInputs[0]))
	stored := f.stored(t)
	require.Equal(t, "team", stored.PlanID)
	require.Contains(t, stored.EntitlementSnapshot, `"workspaces":3`)

	require.NoError(t, f.service.reconcileSubscription(t.Context(), f.api.updated, nil))
	require.Equal(t, stored, f.stored(t))
	// A delayed snapshot from before the change cannot take it back.
	require.NoError(t, f.service.reconcileSubscription(t.Context(), f.api.subscription, nil))
	require.Equal(t, "team", f.stored(t).PlanID)
}

func TestYearlyToMonthlyKeepsTheRestAsCredit(t *testing.T) {
	t.Parallel()
	f := newPlanChangeFixture(t, "founder", "annual", paddle.SubscriptionStatusActive)
	f.api.preview = previewFixture(t, annualToMonthlyPreview)

	change, err := f.service.PreviewPlanChange(t.Context(), PlanChangeInput{OrganizationID: "org-1", PlanID: "founder", BillingPeriod: "monthly"})
	require.NoError(t, err)
	require.Equal(t, "0", change.DueNow)
	require.Equal(t, "26100", change.CreditToBalance)
	require.Equal(t, "2900", change.RecurringTotal)
	require.Empty(t, f.api.updateInputs)
}

func TestPlanChangeUsesCreditTheCustomerAlreadyHas(t *testing.T) {
	t.Parallel()
	f := newPlanChangeFixture(t, "founder", "monthly", paddle.SubscriptionStatusActive)
	f.api.preview = previewFixture(t, monthlyToAnnualPreview)
	f.api.preview.ImmediateTransaction.Details.Totals = paddle.TransactionTotals{Total: "56100", Credit: "26100", GrandTotal: "30000"}

	change, err := f.service.PreviewPlanChange(t.Context(), PlanChangeInput{OrganizationID: "org-1", PlanID: "team", BillingPeriod: "annual"})
	require.NoError(t, err)
	require.Equal(t, "30000", change.DueNow)
	require.Equal(t, "26100", change.BalanceUsed)
}

func TestPlanChangeAsksAgainWhenTheAmountMoved(t *testing.T) {
	t.Parallel()
	f := newPlanChangeFixture(t, "founder", "monthly", paddle.SubscriptionStatusActive)
	f.api.preview = previewFixture(t, monthlyToAnnualPreview)
	for _, due := range []string{"26810", "26870", "0", "not-a-number"} {
		_, err := f.service.ChangePlan(t.Context(), confirmed("founder", "annual", due))
		requireRefused(t, err, PlanChangeAmountChanged, "amount changed")
	}
	otherCurrency := confirmed("founder", "annual", "26840")
	otherCurrency.ExpectedCurrency = "EUR"
	_, err := f.service.ChangePlan(t.Context(), otherCurrency)
	requireRefused(t, err, PlanChangeAmountChanged, "amount changed")
	require.Empty(t, f.api.updateInputs)
}

func TestPlanChangeRefusals(t *testing.T) {
	t.Parallel()
	for _, test := range []struct {
		name, planID, period, message string
		status                        paddle.SubscriptionStatus
		problem                       PlanChangeProblem
		arrange                       func(*testing.T, *planChangeFixture)
	}{
		{name: "same plan and period", planID: "team", period: "monthly", status: paddle.SubscriptionStatusActive, problem: PlanChangeSamePlan, message: "already on this plan"},
		{name: "failed payment", planID: "agency", period: "monthly", status: paddle.SubscriptionStatusPastDue, problem: PlanChangePaymentDue, message: "last payment failed"},
		{name: "paused", planID: "agency", period: "monthly", status: paddle.SubscriptionStatusPaused, problem: PlanChangeUnavailable, message: "no paid plan"},
		{
			name: "ending plan", planID: "agency", period: "monthly", status: paddle.SubscriptionStatusActive, problem: PlanChangeCanceling, message: "set to end",
			arrange: func(_ *testing.T, f *planChangeFixture) {
				f.api.subscription.ScheduledChange = &paddle.SubscriptionScheduledChange{Action: paddle.ScheduledChangeActionCancel}
			},
		},
		{
			name: "too many workspaces", planID: "founder", period: "monthly", status: paddle.SubscriptionStatusActive, problem: PlanChangeDoesNotFit, message: "Solo includes 1 workspace. You have 2.",
			arrange: func(t *testing.T, f *planChangeFixture) {
				_, err := f.db.NewInsert().Model(&models.Workspace{ID: "ws-2", OrganizationID: "org-1", Name: "Second"}).Exec(t.Context())
				require.NoError(t, err)
			},
		},
		{
			name: "too many people", planID: "founder", period: "annual", status: paddle.SubscriptionStatusActive, problem: PlanChangeDoesNotFit, message: "Solo includes 1 person in each workspace. Launch has 2",
			arrange: func(t *testing.T, f *planChangeFixture) {
				_, err := f.db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "ws-1", UserID: "owner", Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive}).Exec(t.Context())
				require.NoError(t, err)
				for id, expiresAt := range map[string]time.Time{"open": planChangeNow.Add(time.Hour), "expired": planChangeNow.Add(-time.Hour)} {
					_, err = f.db.NewInsert().Model(&models.WorkspaceInvitation{ID: id, WorkspaceID: "ws-1", Email: id + "@example.com", Role: models.WorkspaceRoleEditor, TokenHash: id, InvitedByUserID: "owner", ExpiresAt: expiresAt}).Exec(t.Context())
					require.NoError(t, err)
				}
			},
		},
		{
			name: "administrator plan", planID: "agency", period: "monthly", status: paddle.SubscriptionStatusActive, problem: PlanChangeUnavailable, message: "no paid plan",
			arrange: func(t *testing.T, f *planChangeFixture) {
				// An admin plan is only valid on an organization without a provider subscription.
				_, err := f.db.ExecContext(t.Context(), "DELETE FROM billing_subscriptions WHERE organization_id='org-1'")
				require.NoError(t, err)
				require.NoError(t, UpsertAdminSubscription(t.Context(), f.db, "org-1", "team", planChangeNow.Add(time.Minute)))
			},
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()
			f := newPlanChangeFixture(t, "team", "monthly", test.status)
			if test.arrange != nil {
				test.arrange(t, f)
			}
			_, err := f.service.ChangePlan(t.Context(), confirmed(test.planID, test.period, "0"))
			requireRefused(t, err, test.problem, test.message)
			require.Empty(t, f.api.updateInputs)
		})
	}
}

func TestPlanChangeKeepsThePlanWhenPaddleRefuses(t *testing.T) {
	t.Parallel()
	f := newPlanChangeFixture(t, "founder", "monthly", paddle.SubscriptionStatusActive)
	f.api.preview = previewFixture(t, monthlyToAnnualPreview)
	for _, test := range []struct {
		err     error
		problem PlanChangeProblem
		message string
	}{
		{paddle.ErrSubscriptionLockedRenewal, PlanChangeRenewing, "about to renew"},
		{paddle.ErrSubscriptionPaymentDeclined, PlanChangePaymentDeclined, "stays the same"},
	} {
		f.api.updateErr = test.err
		_, err := f.service.ChangePlan(t.Context(), confirmed("founder", "annual", "26840"))
		requireRefused(t, err, test.problem, test.message)
		require.Equal(t, "pri_founder_month", f.stored(t).ProviderPriceID)
	}
}

func TestOnlyOnePlanChangeRunsPerOrganization(t *testing.T) {
	t.Parallel()
	f := newPlanChangeFixture(t, "founder", "monthly", paddle.SubscriptionStatusActive)
	f.db.SetMaxOpenConns(4)
	f.api.preview = previewFixture(t, monthlyToAnnualPreview)
	f.api.updated = planChangeSubscription("pri_founder_year", paddle.SubscriptionStatusActive, planChangeNow.Add(time.Minute))
	release, err := f.service.lockPlanChange(t.Context(), "org-1")
	require.NoError(t, err)
	_, err = f.service.ChangePlan(t.Context(), confirmed("founder", "annual", "26840"))
	requireRefused(t, err, PlanChangeInProgress, "already being changed")
	require.Empty(t, f.api.updateInputs)
	release()
	_, err = f.service.ChangePlan(t.Context(), confirmed("founder", "annual", "26840"))
	require.NoError(t, err)
}
