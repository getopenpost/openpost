package trackedlinks

import (
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

func TestReportEndsAtWorkspaceTodayAfterTimezoneChange(t *testing.T) {
	t.Parallel()
	svc, db, _ := newTestService(t, sharedConfig())
	ctx := t.Context()
	links, err := svc.Create(ctx, "ws-1", "user-1", "report", []TrackedLinkInput{{Destination: "https://example.com"}})
	require.NoError(t, err)
	id := links[0].ID
	exec := func(query string, args ...any) {
		t.Helper()
		_, err := db.ExecContext(ctx, query, args...)
		require.NoError(t, err)
	}
	_, err = db.NewInsert().Model(&models.Publication{ID: "post", WorkspaceID: "ws-1", CreatedByID: "user-1", Status: "published", MetadataJSON: "{}", ReleasePlanJSON: "{}"}).Exec(ctx)
	require.NoError(t, err)
	exec(`INSERT INTO tracked_link_placements (link_id,publication_id,rendition_id,account_id,platform,revision,published_at)
		VALUES (?, 'post', 'r', 'a', 'x', 1, now() - interval '1 day')`, id)

	// A stored calendar day can be tomorrow after moving across the date line.
	exec("UPDATE workspaces SET timezone='Pacific/Kiritimati' WHERE id='ws-1'")
	exec(`INSERT INTO tracked_link_events (link_id,dimensions,partial) VALUES (?, '{"campaign":"east"}', true)`, id)
	require.NoError(t, Rollup(ctx, db))
	exec("UPDATE workspaces SET timezone='Pacific/Honolulu' WHERE id='ws-1'")
	exec(`INSERT INTO tracked_link_events (link_id,dimensions) VALUES (?, '{"campaign":"west"}')`, id)
	require.NoError(t, Rollup(ctx, db))
	require.NoError(t, Rollup(ctx, db))

	report, err := Report(ctx, db, ReportFilter{WorkspaceID: "ws-1", LinkID: id, Days: 30})
	require.NoError(t, err)
	require.EqualValues(t, 1, report.Daily[29].Clicks)
	require.EqualValues(t, 1, report.Clicks)
	require.EqualValues(t, 1, report.Placements[0].Clicks)
	require.EqualValues(t, 1, report.Links[0].Clicks)
	require.False(t, report.Partial)
	require.NotContains(t, report.Breakdowns, LinkBreakdown{"campaign", "east", 1})

	// A pending click before delivery cannot affect the post's report.
	exec(`INSERT INTO tracked_link_events (link_id,occurred_at,dimensions)
		VALUES (?, now() - interval '2 days', '{}')`, id)
	post, err := Report(ctx, db, ReportFilter{WorkspaceID: "ws-1", PublicationID: "post", Days: 30})
	require.NoError(t, err)
	require.False(t, post.Partial)
	require.EqualValues(t, 1, post.Clicks)
	require.Contains(t, post.Breakdowns, LinkBreakdown{"link", id, 1})
}

func TestReportIgnoresPendingClicksOutsideWindow(t *testing.T) {
	t.Parallel()
	svc, db, _ := newTestService(t, sharedConfig())
	ctx := t.Context()
	links, err := svc.Create(ctx, "ws-1", "user-1", "report", []TrackedLinkInput{{Destination: "https://example.com"}})
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO tracked_link_events (link_id,occurred_at,dimensions)
		VALUES (?, now() - interval '7 days', '{}')`, links[0].ID)
	require.NoError(t, err)
	f := ReportFilter{WorkspaceID: "ws-1", LinkID: links[0].ID, Days: 7}
	report, err := Report(ctx, db, f)
	require.NoError(t, err)
	require.False(t, report.Partial)
	f.Days = 30
	report, err = Report(ctx, db, f)
	require.NoError(t, err)
	require.True(t, report.Partial)
}
