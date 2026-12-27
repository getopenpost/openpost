package billing

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/PaddleHQ/paddle-go-sdk/v5"
	"github.com/google/uuid"
	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func ownerTestService(t *testing.T, db *bun.DB, handler http.HandlerFunc) *Service {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	service := NewService(db, "", PaddleConfig{Environment: "sandbox", APIKey: "test", APIBaseURL: server.URL, Plans: testCatalog()})
	service.SetNowForTest(func() time.Time { return planChangeNow })
	ownerSession(t, db)
	return service
}

func ownerSession(t *testing.T, db *bun.DB) {
	t.Helper()
	_, err := db.NewInsert().Model(&models.UserSession{ID: "fresh", UserID: "owner", CreatedAt: planChangeNow.Add(-time.Minute), ExpiresAt: planChangeNow.Add(time.Hour)}).Exec(t.Context())
	require.NoError(t, err)
}

func ownerConfirm() OwnerConfirmation {
	return OwnerConfirmation{ID: uuid.NewString(), Environment: "sandbox", Reason: "Approved request"}
}

func TestOwnerCouponLifecycle(t *testing.T) {
	db := newBillingTestDB(t)
	var writes atomic.Int32
	var discounts []map[string]any
	priceAmount := "29000"
	var loseResponse bool
	service := ownerTestService(t, db, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		var data any
		switch r.Method + " " + r.URL.Path {
		case "GET /prices":
			data = []any{map[string]any{"id": "pri_founder_year", "status": "active", "billing_cycle": map[string]any{"interval": "year", "frequency": 1}, "unit_price": map[string]any{"amount": priceAmount, "currency_code": "USD"}}}
		case "GET /discounts":
			data = discounts
		case "POST /discounts":
			writes.Add(1)
			checkOwnerIntent(t, db, "BACK20", "create_coupon", "")
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
				return
			}
			if body["code"] != "BACK20" || body["enabled_for_checkout"] != true || body["amount"] != "1234" || body["currency_code"] != "USD" || body["maximum_recurring_intervals"] != float64(3) || body["recur"] != true || body["usage_limit"] != float64(2) || body["expires_at"] != "2027-01-31T23:59:59Z" {
				t.Errorf("wrong discount: %v", body)
			}
			scope, _ := json.Marshal(body["restrict_to"])
			if string(scope) != `["pri_founder_year"]` {
				t.Errorf("wrong price: %s", scope)
			}
			body["id"] = "dsc_1"
			body["status"] = "active"
			discounts = []map[string]any{body}
			if loseResponse {
				w.WriteHeader(502)
				return
			}
			data = body
		case "PATCH /discounts/dsc_1":
			writes.Add(1)
			checkOwnerIntent(t, db, "BACK20", "archive_coupon", "")
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if len(body) != 1 || body["status"] != "archived" {
				t.Errorf("wrong archive: %v", body)
			}
			discounts[0]["status"] = "archived"
			data = discounts[0]
		default:
			t.Errorf("unexpected Paddle request %s %s", r.Method, r.URL)
			w.WriteHeader(500)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"data": data})
	})
	ctx := t.Context()
	list, err := service.OwnerCoupons(ctx)
	require.NoError(t, err)
	require.Len(t, list.Prices, 1)
	price := list.Prices[0]
	require.Equal(t, OwnerPrice{ID: "pri_founder_year", Plan: "Solo", Period: "annual", Cents: 29000}, price)
	offer := OwnerOffer{Price: price, Code: "back20", Amount: 1234, Kind: "flat", Periods: 3, Limit: 2, ExpiresAt: "2027-01-31T23:59:59Z"}
	input := OwnerCouponChange{Action: "create_coupon", Confirmation: ownerConfirm(), Coupon: OwnerCoupon{Offer: offer}}
	send := func(in OwnerCouponChange) error { return service.ChangeOwnerCoupon(ctx, "owner", "fresh", in) }
	for _, change := range []func(*OwnerCouponChange){
		func(c *OwnerCouponChange) { c.Coupon.Offer.Code = "BAD CODE" },
		func(c *OwnerCouponChange) { c.Coupon.Offer.ExpiresAt = "2026-01-01T00:00:00Z" },
		func(c *OwnerCouponChange) { c.Coupon.Offer.Amount = 29001 },
		func(c *OwnerCouponChange) { c.Coupon.Offer.Kind = "percentage"; c.Coupon.Offer.Amount = 10001 },
		func(c *OwnerCouponChange) { c.Coupon.Offer.Price.ID = "pri_founder_month" },
		func(c *OwnerCouponChange) { c.Confirmation.Reason = " " },
		func(c *OwnerCouponChange) { c.Confirmation.Environment = "production" },
	} {
		invalid := input
		change(&invalid)
		require.Error(t, send(invalid))
	}
	require.ErrorIs(t, service.ChangeOwnerCoupon(ctx, "user-1", "fresh", input), ErrOwnerSession)
	service.SetNowForTest(func() time.Time { return planChangeNow.Add(15 * time.Minute) })
	require.ErrorIs(t, send(input), ErrOwnerSession)
	service.SetNowForTest(func() time.Time { return planChangeNow })
	require.Zero(t, writes.Load())
	// A broader discount isn't manageable here, but still occupies its code.
	discounts = []map[string]any{{"id": "dsc_global", "code": "BaCk20", "status": "active", "enabled_for_checkout": true}}
	require.ErrorIs(t, send(input), ErrOwnerConflict)
	require.Zero(t, writes.Load())
	discounts = nil
	loseResponse = true
	require.ErrorIs(t, send(input), ErrOwnerPending)
	require.EqualValues(t, 1, writes.Load())
	hidden := discounts
	discounts = nil
	input.Confirmation = ownerConfirm()
	require.ErrorIs(t, send(input), ErrOwnerPending)
	require.EqualValues(t, 1, writes.Load())
	discounts = hidden
	// A later catalogue edit is not part of the discount written to Paddle.
	priceAmount = "30000"
	list, err = service.OwnerCoupons(ctx)
	require.NoError(t, err)
	require.Empty(t, list.Pending)
	require.Len(t, list.Coupons, 1)
	input.Coupon.Offer.Price = list.Prices[0]
	require.ErrorIs(t, send(input), ErrOwnerConflict)
	input.Action = "archive_coupon"
	input.Coupon = list.Coupons[0]
	require.NoError(t, send(input))
	require.ErrorIs(t, send(input), ErrOwnerStale)
	require.EqualValues(t, 2, writes.Load())
	n, err := db.NewSelect().Model((*ownerOperation)(nil)).Where("provider_id = ? AND actor_user_id = ? AND status = 'confirmed'", "dsc_1", "owner").Count(ctx)
	require.NoError(t, err)
	require.EqualValues(t, 2, n)
}

