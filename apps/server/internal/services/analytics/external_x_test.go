package analytics

import (
	"context"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/openpost/backend/internal/services/usage"
	"github.com/stretchr/testify/require"
)

type paidXFixture struct {
	*fakeAnalyticsAdapter
	list func() (platform.NativePostPage, map[string]platform.AnalyticsValues, error)
	read func() (platform.AnalyticsValues, error)
}

func (x *paidXFixture) ListXAnalyticsPosts(context.Context, string, platform.NativePostRequest) (platform.NativePostPage, map[string]platform.AnalyticsValues, error) {
	return x.list()
}
func (x *paidXFixture) FetchXAnalyticsPost(context.Context, string, string, string) (platform.AnalyticsValues, error) {
	return x.read()
}

func externalXFixture(t *testing.T) (*Service, models.SocialAccount, *paidXFixture) {
	t.Helper()
	s, a, h := historyFixture(t)
	a.Platform = "x"
	a.AccountID = "123"
	a.GrantedScopes = "tweet.read users.read"
	_, err := s.db.NewUpdate().Model(&a).Column("platform", "account_id", "granted_scopes").WherePK().Exec(t.Context())
	require.NoError(t, err)
	x := &paidXFixture{fakeAnalyticsAdapter: h.fakeAnalyticsAdapter}
	platformtest.Add(&s.Adapters, "x", x)
	now := time.Date(2026, 1, 7, 8, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	return s, a, x
}

func TestExternalXRequiresBudgetAndNeverStartsOnConnect(t *testing.T) {
	ctx := t.Context()
	s, a, _ := externalXFixture(t)
	for _, meter := range []*usage.Service{nil, usage.NewService(s.db)} {
		s.SetUsage(meter)
		state, err := s.ExternalStatus(ctx, Actor{}, a.WorkspaceID, a.ID)
		require.NoError(t, err)
		require.False(t, state.Supported)
		require.Equal(t, "x_read_cost", state.Reason)
	}
	require.NoError(t, s.usage.SetProviderCostPolicy(usage.NewXProviderCostPolicy(25_000, 15_000, 200_000)))
	require.NoError(t, s.startExternalOnConnect(ctx, a.ID))
	state, err := s.ExternalStatus(ctx, Actor{}, a.WorkspaceID, a.ID)
	require.NoError(t, err)
	require.True(t, state.Supported)
	require.False(t, state.Enabled)
}

func TestExternalXReservesTimelineAndRefreshBeforeProviderCalls(t *testing.T) {
	ctx := t.Context()
	s, a, x := externalXFixture(t)
	meter := usage.NewService(s.db)
	require.NoError(t, meter.SetProviderCostPolicy(usage.NewXProviderCostPolicy(30_000, 15_000, 200_000)))
	s.SetUsage(meter)
	optIn := ExternalAnalyticsChange{Enabled: true, Automatic: true, HistoryDays: 30}
	_, err := s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, optIn)
	require.ErrorIs(t, err, ErrExternalUnsupported)
	_, err = s.TrackExternal(ctx, Actor{}, a.WorkspaceID, a.ID, "https://x.com/person/status/456")
	require.ErrorIs(t, err, ErrExternalUnsupported)
	optIn.AllowPaidReads = true
	state, err := s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, optIn)
	require.NoError(t, err)
	require.True(t, state.Metered)
	verifyReservation := func(units int64) {
		t.Helper()
		var pending []models.ProviderUsageReservation
		require.NoError(t, s.db.NewSelect().Model(&pending).Where("workspace_id=?", a.WorkspaceID).Scan(ctx))
		require.Len(t, pending, 1)
		require.Equal(t, "pending", pending[0].State)
		require.Equal(t, "post_read", pending[0].Operation)
		require.Equal(t, units, pending[0].Units)
		require.Equal(t, units*5_000, pending[0].CostMicrousd)
	}
	pages, reads := 0, 0
	x.list = func() (platform.NativePostPage, map[string]platform.AnalyticsValues, error) {
		pages++
		verifyReservation(5)
		return platform.NativePostPage{Items: []platform.NativePostItem{historyItem("456", s.now().Add(-time.Hour))}}, map[string]platform.AnalyticsValues{"456": {"likes": 4}}, nil
	}
	x.read = func() (platform.AnalyticsValues, error) {
		reads++
		verifyReservation(1)
		return platform.AnalyticsValues{"likes": 8}, nil
	}
	require.NoError(t, s.syncExternal(ctx, a.ID))
	require.Equal(t, 1, pages)
	require.Zero(t, reads, "timeline already supplied these counters")

	forceRefresh := func() {
		_, err := s.db.ExecContext(ctx, "UPDATE analytics_external_posts SET next_sync_at=?", s.now())
		require.NoError(t, err)
		require.NoError(t, s.syncExternal(ctx, a.ID))
	}
	forceRefresh()
	require.Equal(t, 1, reads)
	forceRefresh()
	require.Equal(t, 1, reads, "an exhausted workspace budget must stop refresh")
	_, err = s.db.ExecContext(ctx, "UPDATE analytics_external_settings SET next_scan_at=?,retry_at=NULL", s.now())
	require.NoError(t, err)
	require.NoError(t, s.syncExternal(ctx, a.ID))
	require.Equal(t, 1, pages, "an exhausted workspace budget must stop discovery")
	var costs []int64
	require.NoError(t, s.db.NewRaw("SELECT cost_microusd FROM provider_usage_events ORDER BY cost_microusd").Scan(ctx, &costs))
	require.Equal(t, []int64{5_000, 25_000}, costs)
	var likes []int
	require.NoError(t, s.db.NewRaw("SELECT (metrics_json->>'likes')::int FROM analytics_external_snapshots ORDER BY 1").Scan(ctx, &likes))
	require.Equal(t, []int{4, 8}, likes)
	require.Zero(t, x.contentCalls, "external X must never fall back to unmetered analytics")
}

