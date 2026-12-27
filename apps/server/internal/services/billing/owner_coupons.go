package billing

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/PaddleHQ/paddle-go-sdk/v5"
)

type OwnerPrice struct {
	ID     string `json:"id"`
	Plan   string `json:"plan"`
	Period string `json:"period"`
	Cents  int    `json:"cents"`
}

// Amount is in basis points for percentages, USD cents for flat discounts.
// Zero periods means every period. Zero limit is read-only for legacy codes.
type OwnerOffer struct {
	Code      string     `json:"code"`
	Price     OwnerPrice `json:"price"`
	Kind      string     `json:"kind" enum:"percentage,flat"`
	Amount    int        `json:"amount"`
	Periods   int        `json:"periods"`
	Limit     int        `json:"limit"`
	ExpiresAt string     `json:"expires_at"`
}

type OwnerCoupon struct {
	ID        string     `json:"id"`
	Offer     OwnerOffer `json:"offer"`
	Used      int        `json:"used"`
	Status    string     `json:"status"`
	UpdatedAt string     `json:"updated_at"`
}

type OwnerCouponList struct {
	Environment string        `json:"environment"`
	Prices      []OwnerPrice  `json:"prices"`
	Coupons     []OwnerCoupon `json:"coupons"`
	Pending     []string      `json:"pending"`
}

type OwnerCouponChange struct {
	Confirmation OwnerConfirmation `json:"confirmation"`
	Action       string            `json:"action" enum:"create_coupon,archive_coupon"`
	Coupon       OwnerCoupon       `json:"coupon"`
}

var ownerCode = regexp.MustCompile("^[A-Za-z0-9]{1,32}$")

func (s *Service) ownerPrices(ctx context.Context, api *paddle.SDK) ([]OwnerPrice, error) {
	wanted := map[string]OwnerPrice{}
	var ids []string
	for _, planID := range canonicalPlanOrder {
		plan := s.paddle.Plans[planID]
		for _, period := range []string{"monthly", "annual"} {
			id, err := s.planFor(planID, period)
			if err != nil {
				continue
			}
			if _, exists := wanted[id]; exists {
				return nil, ErrOwnerUnavailable
			}
			ids = append(ids, id)
			wanted[id] = OwnerPrice{ID: id, Plan: plan.Name, Period: period}
		}
	}
	if len(ids) == 0 {
		return nil, ErrOwnerUnavailable
	}
	list, err := api.ListPrices(ctx, &paddle.ListPricesRequest{ID: ids})
	if err != nil || list == nil {
		return nil, ErrOwnerUnavailable
	}
	err = list.IterErr(ctx, func(p *paddle.Price) error {
		if p == nil {
			return ErrOwnerUnavailable
		}
		price, ok := wanted[p.ID]
		if !ok || p.Status != "active" || p.UnitPrice.CurrencyCode != "USD" || p.BillingCycle == nil || p.BillingCycle.Frequency != 1 {
			return nil
		}
		if (price.Period == "monthly" && p.BillingCycle.Interval != "month") || (price.Period == "annual" && p.BillingCycle.Interval != "year") {
			return nil
		}
		cents, err := strconv.Atoi(p.UnitPrice.Amount)
		if err == nil && cents > 0 {
			price.Cents = cents
			wanted[p.ID] = price
		}
		return nil
	})
	if err != nil {
		return nil, ErrOwnerUnavailable
	}
	var prices []OwnerPrice
	for _, id := range ids {
		if wanted[id].Cents > 0 {
			prices = append(prices, wanted[id])
		}
	}
	if len(prices) == 0 {
		return nil, ErrOwnerUnavailable
	}
	return prices, nil
}