func TestOwnerSubscriptionActions(t *testing.T) {
	for _, status := range []paddle.SubscriptionStatus{"trialing", "active"} {
		t.Run(string(status), func(t *testing.T) {
			fixture := newPlanChangeFixture(t, "founder", "monthly", status)
			sub := fixture.api.subscription
			sub.Items[0].Quantity = 1
			sub.CurrentBillingPeriod = &paddle.TimePeriod{EndsAt: *sub.NextBilledAt}
			if status == "trialing" {
				sub.Items[0].Status = "trialing"
				sub.Items[0].NextBilledAt = sub.NextBilledAt
				sub.Items[0].TrialDates = &paddle.TimePeriod{EndsAt: *sub.NextBilledAt}
			}
			sub.CurrencyCode = "USD"
			sub.NextTransaction = &paddle.NextTransaction{Details: paddle.TransactionDetailsPreview{Totals: paddle.TransactionTotals{GrandTotal: "2900"}}}
			var writes atomic.Int32
			var refuse bool
			service := ownerTestService(t, fixture.db, func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				var data any = sub
				switch r.Method + " " + r.URL.Path {
				case "GET /customers/ctm_1":
					data = fixture.api.customer
				case "GET /subscriptions/sub_1":
				case "POST /subscriptions/sub_1/cancel", "PATCH /subscriptions/sub_1":
					writes.Add(1)
					action := "extend_trial"
					if r.Method == "POST" {
						action = "cancel"
					} else if status == "active" {
						action = "undo_cancel"
					}
					checkOwnerIntent(t, fixture.db, "sub_1", action, "org-1")
					if refuse {
						w.WriteHeader(400)
						_, _ = w.Write([]byte(`{"error":{"type":"request_error","code":"invalid_field","detail":"sensitive"}}`))
						return
					}
					var body map[string]any
					_ = json.NewDecoder(r.Body).Decode(&body)
					sub.UpdatedAt = planChangeNow.Add(time.Duration(writes.Load()) * time.Minute).Format(time.RFC3339)
					switch {
					case status == "trialing":
						if len(body) != 2 || body["next_billed_at"] != "2027-01-13T17:42:26.74Z" || body["proration_billing_mode"] != "do_not_bill" {
							t.Errorf("wrong extension: %v", body)
						}
						sub.NextBilledAt = paddle.PtrTo("2027-01-13T17:42:26.74Z")
						sub.CurrentBillingPeriod.EndsAt = *sub.NextBilledAt
						sub.Items[0].TrialDates.EndsAt = *sub.NextBilledAt
						sub.Items[0].NextBilledAt = sub.NextBilledAt
					case r.Method == "POST":
						if len(body) != 1 || body["effective_from"] != "next_billing_period" {
							t.Errorf("wrong cancellation: %v", body)
						}
						sub.ScheduledChange = &paddle.SubscriptionScheduledChange{Action: "cancel", EffectiveAt: sub.CurrentBillingPeriod.EndsAt}
						sub.RecurringTransactionDetails = sub.NextTransaction.Details
						sub.NextTransaction = nil
						sub.NextBilledAt = nil
					default:
						if val, present := body["scheduled_change"]; len(body) != 1 || !present || val != nil {
							t.Errorf("wrong undo: %v", body)
						}
						sub.ScheduledChange = nil
						sub.NextBilledAt = &sub.CurrentBillingPeriod.EndsAt
						// Paddle resumed renewal but the response never reached us.
						w.WriteHeader(http.StatusBadGateway)
						return
					}
				default:
					t.Errorf("unexpected Paddle request %s %s", r.Method, r.URL)
					w.WriteHeader(500)
					return
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"data": data})
			})
			ctx := t.Context()
			current, err := service.OwnerSubscription(ctx, "org-1")
			require.NoError(t, err)
			input := OwnerSubscriptionChange{Confirmation: ownerConfirm(), Subscription: current, Action: current.Action}
			if status == "trialing" {
				input.Days = 7
			}
			send := func() error { return service.ChangeOwnerSubscription(ctx, "owner", "fresh", "org-1", input) }
			require.ErrorIs(t, service.ChangeOwnerSubscription(ctx, "owner", "fresh", "org-2", input), ErrOwnerStale)
			sub.ScheduledChange = &paddle.SubscriptionScheduledChange{Action: "pause"}
			require.ErrorIs(t, send(), ErrOwnerStale)
			sub.ScheduledChange = nil
			sub.CustomerID = "other"
			require.ErrorIs(t, send(), ErrOwnerStale)
			sub.CustomerID = "ctm_1"
			require.Zero(t, writes.Load())
			refuse = true
			require.ErrorIs(t, send(), ErrOwnerRefused)
			refuse = false
			require.ErrorIs(t, send(), ErrOwnerStale)
			require.EqualValues(t, 1, writes.Load())
			input.Confirmation = ownerConfirm()
			require.NoError(t, send())
			require.ErrorIs(t, send(), ErrOwnerStale)
			require.EqualValues(t, 2, writes.Load())
			if status == "trialing" {
				require.Equal(t, "2027-01-13T17:42:26.74Z", fixture.stored(t).CurrentPeriodEnd.UTC().Format(time.RFC3339Nano))
			} else {
				require.True(t, fixture.stored(t).CancelAtPeriodEnd)
				input.Subscription, err = service.OwnerSubscription(ctx, "org-1")
				require.NoError(t, err)
				require.Equal(t, "2900", input.Subscription.Amount)
				input.Action = "undo_cancel"
				input.Confirmation = ownerConfirm()
				require.ErrorIs(t, send(), ErrOwnerPending)
				require.True(t, fixture.stored(t).CancelAtPeriodEnd)
				refreshed, err := service.OwnerSubscription(ctx, "org-1")
				require.NoError(t, err)
				require.False(t, refreshed.Pending)
				require.False(t, fixture.stored(t).CancelAtPeriodEnd)
				require.ErrorIs(t, send(), ErrOwnerStale)
				require.EqualValues(t, 3, writes.Load())
			}
		})
	}
}

