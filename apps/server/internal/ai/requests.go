package ai

import (
	"context"
	"log/slog"
	"math"
	"net/http"
	"net/http/httptrace"
	"sync/atomic"
)

type requestsKey struct{}

// countRequests starts counting the requests of one call that the provider may
// charge for. A request whose answer got lost is sent again, although the
// provider may have done its work.
func countRequests(ctx context.Context) (context.Context, *atomic.Int64) {
	count := new(atomic.Int64)
	return context.WithValue(ctx, requestsKey{}, count), count
}

// paidRequest sends one request to a provider. Everything that can cost money
// leaves this server through it.
func paidRequest(req *http.Request, send func(*http.Request) (*http.Response, error)) (*http.Response, error) {
	count, counted := req.Context().Value(requestsKey{}).(*atomic.Int64)
	if !counted {
		return send(req)
	}
	var connecting, written atomic.Bool
	resp, err := send(req.WithContext(httptrace.WithClientTrace(req.Context(), &httptrace.ClientTrace{
		GetConn:      func(string) { connecting.Store(true) },
		WroteHeaders: func() { written.Store(true) },
	})))
	if mayBeCharged(resp, err, connecting.Load() && !written.Load()) {
		count.Add(1)
	}
	return resp, err
}

// mayBeCharged leaves out a request that got no connection and one the
// provider says it refused or failed. After a timeout or a lost answer the
// work may have been done.
func mayBeCharged(resp *http.Response, err error, unsent bool) bool {
	if err != nil {
		return !unsent
	}
	switch resp.StatusCode {
	case http.StatusRequestTimeout, http.StatusGatewayTimeout, statusOriginTimeout:
		return true
	}
	return resp.StatusCode < http.StatusBadRequest
}

// statusOriginTimeout is Cloudflare's answer when the server behind it is late.
const statusOriginTimeout = 524

// callCost is what one call takes from the allowance: the price the provider
// reported for its last answer, and the estimate for every other request it
// may charge for.
func callCost(ctx context.Context, model string, estimate int64, reported *int64, requests int64, err error) int64 {
	if reported != nil {
		return BelievablePrice(ctx, model, *reported, estimate) + max(0, requests-1)*estimate
	}
	if requests == 0 && err == nil {
		requests = 1
	}
	return requests * estimate
}

// BelievablePrice stops one mistaken price from using up an allowance. An
// estimate already assumes the longest answer a call may give.
func BelievablePrice(ctx context.Context, model string, price, estimate int64) int64 {
	most := max(3*estimate, 500_000)
	if price <= most {
		return price
	}
	slog.ErrorContext(ctx, "An AI provider reported an impossible price. OpenPost counted less.",
		"model", model, "reported_microusd", price, "counted_microusd", most)
	return most
}

// microUSD reads a price a provider reported. Nonsense counts as no price.
func microUSD(usd *float64) *int64 {
	if usd == nil || !(*usd >= 0 && *usd < 1e6) {
		return nil
	}
	micros := int64(math.Round(*usd * 1e6))
	return &micros
}