func ownerCouponFromDiscount(d *paddle.Discount, prices []OwnerPrice, now time.Time) (OwnerCoupon, bool) {
	if d == nil || d.ID == "" || d.Code == nil || !ownerCode.MatchString(*d.Code) || !d.EnabledForCheckout || len(d.RestrictTo) != 1 {
		return OwnerCoupon{}, false
	}
	offer := OwnerOffer{Code: strings.ToUpper(*d.Code), Kind: string(d.Type)}
	for _, price := range prices {
		if price.ID == d.RestrictTo[0] {
			offer.Price = price
		}
	}
	if offer.Price.ID == "" {
		return OwnerCoupon{}, false
	}
	switch d.Type {
	case paddle.DiscountTypeFlat:
		if d.CurrencyCode == nil || *d.CurrencyCode != "USD" {
			return OwnerCoupon{}, false
		}
		offer.Amount, _ = strconv.Atoi(d.Amount)
	case paddle.DiscountTypePercentage:
		whole, part, _ := strings.Cut(d.Amount, ".")
		part = strings.TrimRight(part, "0")
		if len(part) > 2 {
			return OwnerCoupon{}, false
		}
		offer.Amount, _ = strconv.Atoi(whole + (part + "00")[:2])
	default:
		return OwnerCoupon{}, false
	}
	if offer.Amount <= 0 {
		return OwnerCoupon{}, false
	}
	if !d.Recur {
		offer.Periods = 1
	} else if d.MaximumRecurringIntervals != nil {
		offer.Periods = *d.MaximumRecurringIntervals
	}
	if d.UsageLimit != nil {
		offer.Limit = *d.UsageLimit
	}
	status := string(d.Status)
	if d.ExpiresAt != nil {
		end, err := time.Parse(time.RFC3339, *d.ExpiresAt)
		if err != nil {
			return OwnerCoupon{}, false
		}
		offer.ExpiresAt = end.UTC().Format(time.RFC3339)
		if status == "active" && !end.After(now) {
			status = "expired"
		}
	}
	if status == "active" && offer.Limit > 0 && d.TimesUsed >= offer.Limit {
		status = "exhausted"
	}
	return OwnerCoupon{ID: d.ID, Offer: offer, Used: d.TimesUsed, Status: status, UpdatedAt: d.UpdatedAt}, true
}

func (s *Service) OwnerCoupons(ctx context.Context) (OwnerCouponList, error) {
	return s.ownerCoupons(ctx, "")
}

func (s *Service) ownerCoupons(ctx context.Context, creatingCode string) (OwnerCouponList, error) {
	env, err := s.ownerEnvironment()
	out := OwnerCouponList{Environment: env, Coupons: []OwnerCoupon{}, Pending: []string{}}
	if err != nil {
		return out, err
	}
	api, ok := s.api.(*paddle.SDK)
	if !ok {
		return out, ErrOwnerUnavailable
	}
	out.Prices, err = s.ownerPrices(ctx, api)
	if err != nil {
		return out, err
	}
	pending, err := s.pendingOwnerWrites(ctx, env, "")
	if err != nil {
		return out, err
	}
	list, err := api.ListDiscounts(ctx, &paddle.ListDiscountsRequest{Status: []string{"active", "archived"}, PerPage: paddle.PtrTo(200), OrderBy: paddle.PtrTo("created_at[DESC]")})
	if err != nil || list == nil {
		return out, ErrOwnerUnavailable
	}
	seen := map[string]string{}
	codeTaken := false
	err = list.IterErr(ctx, func(d *paddle.Discount) error {
		// Codes are shared with discounts outside the owner's price scope.
		if creatingCode != "" && d != nil && d.Code != nil && strings.EqualFold(*d.Code, creatingCode) {
			codeTaken = true
		}
		coupon, ok := ownerCouponFromDiscount(d, out.Prices, s.now())
		if ok {
			out.Coupons = append(out.Coupons, coupon)
			seen[coupon.ID] = customDataString(d.CustomData, "openpost_operation_id")
		}
		return nil
	})
	if err != nil {
		return out, ErrOwnerUnavailable
	}
	for _, op := range pending {
		var offer OwnerOffer
		confirmed := false
		if json.Unmarshal(op.Effect, &offer) == nil {
			for _, coupon := range out.Coupons {
				// Only the price ID is written to a discount. Its catalogue
				// name and amount may have changed since confirmation.
				if coupon.Offer.Price.ID != offer.Price.ID {
					continue
				}
				offer.Price = coupon.Offer.Price
				if coupon.Offer != offer {
					continue
				}
				if (op.Action == "create_coupon" && seen[coupon.ID] == op.ID) || (op.Action == "archive_coupon" && coupon.ID == op.ProviderID && coupon.Status == "archived") {
					confirmed = s.finishOwnerWrite(ctx, op.ID, coupon.ID, true, nil) == nil
					break
				}
			}
		}
		if !confirmed {
			out.Pending = append(out.Pending, op.Target)
		}
	}
	if codeTaken {
		return out, ErrOwnerConflict
	}
	return out, nil
}