func TestExternalXStopsIfPolicyIsRemovedDuringSync(t *testing.T) {
	ctx := t.Context()
	s, a, _ := externalXFixture(t)
	meter := usage.NewService(s.db)
	require.NoError(t, meter.SetProviderCostPolicy(usage.NewXProviderCostPolicy(25_000, 15_000, 200_000)))
	s.SetUsage(meter)
	src, reason, err := s.externalSource(ctx, Actor{}, a.WorkspaceID, a.ID)
	require.NoError(t, err)
	require.Empty(t, reason)
	require.NoError(t, meter.SetProviderCostPolicy(usage.ProviderCostPolicy{}))
	_, err = src.adapter.(*externalXAdapter).listPage(ctx, "token", platform.NativePostRequest{AccountID: a.AccountID})
	var failure *platform.AnalyticsError
	require.ErrorAs(t, err, &failure)
	require.Equal(t, "provider_budget_exceeded", failure.Code)
	_, err = src.adapter.FetchContentAnalytics(ctx, "token", platform.ContentAnalyticsRequest{AccountID: a.AccountID, ExternalIDs: []string{"123"}})
	require.ErrorAs(t, err, &failure)
	require.Equal(t, "provider_budget_exceeded", failure.Code)
}

// X charges for answers with data, so an outage leaves the budget alone.
func TestExternalXOutageCostsNothing(t *testing.T) {
	ctx := t.Context()
	s, a, x := externalXFixture(t)
	meter := usage.NewService(s.db)
	require.NoError(t, meter.SetProviderCostPolicy(usage.NewXProviderCostPolicy(25_000, 15_000, 200_000)))
	s.SetUsage(meter)
	_, err := s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, ExternalAnalyticsChange{Enabled: true, Automatic: true, AllowPaidReads: true})
	require.NoError(t, err)
	attempts := 0
	x.list = func() (platform.NativePostPage, map[string]platform.AnalyticsValues, error) {
		attempts++
		return platform.NativePostPage{}, nil, fmt.Errorf("X timeline: %w", &platform.HTTPError{StatusCode: http.StatusServiceUnavailable})
	}
	for range 2 {
		require.NoError(t, s.syncExternal(ctx, a.ID))
		later := s.now().Add(2 * time.Hour)
		s.now = func() time.Time { return later }
	}
	require.Equal(t, 2, attempts)
	costs, err := meter.SnapshotProviderCosts(ctx, a.WorkspaceID, s.now())
	require.NoError(t, err)
	require.Zero(t, costs[0].CostMicrousd+costs[0].ReservedMicrousd)
}

func TestExternalXUnknownTimelineRetainsExposure(t *testing.T) {
	ctx := t.Context()
	s, a, x := externalXFixture(t)
	meter := usage.NewService(s.db)
	require.NoError(t, meter.SetProviderCostPolicy(usage.NewXProviderCostPolicy(25_000, 15_000, 200_000)))
	s.SetUsage(meter)
	_, err := s.ConfigureExternal(ctx, Actor{}, a.WorkspaceID, a.ID, ExternalAnalyticsChange{Enabled: true, Automatic: true, AllowPaidReads: true})
	require.NoError(t, err)
	attempts := 0
	x.list = func() (platform.NativePostPage, map[string]platform.AnalyticsValues, error) {
		attempts++
		return platform.NativePostPage{}, nil, context.DeadlineExceeded
	}
	require.NoError(t, s.syncExternal(ctx, a.ID))
	later := s.now().Add(2 * time.Hour)
	s.now = func() time.Time { return later }
	require.NoError(t, s.syncExternal(ctx, a.ID))
	require.Equal(t, 1, attempts, "an ambiguous read can already have been billed")
	var pending []models.ProviderUsageReservation
	require.NoError(t, s.db.NewSelect().Model(&pending).Scan(ctx))
	require.Len(t, pending, 1)
	require.Equal(t, "unknown", pending[0].State)
	require.EqualValues(t, 25_000, pending[0].CostMicrousd)
}
