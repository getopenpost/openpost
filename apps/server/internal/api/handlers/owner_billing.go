package handlers

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/services/billing"
)

type ownerCouponOutput struct{ Body billing.OwnerCouponList }
type ownerCouponInput struct{ Body billing.OwnerCouponChange }
type ownerSubscriptionInput struct {
	OrganizationID string `path:"organization_id"`
}
type ownerSubscriptionOutput struct{ Body billing.OwnerSubscription }
type ownerSubscriptionChangeInput struct {
	OrganizationID string `path:"organization_id"`
	Body           billing.OwnerSubscriptionChange
}
type ownerBillingResult struct {
	Body struct {
		Status string `json:"status"`
	}
}

func (h *OwnerHandler) registerBilling(api huma.API) {
	const subPath = "/organizations/{organization_id}/subscription"
	huma.Register(api, h.operation(api, "owner-coupons", http.MethodGet, "/coupons", "List Paddle checkout coupons and prices"), h.ownerCoupons)
	huma.Register(api, h.operation(api, "owner-change-coupon", http.MethodPost, "/coupons", "Create or archive a Paddle checkout coupon"), h.changeOwnerCoupon)
	huma.Register(api, h.operation(api, "owner-subscription", http.MethodGet, subPath, "Review an organization’s Paddle subscription"), h.ownerSubscription)
	huma.Register(api, h.operation(api, "owner-change-subscription", http.MethodPost, subPath, "Extend a trial or change renewal at term end"), h.changeOwnerSubscription)
}

func ownerBillingError(err error) error {
	switch {
	case errors.Is(err, billing.ErrOwnerStale), errors.Is(err, billing.ErrOwnerConflict):
		return huma.Error409Conflict(err.Error())
	case errors.Is(err, billing.ErrOwnerInput):
		return huma.Error400BadRequest(err.Error())
	case errors.Is(err, billing.ErrOwnerSession):
		return huma.Error403Forbidden(err.Error())
	case errors.Is(err, billing.ErrOwnerRefused):
		return huma.Error422UnprocessableEntity(err.Error())
	default:
		return huma.Error503ServiceUnavailable(billing.ErrOwnerUnavailable.Error())
	}
}

func ownerWriteResult(err error) (*ownerBillingResult, error) {
	result := &ownerBillingResult{}
	if errors.Is(err, billing.ErrOwnerPending) {
		result.Body.Status = "pending"
		return result, nil
	}
	if err != nil {
		return nil, ownerBillingError(err)
	}
	result.Body.Status = "confirmed"
	return result, nil
}

func (h *OwnerHandler) ownerCoupons(ctx context.Context, _ *struct{}) (*ownerCouponOutput, error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	list, err := h.billing.OwnerCoupons(ctx)
	if err != nil {
		return nil, ownerBillingError(err)
	}
	return &ownerCouponOutput{Body: list}, nil
}

func (h *OwnerHandler) changeOwnerCoupon(ctx context.Context, in *ownerCouponInput) (*ownerBillingResult, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	return ownerWriteResult(h.billing.ChangeOwnerCoupon(ctx, middleware.GetUserID(ctx), middleware.GetSessionID(ctx), in.Body))
}

func (h *OwnerHandler) ownerSubscription(ctx context.Context, in *ownerSubscriptionInput) (*ownerSubscriptionOutput, error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	sub, err := h.billing.OwnerSubscription(ctx, in.OrganizationID)
	if err != nil {
		return nil, ownerBillingError(err)
	}
	return &ownerSubscriptionOutput{Body: sub}, nil
}

func (h *OwnerHandler) changeOwnerSubscription(ctx context.Context, in *ownerSubscriptionChangeInput) (*ownerBillingResult, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	return ownerWriteResult(h.billing.ChangeOwnerSubscription(ctx, middleware.GetUserID(ctx), middleware.GetSessionID(ctx), in.OrganizationID, in.Body))
}
