package ai

import (
	"context"
	"errors"
	"math"
	"net"
	"net/http"
)

// Meter reserves before dispatch. It is nil on self-hosted installations.
// Image receipts may have a price only after the provider finishes the job.
type Meter interface {
	Hold(context.Context, int64) (func(int64), error)
	ReconcileImage(context.Context, int64) error
}

type Client interface {
	Generator
	Chatter
	Evaluator
	Decider
	SupportsWebSearch() bool
	ProviderName() string
}

type metered struct {
	client Client
	meter  Meter
}

func MeterClient(client Client, meter Meter) Client {
	if client == nil || meter == nil {
		return client
	}
	return metered{client, meter}
}
func (m metered) ProviderName() string    { return m.client.ProviderName() }
func (m metered) SupportsWebSearch() bool { return m.client.SupportsWebSearch() }

func priced[T any](ctx context.Context, m Meter, estimate int64, call func() (T, *float64, error)) (T, error) {
	settle, err := m.Hold(ctx, estimate)
	if err != nil {
		var zero T
		return zero, err
	}
	result, usd, err := call()
	amount := estimate
	if usd != nil && *usd >= 0 && *usd < 1e6 {
		amount = int64(math.Round(*usd * 1e6))
	} else if notCharged(err) {
		amount = 0
	}
	settle(amount)
	return result, err
}

// notCharged reports a call that cost nothing for certain: it never reached
// the provider, or the provider answered that it refused or failed. After a
// timeout or a lost answer the work may have been done and paid.
func notCharged(err error) bool {
	if errors.Is(err, ErrImageRejected) {
		return true
	}
	if network := (*net.OpError)(nil); errors.As(err, &network) {
		return network.Op == "dial"
	}
	if answer := (*ProviderError)(nil); errors.As(err, &answer) {
		switch answer.StatusCode {
		case http.StatusRequestTimeout, http.StatusGatewayTimeout, statusOriginTimeout:
			return false
		}
		return answer.StatusCode >= http.StatusBadRequest
	}
	return false
}

// statusOriginTimeout is Cloudflare's answer when the server behind it is late.
const statusOriginTimeout = 524

func (m metered) Generate(ctx context.Context, r GenerateRequest) (GenerateResult, error) {
	return priced(ctx, m.meter, r.estimate(), func() (GenerateResult, *float64, error) {
		result, err := m.client.Generate(ctx, r)
		return result, result.Usage.CostUSD, err
	})
}
func (m metered) Chat(ctx context.Context, r ChatRequest, onText func(string)) (ChatResult, error) {
	return priced(ctx, m.meter, r.estimate(), func() (ChatResult, *float64, error) {
		result, err := m.client.Chat(ctx, r, onText)
		return result, result.Usage.CostUSD, err
	})
}
func (m metered) Evaluate(ctx context.Context, r EvaluationRequest) (EvaluationResult, error) {
	estimate := tokenEstimate(r.Model, len(r.State)+encodedSize(r.Questions), 0, 0, 0, true)
	return priced(ctx, m.meter, estimate, func() (EvaluationResult, *float64, error) {
		result, err := m.client.Evaluate(ctx, r)
		return result, result.Usage.CostUSD, err
	})
}
func (m metered) Decide(ctx context.Context, r DecisionRequest) (DecisionResult, error) {
	estimate := tokenEstimate(r.Model, len(r.Criteria)+len(r.Input), 0, 0, 0, true)
	return priced(ctx, m.meter, estimate, func() (DecisionResult, *float64, error) {
		result, err := m.client.Decide(ctx, r)
		return result, result.Usage.CostUSD, err
	})
}

type DirectImages interface {
	GenerateImage(context.Context, ImageRequest) (ImageResponse, error)
}
type directImages struct {
	provider DirectImages
	meter    Meter
}

func MeterDirectImages(provider DirectImages, meter Meter) DirectImages {
	if meter == nil {
		return provider
	}
	return directImages{provider, meter}
}
func (m directImages) GenerateImage(ctx context.Context, r ImageRequest) (ImageResponse, error) {
	amount := r.estimate()
	settle, err := m.meter.Hold(ctx, amount)
	if err != nil {
		return ImageResponse{}, err
	}
	result, err := m.provider.GenerateImage(ctx, r)
	if result.CostMicrousd != nil {
		amount = *result.CostMicrousd
	} else if notCharged(err) {
		amount = 0
	}
	settle(amount)
	return result, err
}

type queuedImages struct {
	ImageProvider
	meter Meter
}

func MeterQueuedImages(provider ImageProvider, meter Meter) ImageProvider {
	if meter == nil {
		return provider
	}
	return queuedImages{provider, meter}
}
func (m queuedImages) SubmitImage(ctx context.Context, r ImageRequest) (string, error) {
	amount := r.estimate()
	settle, err := m.meter.Hold(ctx, amount)
	if err != nil {
		return "", err
	}
	id, err := m.ImageProvider.SubmitImage(ctx, r)
	if notCharged(err) {
		amount = 0
	}
	settle(amount)
	return id, err
}
func (m queuedImages) ImageCost(ctx context.Context, endpoint, id string) (*int64, error) {
	cost, err := m.ImageProvider.ImageCost(ctx, endpoint, id)
	if err == nil && cost != nil {
		err = m.meter.ReconcileImage(ctx, *cost)
	}
	return cost, err
}

type operatorKey struct{}

// OperatorWork is exclusively for the instance's own maintenance.
func OperatorWork(ctx context.Context) context.Context {
	return context.WithValue(ctx, operatorKey{}, true)
}
func IsOperatorWork(ctx context.Context) bool {
	operator, _ := ctx.Value(operatorKey{}).(bool)
	return operator
}
