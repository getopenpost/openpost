package handlers

import (
	"context"
	"errors"
	"log"
	"net/http"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/services/billing"
)

func (h *BillingHandler) registerPlanChangeRoutes(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "preview-organization-plan-change",
		Method:      http.MethodPost,
		Path:        "/organizations/{id}/billing/plan/preview",
		Summary:     "Preview an organization plan change",
		Description: "Returns what Paddle would charge or credit for moving to another plan or billing period. Nothing changes.",
		Tags:        []string{"Billing"},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403, 409, 501, 502},
	}, h.previewPlanChange)

	huma.Register(api, huma.Operation{
		OperationID: "change-organization-plan",
		Method:      http.MethodPost,
		Path:        "/organizations/{id}/billing/plan",
		Summary:     "Change an organization plan",
		Description: "Moves the subscription to another plan or billing period and collects any payment due. Send the amount from the preview; the change is refused with `plan_change_amount_changed` when Paddle now asks for a different one.",
		Tags:        []string{"Billing"},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403, 409, 501, 502},
	}, h.changePlan)
}

type PlanChangeSelection struct {
	PlanID        string `json:"plan_id" enum:"founder,team,agency" doc:"Plan ID: founder (Solo), team, or agency"`
	BillingPeriod string `json:"billing_period" enum:"monthly,annual" doc:"Billing period"`
}

type PreviewPlanChangeInput struct {
	PathID string `path:"id" doc:"Organization ID"`
	Body   PlanChangeSelection
}

type ChangePlanInput struct {
	PathID string `path:"id" doc:"Organization ID"`
	Body   struct {
		PlanChangeSelection
		ExpectedDueNow   string `json:"expected_due_now" pattern:"^[0-9]{1,18}$" doc:"due_now from the preview the person confirmed"`
		ExpectedCurrency string `json:"expected_currency" minLength:"3" maxLength:"3" doc:"currency_code from the same preview"`
	}
}

type PlanChangeResponse struct {
	PlanID          string `json:"plan_id" enum:"founder,team,agency" doc:"Plan after the change"`
	BillingPeriod   string `json:"billing_period" enum:"monthly,annual" doc:"Billing period after the change"`
	CurrencyCode    string `json:"currency_code" doc:"ISO 4217 currency of every amount"`
	DueNow          string `json:"due_now" doc:"Charged when the change is made, in the currency's lowest unit. 0 when nothing is due"`
	UnusedCredit    string `json:"unused_credit" doc:"Value of the unused time on the current plan, already taken off due_now, in the lowest unit"`
	BalanceUsed     string `json:"balance_used" doc:"Credit the customer already had that is taken off due_now, in the lowest unit"`
	CreditToBalance string `json:"credit_to_balance" doc:"Credit kept for later payments, in the lowest unit"`
	NextTotal       string `json:"next_total" doc:"Charged on next_billed_at, in the lowest unit"`
	RecurringTotal  string `json:"recurring_total" doc:"Charged each billing period, in the lowest unit"`
	RecurringTax    string `json:"recurring_tax" doc:"Tax included in recurring_total, in the lowest unit"`
	NextBilledAt    string `json:"next_billed_at,omitempty" doc:"When the next payment is taken"`
	Trialing        bool   `json:"trialing" doc:"Whether the free trial continues"`
	Effective       string `json:"effective" enum:"now,after_trial" doc:"When the first payment for the new plan is taken"`
}

type PlanChangeOutput struct {
	Body PlanChangeResponse
}

func (h *BillingHandler) previewPlanChange(ctx context.Context, input *PreviewPlanChangeInput) (*PlanChangeOutput, error) {
	if err := h.authorizePlanChange(ctx, input.PathID); err != nil {
		return nil, err
	}
	change, err := h.billing.PreviewPlanChange(ctx, planChangeSelection(input.PathID, input.Body))
	if err != nil {
		return nil, planChangeAPIError(err)
	}
	return planChangeOutput(change), nil
}

func (h *BillingHandler) changePlan(ctx context.Context, input *ChangePlanInput) (*PlanChangeOutput, error) {
	if err := h.authorizePlanChange(ctx, input.PathID); err != nil {
		return nil, err
	}
	change, err := h.billing.ChangePlan(ctx, billing.ConfirmPlanChangeInput{
		PlanChangeInput:  planChangeSelection(input.PathID, input.Body.PlanChangeSelection),
		ExpectedDueNow:   input.Body.ExpectedDueNow,
		ExpectedCurrency: input.Body.ExpectedCurrency,
	})
	if err != nil {
		return nil, planChangeAPIError(err)
	}
	return planChangeOutput(change), nil
}

func (h *BillingHandler) authorizePlanChange(ctx context.Context, organizationID string) error {
	if err := h.ensureReady(); err != nil {
		return err
	}
	return h.checkOrganizationAccess(ctx, organizationID, middleware.GetUserID(ctx), true)
}

func planChangeSelection(organizationID string, selection PlanChangeSelection) billing.PlanChangeInput {
	return billing.PlanChangeInput{
		OrganizationID: organizationID, PlanID: selection.PlanID, BillingPeriod: selection.BillingPeriod,
	}
}

func planChangeOutput(change billing.PlanChange) *PlanChangeOutput {
	effective := "now"
	if change.Trialing {
		effective = "after_trial"
	}
	return &PlanChangeOutput{Body: PlanChangeResponse{
		PlanID: change.PlanID, BillingPeriod: change.BillingPeriod, CurrencyCode: change.CurrencyCode,
		DueNow: change.DueNow, UnusedCredit: change.UnusedCredit, BalanceUsed: change.BalanceUsed, CreditToBalance: change.CreditToBalance,
		NextTotal: change.NextTotal, RecurringTotal: change.RecurringTotal, RecurringTax: change.RecurringTax,
		NextBilledAt: change.NextBilledAt, Trialing: change.Trialing, Effective: effective,
	}}
}

// planChangeAPIError keeps refusals readable. Anything else is a provider or
// database failure whose text stays in the log.
func planChangeAPIError(err error) error {
	var refused *billing.PlanChangeError
	if errors.As(err, &refused) {
		return newProblem(http.StatusConflict, string(refused.Problem), refused.Message)
	}
	if billing.IsConfigurationError(err) {
		return billingAPIError(err)
	}
	log.Printf("billing: plan change: %v", err)
	return huma.NewError(http.StatusBadGateway, "We couldn't finish this with Paddle. Check your plan before you try again.")
}
