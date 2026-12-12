package api

import (
	"context"
	"net/http"
	"net/url"
)

type BillingStatus struct {
	WorkspaceID       string           `json:"workspace_id"`
	Provider          string           `json:"provider,omitempty"`
	Status            string           `json:"status"`
	PlanID            string           `json:"plan_id,omitempty"`
	CurrentPeriodEnd  string           `json:"current_period_end,omitempty"`
	CancelAtPeriodEnd bool             `json:"cancel_at_period_end"`
	Limits            map[string]int64 `json:"limits"`
	Usage             map[string]int64 `json:"usage"`
	PeriodStart       string           `json:"period_start"`
}

type BillingURL struct {
	URL             string `json:"url"`
	ID              string `json:"id,omitempty"`
	PlanID          string `json:"plan_id,omitempty"`
	BillingPeriod   string `json:"billing_period,omitempty"`
	ProviderPriceID string `json:"provider_price_id,omitempty"`
	TrialEndsAt     string `json:"trial_ends_at,omitempty"`
	ReturnURL       string `json:"return_url,omitempty"`
}

func (c *Client) BillingStatus(ctx context.Context, workspaceID string) (*BillingStatus, error) {
	return doJSON[BillingStatus](ctx, c, http.MethodGet, "/api/v1/billing/status?workspace_id="+url.QueryEscape(workspaceID), nil)
}

func (c *Client) CreateBillingCheckout(ctx context.Context, workspaceID, planID, billingPeriod string) (*BillingURL, error) {
	return doJSON[BillingURL](ctx, c, http.MethodPost, "/api/v1/billing/checkout", map[string]string{
		"workspace_id":   workspaceID,
		"plan_id":        planID,
		"billing_period": billingPeriod,
	})
}

func (c *Client) CreateBillingPortal(ctx context.Context, workspaceID string) (*BillingURL, error) {
	return doJSON[BillingURL](ctx, c, http.MethodPost, "/api/v1/billing/portal", map[string]string{
		"workspace_id": workspaceID,
	})
}
