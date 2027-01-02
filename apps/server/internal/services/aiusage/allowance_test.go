package aiusage

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/stretchr/testify/require"
)

type transport func(*http.Request) (*http.Response, error)

func (send transport) RoundTrip(req *http.Request) (*http.Response, error) { return send(req) }

type fakeClient struct {
	ai.Client
	calls   atomic.Int32
	cost    *float64
	failure error
}

func (g *fakeClient) Generate(context.Context, ai.GenerateRequest) (ai.GenerateResult, error) {
	g.calls.Add(1)
	return ai.GenerateResult{Usage: ai.Usage{CostUSD: g.cost}}, g.failure
}

func allowanceFixture(t *testing.T, status string) (*Allowance, string) {
	t.Helper()
	svc, ws, user := seedDecisionUsageWorkspace(t)
	_, err := svc.db.NewInsert().Model(&models.BillingSubscription{OrganizationID: "org-1", WorkspaceID: ws, Provider: "paddle", ProviderCustomerID: "cus", ProviderSubscriptionID: "sub", PlanID: "founder", Status: status, CurrentPeriodEnd: time.Date(2027, 2, 9, 0, 0, 0, 0, time.UTC)}).Exec(t.Context())
	require.NoError(t, err)
	_, err = svc.db.NewInsert().Model(&models.OrganizationMember{OrganizationID: "org-1", UserID: user, Role: models.OrganizationRoleOwner}).Exec(t.Context())
	require.NoError(t, err)
	a := NewAllowance(svc.db, notifications.NewService(svc.db))
	a.now = func() time.Time { return time.Date(2027, 1, 31, 23, 59, 59, 0, time.UTC) }
	return a, ws
}

func TestAllowanceSerializesCompetingDispatches(t *testing.T) {
	a, ws := allowanceFixture(t, "active")
	ctx := t.Context()
	hold, err := a.Hold(withPayer(ctx, ws, "pictures", "initial"), 9_999_000)
	require.NoError(t, err)
	hold(9_999_000)
	second := NewAllowance(a.db, a.notices)
	second.now = a.now
	var accepted, refused atomic.Int32
	var wg sync.WaitGroup
	for i := range 200 {
		wg.Go(func() {
			caller := []*Allowance{a, second}[i%2]
			settle, err := caller.Hold(WorkflowContext(ctx, ws, fmt.Sprint(i)), 100)
			var exhausted *Exhausted
			switch {
			case errors.As(err, &exhausted):
				refused.Add(1)
			case err != nil:
				t.Error(err)
			default:
				accepted.Add(1)
				settle(100)
			}
		})
	}
	wg.Wait()
	require.EqualValues(t, 10, accepted.Load())
	require.EqualValues(t, 190, refused.Load())
	status, err := a.Status(ctx, "org-1", ws, true)
	require.NoError(t, err)
	require.False(t, status.Available)
	require.EqualValues(t, 10_000_000, status.UsedMicrousd)
	require.EqualValues(t, 1000, status.ByFeature["workflows"])
	count, err := a.db.NewSelect().Model((*models.UserNotification)(nil)).Where("user_id='user-1' AND type='critical_billing'").Count(ctx)
	require.NoError(t, err)
	require.EqualValues(t, 2, count)
	// A nil provider panics if any paid operation reaches it.
	client := meteredClient(t, &fakeClient{}, a)
	ctx = WorkflowContext(ctx, ws, "next")
	var exhausted *Exhausted
	_, err = client.Generate(ctx, ai.GenerateRequest{Model: "gpt-6-luna"})
	require.ErrorAs(t, err, &exhausted)
	_, err = client.Chat(ctx, ai.ChatRequest{}, nil)
	require.ErrorAs(t, err, &exhausted)
	_, err = client.Evaluate(ctx, ai.EvaluationRequest{})
	require.ErrorAs(t, err, &exhausted)
	_, err = client.Decide(ctx, ai.DecisionRequest{})
	require.ErrorAs(t, err, &exhausted)
	_, err = ai.Account{Meter: a}.DirectImages(nil).GenerateImage(ctx, ai.ImageRequest{})
	require.ErrorAs(t, err, &exhausted)
	_, err = ai.Account{Meter: a}.QueuedImages(nil).SubmitImage(ctx, ai.ImageRequest{})
	require.ErrorAs(t, err, &exhausted)
	_, err = client.Generate(EditorIdentity{WorkspaceID: ws, Operation: "find_clips", RunID: "clip"}.payer(t.Context()), ai.GenerateRequest{Model: "gpt-6-luna"})
	require.ErrorAs(t, err, &exhausted)
}

