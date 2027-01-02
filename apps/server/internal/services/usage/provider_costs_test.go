package usage

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func newProviderCostTestService(t *testing.T) (*Service, *bun.DB) {
	t.Helper()
	db := testdb.NewNoFK(t)
	_, err := db.NewInsert().Model(&models.Organization{
		ID:   "org-1",
		Name: "Organization",
	}).Exec(t.Context())
	require.NoError(t, err)
	for _, workspace := range []models.Workspace{
		{ID: "ws-1", OrganizationID: "org-1", Name: "One"},
		{ID: "ws-2", OrganizationID: "org-1", Name: "Two"},
	} {
		_, err = db.NewInsert().Model(&workspace).Exec(t.Context())
		require.NoError(t, err)
	}
	t.Cleanup(func() {
		require.NoError(t, db.Close())
	})
	return NewService(db), db
}

func xProviderCostInput(key string, at time.Time) ProviderCostEventInput {
	return ProviderCostEventInput{
		WorkspaceID:  "ws-1",
		Provider:     ProviderX,
		Operation:    XOperationPostCreate,
		OperationKey: key,
		Units:        1,
		OccurredAt:   at,
	}
}

func enableProviderCostPolicy(t *testing.T, service *Service, budget int64) {
	t.Helper()
	require.NoError(t, service.SetProviderCostPolicy(NewXProviderCostPolicy(budget, 15_000, 200_000)))
}

func TestRecordProviderCostRollsBackWhenBudgetWouldBeExceeded(t *testing.T) {
	t.Parallel()
	service, db := newProviderCostTestService(t)
	enableProviderCostPolicy(t, service, 15_000)
	at := time.Date(2026, time.July, 10, 12, 0, 0, 0, time.UTC)
	_, err := service.RecordProviderCost(t.Context(), xProviderCostInput("within-budget", at))
	require.NoError(t, err)

	_, err = service.RecordProviderCost(t.Context(), xProviderCostInput("over-budget", at))

	require.ErrorIs(t, err, ErrProviderCostBudgetExceeded)
	eventCount, err := db.NewSelect().Model((*models.ProviderUsageEvent)(nil)).Count(t.Context())
	require.NoError(t, err)
	require.EqualValues(t, 1, eventCount)
	summary, err := service.SnapshotProviderCosts(t.Context(), "ws-1", at)
	require.NoError(t, err)
	require.Equal(t, int64(15_000), summary[0].CostMicrousd)
}

// A request that costs several things holds all of them or none, and what it
// really cost is recorded whatever is left.
func TestAProviderRequestIsHeldAndSettledAsAWhole(t *testing.T) {
	t.Parallel()
	service, db := newProviderCostTestService(t)
	// Two posts, two files and a profile cost 30,000.
	enableProviderCostPolicy(t, service, 30_000)
	at := time.Date(2026, time.July, 10, 12, 0, 0, 0, time.UTC)
	request := func(key string) ProviderCostRequest {
		return ProviderCostRequest{WorkspaceID: "ws-1", Provider: ProviderX, Key: key, OccurredAt: at, Most: []ProviderCostLine{
			{Operation: XOperationPostRead, Units: 2}, {Operation: XOperationMediaRead, Units: 2}, {Operation: XOperationUserRead, Units: 1},
		}}
	}
	summary := func() ProviderCostSummary {
		t.Helper()
		// Counting again from the events must give the same month.
		before, err := service.SnapshotProviderCosts(t.Context(), "ws-1", at)
		require.NoError(t, err)
		require.NoError(t, service.ReconcileProviderCosts(t.Context(), at))
		after, err := service.SnapshotProviderCosts(t.Context(), "ws-1", at)
		require.NoError(t, err)
		require.Equal(t, before[0].CostMicrousd, after[0].CostMicrousd)
		require.Equal(t, before[0].ReservedMicrousd, after[0].ReservedMicrousd)
		return after[0]
	}
	first := request("first")
	require.NoError(t, service.ReserveProviderRequest(t.Context(), first))
	require.EqualValues(t, 30_000, summary().ReservedMicrousd)
	require.ErrorIs(t, service.ReserveProviderRequest(t.Context(), request("second")), ErrProviderCostBudgetExceeded)
	held, err := db.NewSelect().Model((*models.ProviderUsageReservation)(nil)).Count(t.Context())
	require.NoError(t, err)
	require.EqualValues(t, 3, held, "a refused request holds nothing")

	// The provider charged more files than announced. Settling twice changes nothing.
	charged := []ProviderCostLine{{Operation: XOperationPostRead, Units: 2}, {Operation: XOperationMediaRead, Units: 5}, {Operation: XOperationUserRead}}
	require.NoError(t, service.SettleProviderRequest(t.Context(), first, charged))
	require.NoError(t, service.SettleProviderRequest(t.Context(), first, charged))
	require.EqualValues(t, 35_000, summary().CostMicrousd)
	require.Zero(t, summary().ReservedMicrousd)

	enableProviderCostPolicy(t, service, 75_000)
	small := request("small")
	small.Most, small.Leads = small.Most[:1], []ProviderCostLine{{Operation: XOperationPostRead, Units: 9}}
	require.ErrorIs(t, service.ReserveProviderRequest(t.Context(), small), ErrProviderCostBudgetExceeded, "what it leads to costs 45,000 and 40,000 are left")
	small.Leads[0].Units = 8
	require.NoError(t, service.ReserveProviderRequest(t.Context(), small))
	require.NoError(t, service.MarkProviderRequestUnknown(t.Context(), small))
	require.EqualValues(t, 10_000, summary().ReservedMicrousd, "only the request itself is held, and it stays so")
}
