package ai

import "context"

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
	client  Client
	account Account
}

// Client takes what a constructor returned, so a client never exists outside
// its account.
func (a Account) Client(client Client, err error) (Client, error) {
	if err != nil {
		return nil, err
	}
	return metered{client, a}, nil
}
func (m metered) ProviderName() string    { return m.client.ProviderName() }
func (m metered) SupportsWebSearch() bool { return m.client.SupportsWebSearch() }

func priced[T any](ctx context.Context, account Account, model string, estimate int64, call func(context.Context) (T, *float64, error)) (T, error) {
	settle, err := account.hold(ctx, estimate)
	if err != nil {
		var zero T
		return zero, err
	}
	counting, requests := countRequests(ctx)
	result, usd, err := call(counting)
	settle(callCost(ctx, model, estimate, microUSD(usd), requests.Load(), err))
	account.watch(err)
	return result, err
}

func (m metered) Generate(ctx context.Context, r GenerateRequest) (GenerateResult, error) {
	return priced(ctx, m.account, r.Model, r.estimate(), func(ctx context.Context) (GenerateResult, *float64, error) {
		result, err := m.client.Generate(ctx, r)
		return result, result.Usage.CostUSD, err
	})
}
func (m metered) Chat(ctx context.Context, r ChatRequest, onText func(string)) (ChatResult, error) {
	return priced(ctx, m.account, r.Model, r.estimate(), func(ctx context.Context) (ChatResult, *float64, error) {
		result, err := m.client.Chat(ctx, r, onText)
		return result, result.Usage.CostUSD, err
	})
}
func (m metered) Evaluate(ctx context.Context, r EvaluationRequest) (EvaluationResult, error) {
	estimate := tokenEstimate(r.Model, len(r.State)+encodedSize(r.Questions), 0, 0, 0, true)
	return priced(ctx, m.account, r.Model, estimate, func(ctx context.Context) (EvaluationResult, *float64, error) {
		result, err := m.client.Evaluate(ctx, r)
		return result, result.Usage.CostUSD, err
	})
}
func (m metered) Decide(ctx context.Context, r DecisionRequest) (DecisionResult, error) {
	estimate := tokenEstimate(r.Model, len(r.Criteria)+len(r.Input), 0, 0, 0, true)
	return priced(ctx, m.account, r.Model, estimate, func(ctx context.Context) (DecisionResult, *float64, error) {
		result, err := m.client.Decide(ctx, r)
		return result, result.Usage.CostUSD, err
	})
}

type DirectImages interface {
	GenerateImage(context.Context, ImageRequest) (ImageResponse, error)
}
type directImages struct {
	provider DirectImages
	account  Account
}

func (a Account) DirectImages(provider DirectImages) DirectImages { return directImages{provider, a} }

func (m directImages) GenerateImage(ctx context.Context, r ImageRequest) (ImageResponse, error) {
	estimate := r.estimate()
	settle, err := m.account.hold(ctx, estimate)
	if err != nil {
		return ImageResponse{}, err
	}
	counting, requests := countRequests(ctx)
	result, err := m.provider.GenerateImage(counting, r)
	settle(callCost(ctx, r.Model, estimate, result.CostMicrousd, requests.Load(), err))
	m.account.watch(err)
	return result, err
}

type queuedImages struct {
	ImageProvider
	account Account
}

func (a Account) QueuedImages(provider ImageProvider) ImageProvider { return queuedImages{provider, a} }

// SubmitImage keeps the estimate on hold: the price follows once the picture is
// done. Without a receipt it never will.
func (m queuedImages) SubmitImage(ctx context.Context, r ImageRequest) (string, error) {
	estimate := r.estimate()
	settle, err := m.account.hold(ctx, estimate)
	if err != nil {
		return "", err
	}
	counting, requests := countRequests(ctx)
	id, err := m.ImageProvider.SubmitImage(counting, r)
	if err != nil {
		settle(callCost(ctx, r.Model, estimate, nil, requests.Load(), err))
	}
	m.account.watch(err)
	return id, err
}

// ImageStatus gives the estimate back when the provider could not make the
// picture: fal charges nothing for its own failures, and a price it names after
// all still counts. https://fal.ai/docs/model-apis/faq
func (m queuedImages) ImageStatus(ctx context.Context, endpoint, id string) (ImageStatus, error) {
	status, err := m.ImageProvider.ImageStatus(ctx, endpoint, id)
	if err == nil && status.Failed && m.account.Meter != nil {
		err = m.account.Meter.ReconcileImage(ctx, 0)
	}
	return status, err
}
func (m queuedImages) ImageCost(ctx context.Context, endpoint, id string) (*int64, error) {
	cost, err := m.ImageProvider.ImageCost(ctx, endpoint, id)
	if err == nil && cost != nil && m.account.Meter != nil {
		err = m.account.Meter.ReconcileImage(ctx, *cost)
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