func checkOwnerIntent(t *testing.T, db *bun.DB, target, action, org string) {
	t.Helper()
	var op ownerOperation
	err := db.NewSelect().Model(&op).Where("target = ? AND status = 'pending'", target).Scan(t.Context())
	if err != nil || op.Action != action || op.OrganizationID != org || op.ActorUserID != "owner" || op.Environment != "sandbox" || op.Reason != "Approved request" || len(op.Effect) == 0 {
		t.Errorf("missing committed audit intent for %s on %s: %v", action, target, err)
	}
}

func ownerTrialFixture(t *testing.T) (*planChangeFixture, OwnerSubscriptionChange) {
	t.Helper()
	f := newPlanChangeFixture(t, "founder", "monthly", "trialing")
	f.service.paddle.Environment = "sandbox"
	ownerSession(t, f.db)
	sub := f.api.subscription
	sub.Items[0].Quantity = 1
	sub.Items[0].Status = "trialing"
	sub.Items[0].NextBilledAt = sub.NextBilledAt
	sub.Items[0].TrialDates = &paddle.TimePeriod{EndsAt: *sub.NextBilledAt}
	sub.CurrentBillingPeriod = &paddle.TimePeriod{EndsAt: *sub.NextBilledAt}
	sub.CurrencyCode = "USD"
	sub.NextTransaction = &paddle.NextTransaction{Details: paddle.TransactionDetailsPreview{Totals: paddle.TransactionTotals{GrandTotal: "2900"}}}
	snapshot, err := f.service.OwnerSubscription(t.Context(), "org-1")
	require.NoError(t, err)
	require.Equal(t, "extend_trial", snapshot.Action)
	return f, OwnerSubscriptionChange{Confirmation: ownerConfirm(), Action: snapshot.Action, Days: 7, Subscription: snapshot}
}

