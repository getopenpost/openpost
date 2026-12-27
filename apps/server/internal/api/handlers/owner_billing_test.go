package handlers

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/google/uuid"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/services/billing"
	"github.com/stretchr/testify/require"
)

func TestOwnerCouponReviewAndWrite(t *testing.T) {
	s := newInstanceAdminTestServer(t, true, browserSessionTestAuthenticator())
	var calls atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		switch r.Method + " " + r.URL.Path {
		case "GET /prices":
			_, _ = w.Write([]byte(`{"data":[{"id":"pri_solo","status":"active","billing_cycle":{"interval":"month","frequency":1},"unit_price":{"amount":"2900","currency_code":"USD"},"custom_data":{"sensitive":"private metadata"}}]}`))
		case "GET /discounts":
			_, _ = w.Write([]byte(`{"data":[]}`))
		case "POST /discounts":
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
				return
			}
			if body["amount"] != "20.00" || body["type"] != "percentage" || body["currency_code"] != nil || body["recur"] != true || body["maximum_recurring_intervals"] != float64(3) || body["reason"] != nil {
				t.Errorf("unexpected percentage offer %v", body)
			}
			body["id"] = "dsc_back"
			body["status"] = "active"
			_ = json.NewEncoder(w).Encode(map[string]any{"data": body})
		default:
			t.Errorf("unexpected Paddle request %s %s", r.Method, r.URL)
			w.WriteHeader(500)
		}
	}))
	defer provider.Close()
	svc := billing.NewService(s.db, "", billing.PaddleConfig{Environment: "sandbox", APIKey: "test", APIBaseURL: provider.URL, Plans: billing.DefaultPlanCatalog(billing.PaddlePriceIDs{Monthly: "pri_solo"}, billing.PaddlePriceIDs{}, billing.PaddlePriceIDs{})})
	h := &OwnerHandler{db: s.db, ownerID: "user-1", edition: "cloud", auth: browserSessionTestAuthenticator(), billing: svc}
	s.echo = echo.New()
	api := humaecho.NewV4WithGroup(s.echo, s.echo.Group("/api/v1"), huma.DefaultConfig("test", "1"))
	h.registerBilling(api)
	const path = "/api/v1/admin/owner/coupons"
	h.edition = "self-hosted"
	require.Equal(t, 403, s.get(t, path, "web-token").Code)
	require.Zero(t, calls.Load())
	h.edition = "cloud"
	r := s.get(t, path, "web-token")
	require.Equal(t, 200, r.Code, r.Body.String())
	require.Contains(t, r.Header().Get("Cache-Control"), "no-store")
	require.NotContains(t, r.Body.String(), "private metadata")
	var list billing.OwnerCouponList
	require.NoError(t, json.Unmarshal(r.Body.Bytes(), &list))
	require.Len(t, list.Prices, 1)
	request := billing.OwnerCouponChange{Action: "create_coupon", Confirmation: billing.OwnerConfirmation{ID: uuid.NewString(), Environment: list.Environment, Reason: "Customer follow-up"}, Coupon: billing.OwnerCoupon{Offer: billing.OwnerOffer{Price: list.Prices[0], Code: "BACK20", Kind: "percentage", Amount: 2000, Periods: 3, Limit: 10, ExpiresAt: "2099-12-31T23:59:59Z"}}}
	require.Equal(t, 403, s.post(t, path, request, "web-token").Code)
	require.EqualValues(t, 2, calls.Load())
	_, err := s.db.ExecContext(t.Context(), `INSERT INTO user_sessions(id,user_id,expires_at) VALUES ('browser-session','user-1',now()+interval '1 hour')`)
	require.NoError(t, err)
	result := s.post(t, path, request, "web-token")
	require.Equal(t, 200, result.Code, result.Body.String())
	require.Contains(t, result.Body.String(), `"confirmed"`)
	require.EqualValues(t, 5, calls.Load())
}
