package engagement

import (
	"context"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type switchGate struct{ enabled bool }

func (g *switchGate) IsEffectiveEnabled(context.Context, string, string) (bool, error) {
	return g.enabled, nil
}

type statementCounter struct{ count int }

func (c *statementCounter) BeforeQuery(ctx context.Context, _ *bun.QueryEvent) context.Context {
	c.count++
	return ctx
}
func (*statementCounter) AfterQuery(context.Context, *bun.QueryEvent) {}

func TestSweepStoresADisabledAccountOnceAndKeepsItsCursor(t *testing.T) {
	t.Parallel()
	s := admissionTestService(t)
	gate := &switchGate{}
	s.SetFeatureGate(gate)
	s.SetProvider("bluesky", &moderationProvider{})
	clock := time.Now().UTC().Truncate(time.Second)
	s.now = func() time.Time { return clock }
	insert := func(row any) {
		t.Helper()
		_, err := s.db.NewInsert().Model(row).Exec(t.Context())
		require.NoError(t, err)
	}
	_, err := s.db.NewUpdate().Model((*models.Rendition)(nil)).Set("external_id = 'remote-r'").Where("id = 'r'").Exec(t.Context())
	require.NoError(t, err)
	for _, id := range []string{"r2", "r3", "r4"} {
		insert(&models.Rendition{ID: id, PublicationID: "p", SocialAccountID: "a", Platform: "bluesky", TargetKey: id, ExternalID: "remote-" + id, Status: models.RenditionStatusPublished})
	}
	collected := clock.Add(-time.Hour)
	insert(&models.EngagementSyncState{ID: syncStateID("r"), WorkspaceID: "w", RenditionID: "r", SocialAccountID: "a", Platform: "bluesky", Status: "ok", Cursor: "resume-here", LastAttemptedAt: collected, LastSuccessAt: collected, CreatedAt: collected, UpdatedAt: collected})
	states := func() map[string]models.EngagementSyncState {
		t.Helper()
		var rows []models.EngagementSyncState
		require.NoError(t, s.db.NewSelect().Model(&rows).Scan(t.Context()))
		byRendition := make(map[string]models.EngagementSyncState, len(rows))
		for _, row := range rows {
			byRendition[row.RenditionID] = row
		}
		return byRendition
	}

	queued, err := s.refreshWorkspace(t.Context(), "w", false)
	require.NoError(t, err)
	require.Zero(t, queued)
	stored := states()
	require.Len(t, stored, 4)
	for id, state := range stored {
		require.Equal(t, "disabled", state.Status, id)
	}
	require.Equal(t, "resume-here", stored["r"].Cursor)
	require.WithinDuration(t, collected, stored["r"].LastSuccessAt, 0)

	// The next sweep finds nothing new, so its cost does not follow the number of posts.
	clock = clock.Add(sweepInterval)
	counter := &statementCounter{}
	s.db.AddQueryHook(counter)
	_, err = s.refreshWorkspace(t.Context(), "w", false)
	require.NoError(t, err)
	quiet := counter.count
	require.Equal(t, stored, states())
	for _, id := range []string{"r5", "r6", "r7", "r8", "r9"} {
		insert(&models.Rendition{ID: id, PublicationID: "p", SocialAccountID: "a", Platform: "bluesky", TargetKey: id, ExternalID: "remote-" + id, Status: models.RenditionStatusPublished})
	}
	counter.count = 0
	_, err = s.refreshWorkspace(t.Context(), "w", false)
	require.NoError(t, err)
	require.Equal(t, quiet+1, counter.count, "one write for five new posts")
	require.Len(t, states(), 9)

	gate.enabled = true
	queued, err = s.refreshWorkspace(t.Context(), "w", false)
	require.NoError(t, err)
	require.Equal(t, 9, queued)
}