func TestOwnerTrialRequiresConsistentDates(t *testing.T) {
	f, change := ownerTrialFixture(t)
	sub := f.api.subscription
	sub.Items[0].TrialDates.EndsAt = "2027-01-21T17:42:26.74Z"
	require.ErrorIs(t, f.service.ChangeOwnerSubscription(t.Context(), "owner", "fresh", "org-1", change), ErrOwnerStale)
	require.Empty(t, f.api.updateInputs)
}

func TestOwnerTrialLostResponse(t *testing.T) {
	f, change := ownerTrialFixture(t)
	ctx := t.Context()
	f.api.updateErr = context.DeadlineExceeded
	send := func() error { return f.service.ChangeOwnerSubscription(ctx, "owner", "fresh", "org-1", change) }
	require.ErrorIs(t, send(), ErrOwnerPending)
	change.Confirmation = ownerConfirm()
	require.ErrorIs(t, send(), ErrOwnerStale)
	sub := f.api.subscription
	sub.UpdatedAt = planChangeNow.Add(time.Minute).Format(time.RFC3339)
	sub.NextBilledAt = paddle.PtrTo("2027-01-13T17:42:26.74Z")
	snapshot, err := f.service.OwnerSubscription(ctx, "org-1")
	require.NoError(t, err)
	require.True(t, snapshot.Pending)
	require.Empty(t, snapshot.Action)
	sub.CurrentBillingPeriod.EndsAt = *sub.NextBilledAt
	sub.Items[0].TrialDates.EndsAt = *sub.NextBilledAt
	sub.Items[0].NextBilledAt = sub.NextBilledAt
	snapshot, err = f.service.OwnerSubscription(ctx, "org-1")
	require.NoError(t, err)
	require.False(t, snapshot.Pending)
	require.Equal(t, *sub.NextBilledAt, f.stored(t).CurrentPeriodEnd.UTC().Format(time.RFC3339Nano))
	require.ErrorIs(t, send(), ErrOwnerStale)
	require.Len(t, f.api.updateInputs, 1)
}