func TestAllowanceSettlementAndReset(t *testing.T) {
	a, ws := allowanceFixture(t, "active")
	ctx := t.Context()
	usd := .002
	fake := &fakeClient{cost: &usd}
	client := meteredClient(t, fake, a)
	req := ai.GenerateRequest{Model: "gpt-6-luna", MaxOutputTokens: 2000}
	_, err := client.Generate(ctx, req)
	require.Error(t, err)
	require.Zero(t, fake.calls.Load())
	call := WorkflowContext(ctx, ws, "step")
	_, err = client.Generate(call, req)
	require.NoError(t, err)
	_, err = client.Generate(call, req)
	require.Error(t, err)
	require.EqualValues(t, 1, fake.calls.Load())
	fake.cost = nil
	fake.failure = &ai.ProviderError{StatusCode: 400}
	_, err = client.Generate(WorkflowContext(ctx, ws, "invalid"), req)
	require.Error(t, err)
	lost, err := ai.NewOpenRouter(ai.OpenRouterConfig{APIKey: "test", MaxRetries: 1, HTTPClient: &http.Client{Transport: transport(func(*http.Request) (*http.Response, error) {
		return nil, context.DeadlineExceeded
	})}})
	require.NoError(t, err)
	once := ai.GenerateRequest{Model: "gpt-6-luna", UserPrompt: "Go", MaxOutputTokens: 2000, CallerRetries: true}
	_, err = meteredClient(t, lost, a).Generate(WorkflowContext(ctx, ws, "lost"), once)
	require.Error(t, err)
	_, err = a.Hold(ImageContext(ctx, ws, "crash"), 50_000)
	require.NoError(t, err)
	settle, err := a.Hold(ImageContext(ctx, ws, "slow"), 100_000)
	require.NoError(t, err)
	january := a.now
	a.now = func() time.Time { return january().Add(time.Second) }
	settle(40_000)
	settle(80_000)
	status, err := a.Status(ctx, "org-1", ws, true)
	require.NoError(t, err)
	require.Zero(t, status.UsedMicrousd)
	a.now = january
	status, err = a.Status(ctx, "org-1", ws, true)
	require.NoError(t, err)
	require.EqualValues(t, 93013, status.UsedMicrousd)
	require.EqualValues(t, 90000, status.ByFeature["pictures"])
	masked, err := a.Status(ctx, "org-1", ws, false)
	require.NoError(t, err)
	require.Equal(t, &AllowanceStatus{Available: true}, masked)
}

func TestTrialIsSharedAcrossMonthsAndBackgroundStopsFirst(t *testing.T) {
	a, ws := allowanceFixture(t, "trialing")
	ctx := t.Context()
	settle, err := a.Hold(ImageContext(ctx, ws, "picture"), 2_400_000)
	require.NoError(t, err)
	settle(2_400_000)
	jan := a.now
	a.now = func() time.Time { return jan().Add(time.Hour) }
	var exhausted *Exhausted
	_, err = a.Hold(Background(WorkflowContext(ctx, ws, "automatic")), 1)
	require.ErrorAs(t, err, &exhausted)
	require.Equal(t, AllowanceCode, exhausted.Code())
	settle, err = a.Hold(WorkflowContext(ctx, ws, "manual"), 600_000)
	require.NoError(t, err)
	settle(600_000)
	_, err = a.Hold(WorkflowContext(ctx, ws, "over"), 1)
	require.ErrorAs(t, err, &exhausted)
	require.True(t, exhausted.Trial)
	require.Equal(t, 9, exhausted.Reset.Day())
}