func validOwnerOffer(offer OwnerOffer, now time.Time) bool {
	expires, err := time.Parse(time.RFC3339, offer.ExpiresAt)
	if err != nil || !expires.After(now) || expires.UTC().Format(time.RFC3339) != offer.ExpiresAt || !ownerCode.MatchString(offer.Code) || offer.Limit < 1 || offer.Amount <= 0 {
		return false
	}
	if offer.Periods != 0 && offer.Periods != 1 && offer.Periods != 3 && offer.Periods != 6 {
		return false
	}
	return offer.Kind == "percentage" && offer.Amount <= 10000 || offer.Kind == "flat" && offer.Amount <= offer.Price.Cents
}

func (s *Service) ChangeOwnerCoupon(ctx context.Context, actor, session string, input OwnerCouponChange) error {
	confirm := input.Confirmation
	if err := s.authorizeOwnerWrite(ctx, actor, session, confirm); err != nil {
		return err
	}
	offer := input.Coupon.Offer
	if !ownerCode.MatchString(offer.Code) {
		return ErrOwnerInput
	}
	offer.Code = strings.ToUpper(offer.Code)
	creatingCode := ""
	if input.Action == "create_coupon" {
		creatingCode = offer.Code
	}
	current, err := s.ownerCoupons(ctx, creatingCode)
	if err != nil {
		return err
	}
	api, ok := s.api.(*paddle.SDK)
	if !ok {
		return ErrOwnerUnavailable
	}
	if input.Action == "archive_coupon" {
		for _, c := range current.Coupons {
			if c != input.Coupon || c.Status == "archived" {
				continue
			}
			if err := s.beginOwnerWrite(ctx, actor, session, "", input.Action, offer.Code, c.ID, confirm, c, offer); err != nil {
				return err
			}
			d, err := api.UpdateDiscount(ctx, &paddle.UpdateDiscountRequest{DiscountID: c.ID, Status: paddle.NewPatchField(paddle.DiscountStatusArchived)})
			archived, ok := ownerCouponFromDiscount(d, current.Prices, s.now())
			return s.finishOwnerWrite(ctx, confirm.ID, c.ID, err == nil && ok && archived.ID == c.ID && archived.Status == "archived" && archived.Offer == offer, err)
		}
		return ErrOwnerStale
	}
	if input.Action != "create_coupon" || !validOwnerOffer(offer, s.now()) {
		return ErrOwnerInput
	}
	found := false
	for _, price := range current.Prices {
		if price == offer.Price {
			found = true
		}
	}
	if !found {
		return ErrOwnerStale
	}
	req := &paddle.CreateDiscountRequest{
		Description: "OpenPost " + offer.Code, Code: &offer.Code, EnabledForCheckout: paddle.PtrTo(true),
		Type: paddle.DiscountType(offer.Kind), RestrictTo: []string{offer.Price.ID},
		Recur: paddle.PtrTo(offer.Periods != 1), UsageLimit: &offer.Limit, ExpiresAt: &offer.ExpiresAt,
		CustomData: paddle.CustomData{"openpost_operation_id": confirm.ID},
	}
	if offer.Periods > 1 {
		req.MaximumRecurringIntervals = &offer.Periods
	}
	if offer.Kind == "percentage" {
		req.Amount = fmt.Sprintf("%d.%02d", offer.Amount/100, offer.Amount%100)
	} else {
		req.Amount = strconv.Itoa(offer.Amount)
		req.CurrencyCode = paddle.PtrTo(paddle.CurrencyCodeUSD)
	}
	if err := s.beginOwnerWrite(ctx, actor, session, "", input.Action, offer.Code, "", confirm, nil, offer); err != nil {
		return err
	}
	d, err := api.CreateDiscount(ctx, req)
	coupon, ok := ownerCouponFromDiscount(d, current.Prices, s.now())
	confirmed := err == nil && ok && coupon.Status == "active" && coupon.Offer == offer && customDataString(d.CustomData, "openpost_operation_id") == confirm.ID
	return s.finishOwnerWrite(ctx, confirm.ID, coupon.ID, confirmed, err)
}