func TestOwnerPendingRefreshCannotWriteOrConfirmSkippedReconciliation(t *testing.T) {
	for _, race := range []string{"checkout canceled", "newer webhook"} {
		t.Run(race, func(t *testing.T) {
			f, change := ownerTrialFixture(t)
			ctx := t.Context()
			f.api.updateErr = context.DeadlineExceeded
			require.ErrorIs(t, f.service.ChangeOwnerSubscription(ctx, "owner", "fresh", "org-1", change), ErrOwnerPending)
			sub := f.api.subscription
			sub.UpdatedAt = planChangeNow.Add(time.Minute).Format(time.RFC3339)
			sub.NextBilledAt = paddle.PtrTo("2027-01-13T17:42:26.74Z")
			sub.CurrentBillingPeriod.EndsAt = *sub.NextBilledAt
			sub.Items[0].TrialDates.EndsAt = *sub.NextBilledAt
			sub.Items[0].NextBilledAt = sub.NextBilledAt
			f.service.beforeSubscriptionApply = func() {
				if race == "checkout canceled" {
					_, err := f.db.NewInsert().Model(&models.BillingCheckoutCancellation{CheckoutAttemptID: "chkat_recovery", OrganizationID: "org-1", Provider: ProviderPaddle, CanceledAt: planChangeNow}).Exec(ctx)
					require.NoError(t, err)
				} else {
					_, err := f.db.NewUpdate().Model((*models.BillingSubscription)(nil)).Set("provider_updated_at = ?", planChangeNow.Add(2*time.Minute)).Where("organization_id = ?", "org-1").Exec(ctx)
					require.NoError(t, err)
				}
			}
			snapshot, err := f.service.OwnerSubscription(ctx, "org-1")
			require.NoError(t, err)
			require.Zero(t, f.api.cancelCalls)
			require.True(t, snapshot.Pending)
			require.Empty(t, snapshot.Action)
		})
	}
}

type ownerBeforeWriteAPI struct {
	*fakePaddleAPI
	onRead func()
}

func (a ownerBeforeWriteAPI) GetSubscription(ctx context.Context, req *paddle.GetSubscriptionRequest) (*paddle.Subscription, error) {
	a.onRead()
	return a.fakePaddleAPI.GetSubscription(ctx, req)
}

func TestOwnerTrialRechecksAccessAfterPaddleRead(t *testing.T) {
	for _, race := range []string{"changed subscription", "revoked session", "canceled checkout"} {
		t.Run(race, func(t *testing.T) {
			f, change := ownerTrialFixture(t)
			ctx := t.Context()
			want := ErrOwnerStale
			f.service.api = ownerBeforeWriteAPI{f.api, func() {
				var err error
				switch race {
				case "changed subscription":
					_, err = f.db.NewUpdate().Model((*models.BillingSubscription)(nil)).Set("provider_subscription_id = ?", "sub_new").Where("organization_id = ?", "org-1").Exec(ctx)
				case "revoked session":
					want = ErrOwnerSession
					_, err = f.db.NewUpdate().Model((*models.UserSession)(nil)).Set("revoked_at = ?", planChangeNow).Where("id = ?", "fresh").Exec(ctx)
				case "canceled checkout":
					_, err = f.db.NewInsert().Model(&models.BillingCheckoutCancellation{CheckoutAttemptID: "chkat_recovery", OrganizationID: "org-1", Provider: ProviderPaddle, CanceledAt: planChangeNow}).Exec(ctx)
				}
				require.NoError(t, err)
			}}
			err := f.service.ChangeOwnerSubscription(ctx, "owner", "fresh", "org-1", change)
			require.ErrorIs(t, err, want)
			require.Empty(t, f.api.updateInputs)
			require.Zero(t, f.api.cancelCalls)
		})
	}
}