func TestAllowanceKeepsReconciledImageCostAfterWorkspaceDeletion(t *testing.T) {
	a, ws := allowanceFixture(t, "active")
	ctx := t.Context()
	_, err := a.db.NewInsert().Model(&models.Workspace{ID: "second", OrganizationID: "org-1", Name: "Studio", CreatedAt: time.Now()}).Exec(ctx)
	require.NoError(t, err)
	image := ImageContext(ctx, "second", "image")
	settle, err := a.Hold(image, 150000)
	require.NoError(t, err)
	settle(150000)
	for range 2 {
		require.NoError(t, a.ReconcileImage(image, 48000))
	}
	_, err = a.db.NewDelete().Model((*models.Workspace)(nil)).Where("id = ?", "second").Exec(ctx)
	require.NoError(t, err)
	read := func() int64 {
		status, err := a.Status(ctx, "org-1", ws, true)
		require.NoError(t, err)
		return status.UsedMicrousd
	}
	require.EqualValues(t, 48000, read())
	require.NoError(t, Prune(ctx, a.db, time.Now().AddDate(1, 0, 0)))
	require.EqualValues(t, 48000, read())
	require.NoError(t, Prune(ctx, a.db, time.Now().AddDate(1, 1, 1)))
	require.Zero(t, read())
}

func TestBuildSharesItsReserveAcrossCalls(t *testing.T) {
	a, ws := allowanceFixture(t, "active")
	ctx := t.Context()
	initial, err := a.Hold(ImageContext(ctx, ws, "previous"), 9_950_000)
	require.NoError(t, err)
	initial(9_950_000)
	build, finish := StartBuild(ctx, "build")
	first, err := a.Hold(withPayer(build, ws, "writing", "one"), 20_000)
	require.NoError(t, err)
	// Other callers cannot consume the amount left for this build. They may
	// try again once it is done.
	_, err = a.Hold(ImageContext(ctx, ws, "competing"), 1)
	var exhausted *Exhausted
	require.ErrorAs(t, err, &exhausted)
	require.Equal(t, AllowanceBusyCode, exhausted.Code())
	require.WithinDuration(t, a.now().Add(5*time.Minute), exhausted.Reset, time.Second)
	second, err := a.Hold(withPayer(build, ws, "writing", "two"), 30_000)
	require.NoError(t, err)
	second(1_000)
	first(3_000)
	finish()
	status, err := a.Status(ctx, "org-1", ws, true)
	require.NoError(t, err)
	require.EqualValues(t, 9_954_000, status.UsedMicrousd)
	require.EqualValues(t, 4_000, status.ByFeature["writing"])
	_, err = a.Hold(ImageContext(ctx, ws, "too much"), 50_000)
	require.ErrorAs(t, err, &exhausted)
	require.Equal(t, AllowanceCode, exhausted.Code())
}

func TestSelfHostedUsesTheConfiguredProviderWithoutAPayer(t *testing.T) {
	provider := &fakeClient{}
	_, err := meteredClient(t, provider, nil).Generate(t.Context(), ai.GenerateRequest{})
	require.NoError(t, err)
	require.EqualValues(t, 1, provider.calls.Load())
}

func meteredClient(t *testing.T, client ai.Client, meter ai.Meter) ai.Client {
	t.Helper()
	metered, err := ai.Account{Meter: meter}.Client(client, nil)
	require.NoError(t, err)
	return metered
}

// queue accepts a picture and names its price later.
type queue struct {
	ai.ImageProvider
	price *int64
}

func (queue) SubmitImage(context.Context, ai.ImageRequest) (string, error) { return "receipt", nil }
func (q queue) ImageCost(context.Context, string, string) (*int64, error)  { return q.price, nil }

func notices(t *testing.T, a *Allowance) int {
	t.Helper()
	count, err := a.db.NewSelect().Model((*models.UserNotification)(nil)).Where("user_id='user-1' AND type='critical_billing'").Count(t.Context())
	require.NoError(t, err)
	return int(count)
}

func used(t *testing.T, a *Allowance, ws string) int64 {
	t.Helper()
	status, err := a.Status(t.Context(), "org-1", ws, true)
	require.NoError(t, err)
	return status.UsedMicrousd
}

func TestAPictureWarnsOnlyAboutItsRealPrice(t *testing.T) {
	a, ws := allowanceFixture(t, "active")
	ctx := t.Context()
	settle, err := a.Hold(WorkflowContext(ctx, ws, "writing"), 9_807_840)
	require.NoError(t, err)
	settle(9_807_840)
	require.Equal(t, 1, notices(t, a))
	price := int64(10_000)
	pictures := ai.Account{Meter: a}.QueuedImages(queue{price: &price})
	image := ImageContext(ctx, ws, "image")
	_, err = pictures.SubmitImage(image, ai.ImageRequest{Model: ai.DefaultImageModel, Prompt: "A", Quality: "auto", Size: "square_hd"})
	require.NoError(t, err)
	require.Greater(t, used(t, a, ws), int64(9_990_000))
	require.Equal(t, 1, notices(t, a))
	_, err = pictures.ImageCost(image, "", "receipt")
	require.NoError(t, err)
	require.EqualValues(t, 9_817_840, used(t, a, ws))
	require.Equal(t, 1, notices(t, a))
}

