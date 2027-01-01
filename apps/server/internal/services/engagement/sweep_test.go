package engagement

import (
	"context"
	"testing"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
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
	platformtest.Add(&s.Adapters, "bluesky", &moderationProvider{})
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

	queued, err := s.refreshWorkspace(t.Context(), Actor{}, "w", false)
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
	_, err = s.refreshWorkspace(t.Context(), Actor{}, "w", false)
	require.NoError(t, err)
	quiet := counter.count
	require.Equal(t, stored, states())
	for _, id := range []string{"r5", "r6", "r7", "r8", "r9"} {
		insert(&models.Rendition{ID: id, PublicationID: "p", SocialAccountID: "a", Platform: "bluesky", TargetKey: id, ExternalID: "remote-" + id, Status: models.RenditionStatusPublished})
	}
	counter.count = 0
	_, err = s.refreshWorkspace(t.Context(), Actor{}, "w", false)
	require.NoError(t, err)
	require.Equal(t, quiet+1, counter.count, "one write for five new posts")
	require.Len(t, states(), 9)

	gate.enabled = true
	queued, err = s.refreshWorkspace(t.Context(), Actor{}, "w", false)
	require.NoError(t, err)
	require.Equal(t, 9, queued)
}

type selectiveGate struct{ enabled map[string]bool }

func (g *selectiveGate) IsEffectiveEnabled(_ context.Context, accountID, _ string) (bool, error) {
	return g.enabled[accountID], nil
}

func TestRefreshWorkspaceContinuesPastSinglePostOrAccountError(t *testing.T) {
	t.Parallel()
	s := admissionTestService(t)
	clock := time.Date(2026, 10, 1, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return clock }
	s.SetFeatureGate(&selectiveGate{enabled: map[string]bool{"a": true, "a2": true, "a-disabled": false}})
	platformtest.Add(&s.Adapters, "bluesky", struct {
		*moderationProvider
		platform.AccountActivityAdapter
	}{&moderationProvider{}, &activityProvider{pages: map[string]platform.AccountActivityPage{"": {}}}})

	for _, row := range []any{
		&models.SocialAccount{ID: "a2", WorkspaceID: "w", Platform: "bluesky", AccountID: "remote-2", Slug: "remote-2", AccessTokenEnc: []byte("token"), IsActive: true},
		&models.SocialAccount{ID: "a-disabled", WorkspaceID: "w", Platform: "bluesky", AccountID: "remote-3", Slug: "remote-3", AccessTokenEnc: []byte("token"), IsActive: true},
		&models.Rendition{ID: "r2", PublicationID: "p", SocialAccountID: "a2", Platform: "bluesky", TargetKey: "r2", ExternalID: "remote-r2", Status: models.RenditionStatusPublished},
		&models.Rendition{ID: "r3", PublicationID: "p", SocialAccountID: "a-disabled", Platform: "bluesky", TargetKey: "r3", ExternalID: "remote-r3", Status: models.RenditionStatusPublished},
	} {
		_, err := s.db.NewInsert().Model(row).Exec(t.Context())
		require.NoError(t, err)
	}
	_, err := s.db.NewUpdate().Model((*models.Rendition)(nil)).Set("external_id = 'remote-r'").Where("id = 'r'").Exec(t.Context())
	require.NoError(t, err)

	_, err = s.db.ExecContext(t.Context(), `
		CREATE FUNCTION fail_selected_engagement_jobs() RETURNS trigger AS $$
		BEGIN
			IF NEW.payload::text LIKE '%"r"%' OR NEW.payload::text LIKE '%"a"%' THEN
				RAISE EXCEPTION 'simulated enqueue failure';
			END IF;
			RETURN NEW;
		END;
		$$ LANGUAGE plpgsql;
		CREATE TRIGGER fail_selected_engagement_jobs_trg
			BEFORE INSERT ON jobs
			FOR EACH ROW EXECUTE FUNCTION fail_selected_engagement_jobs();
	`)
	require.NoError(t, err)

	queued, err := s.refreshWorkspace(t.Context(), Actor{}, "w", false)
	require.ErrorContains(t, err, "simulated enqueue failure")
	require.Equal(t, 2, queued, "failing one post and one account must still queue the healthy post and healthy account activity")

	var jobs []models.Job
	require.NoError(t, s.db.NewSelect().Model(&jobs).Where("type IN (?, ?)", JobTypeEngagementSync, jobregistry.TypeEngagementAccountSync).Order("type ASC").Scan(t.Context()))
	require.Len(t, jobs, 2)
	payloads := make([]string, 0, len(jobs))
	for _, job := range jobs {
		payloads = append(payloads, job.Payload)
	}
	require.Contains(t, payloads[0]+payloads[1], `"r2"`)
	require.Contains(t, payloads[0]+payloads[1], `"a2"`)

	var disabledState models.EngagementSyncState
	require.NoError(t, s.db.NewSelect().Model(&disabledState).Where("rendition_id = 'r3'").Scan(t.Context()))
	require.Equal(t, "disabled", disabledState.Status, "batch state updates must still run after an earlier post fails")
}
