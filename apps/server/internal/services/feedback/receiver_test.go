package feedback

import (
	"context"
	"testing"

	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

type testReceiver struct{ calls int }

func (r *testReceiver) Deliver(_ context.Context, _ Report) error { r.calls++; return nil }

func TestReceiverStoresOnlySanitizedVoluntaryFeedback(t *testing.T) {
	db := testdb.New(t)
	ctx := t.Context()
	destination := &testReceiver{}
	cfg := Config{Hosted: true, Enabled: true, Recipient: "Team"}
	s := NewService(db, cfg, destination)
	report := RelayReport{Category: "bug", Message: "Can't post. Bearer abcsecret Please email me@example.org", AppVersion: "9.2.1", Diagnostics: &Diagnostics{}}
	require.NoError(t, s.Receive(ctx, report))
	require.NoError(t, s.Receive(ctx, report))
	require.Equal(t, 2, destination.calls)
	cfg.Hosted = false
	require.Error(t, NewService(db, cfg, destination).Receive(ctx, report))
	require.Error(t, s.Receive(ctx, RelayReport{Category: "bogus"}))
	var count int
	var stored string
	require.NoError(t, db.NewRaw(`SELECT count(*),json_agg(i)::text FROM owner_issues i WHERE source='feedback' AND user_id IS NULL`).Scan(ctx, &count, &stored))
	require.Equal(t, 1, count)
	require.Contains(t, stored, "Can't post")
	require.Contains(t, stored, "me@example.org")
	require.NotContains(t, stored, "abcsecret")
	require.NotContains(t, stored, "diagnostics")
}