func TestForgottenEstimatesCountAfterAnHour(t *testing.T) {
	a, ws := allowanceFixture(t, "active")
	ctx := t.Context()
	image := ImageContext(ctx, ws, "image")
	_, err := a.Hold(image, 400_000)
	require.NoError(t, err)
	_, err = a.Hold(WorkflowContext(ctx, ws, "stopped worker"), 7_700_000)
	require.NoError(t, err)
	require.NoError(t, a.SettleForgotten(ctx))
	require.Zero(t, notices(t, a), "both calls may still be running")
	_, err = a.db.ExecContext(ctx, "UPDATE ai_allowance_calls SET created_at=created_at-interval '61 minutes'")
	require.NoError(t, err)
	require.NoError(t, a.SettleForgotten(ctx))
	require.Equal(t, 1, notices(t, a))
	require.EqualValues(t, 8_100_000, used(t, a, ws))
	// Nothing runs any more, so a call that does not fit must wait for the reset.
	_, err = a.Hold(WorkflowContext(ctx, ws, "next"), 2_000_000)
	var exhausted *Exhausted
	require.ErrorAs(t, err, &exhausted)
	require.Equal(t, AllowanceCode, exhausted.Code())
	require.NoError(t, a.ReconcileImage(image, 30_000))
	require.EqualValues(t, 7_730_000, used(t, a, ws))
}

func TestAnImpossiblePicturePriceIsNotBelieved(t *testing.T) {
	a, ws := allowanceFixture(t, "trialing")
	image := ImageContext(t.Context(), ws, "image")
	_, err := a.Hold(image, 200_000)
	require.NoError(t, err)
	require.NoError(t, a.ReconcileImage(image, 12_500_000))
	require.EqualValues(t, 600_000, used(t, a, ws))
}

func TestACallThatNeverLeftCostsNothing(t *testing.T) {
	a, ws := allowanceFixture(t, "active")
	var requests atomic.Int32
	provider, err := ai.NewOpenRouter(ai.OpenRouterConfig{APIKey: "test", HTTPClient: &http.Client{Transport: transport(func(*http.Request) (*http.Response, error) {
		requests.Add(1)
		return nil, io.ErrUnexpectedEOF
	})}})
	require.NoError(t, err)
	_, err = meteredClient(t, provider, a).Decide(WorkflowContext(t.Context(), ws, "decision"), ai.DecisionRequest{Model: "typesafe/jev-1.13", Input: "Notes", Criteria: strings.Repeat("x", 32001)})
	require.ErrorIs(t, err, ai.ErrInvalidDecisionRequest)
	require.Zero(t, requests.Load())
	require.Zero(t, used(t, a, ws))
}

func TestATrialIsSharedByEveryOrganizationOfItsOwner(t *testing.T) {
	a, ws := allowanceFixture(t, "trialing")
	ctx := t.Context()
	for _, row := range []any{
		&models.Organization{ID: "other", Name: "Another", CreatedByID: "user-1", CreatedAt: a.now(), UpdatedAt: a.now()},
		&models.Workspace{ID: "other-ws", OrganizationID: "other", Name: "Other workspace", CreatedAt: a.now()},
	} {
		_, err := a.db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}
	settle, err := a.Hold(WorkflowContext(ctx, "other-ws", "first"), 3_000_000)
	require.NoError(t, err)
	settle(3_000_000)
	var exhausted *Exhausted
	_, err = a.Hold(ImageContext(ctx, ws, "second"), 1)
	require.ErrorAs(t, err, &exhausted)
	status, err := a.Status(ctx, "other", "other-ws", true)
	require.NoError(t, err)
	require.Equal(t, &AllowanceStatus{Available: false}, status)
	room, err := HasRoom(ctx, a.db, ws, false, a.now())
	require.NoError(t, err)
	require.False(t, room)
	_, err = a.db.ExecContext(ctx, "UPDATE billing_subscriptions SET status='active' WHERE organization_id='org-1'")
	require.NoError(t, err)
	room, err = HasRoom(ctx, a.db, ws, false, a.now())
	require.NoError(t, err)
	require.True(t, room)
	require.Zero(t, used(t, a, ws))
}
