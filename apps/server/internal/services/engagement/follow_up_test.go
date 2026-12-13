package engagement

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

func TestFollowUpFlagIsDurableAndIndependentOfReadAndArchive(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	actor := Actor{UserID: "u"}
	for _, row := range []any{
		&models.EngagementItem{ID: "praise", WorkspaceID: "w", SocialAccountID: "a", Platform: "bluesky", RemoteID: "praise", Body: "Love it", LastSeenAt: time.Now().UTC()},
		&models.Workspace{ID: "elsewhere", Name: "Other", OrganizationID: "o"},
		&models.EngagementItem{ID: "foreign", WorkspaceID: "elsewhere", SocialAccountID: "a", Platform: "bluesky", RemoteID: "foreign", Body: "question", LastSeenAt: time.Now().UTC()},
	} {
		_, err := s.db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}
	followUps := func(archived bool) []string {
		t.Helper()
		page, err := s.ListEngagement(ctx, actor, Query{WorkspaceID: "w", FollowUpOnly: true, Archived: archived, Limit: 50})
		require.NoError(t, err)
		ids := make([]string, len(page.Items))
		for i, item := range page.Items {
			require.False(t, item.FollowUpAt.IsZero())
			ids[i] = item.ID
		}
		return ids
	}
	on, off, yes := true, false, true

	// Flag Marta's question while reading it; the foreign id is ignored.
	require.NoError(t, s.SetEngagementState(ctx, actor, "w", []string{"c", "foreign"}, StateChange{Read: &yes, FollowUp: &on}))
	require.Equal(t, []string{"c"}, followUps(false))
	var foreign models.EngagementItem
	require.NoError(t, s.db.NewSelect().Model(&foreign).Where("id = 'foreign'").Scan(ctx))
	require.True(t, foreign.FollowUpAt.IsZero())
	require.True(t, foreign.ReadAt.IsZero())

	// Read and archive changes keep the flag; the archive filter still applies.
	require.NoError(t, s.SetEngagementState(ctx, actor, "w", []string{"c"}, StateChange{Read: &off}))
	require.NoError(t, s.SetEngagementState(ctx, actor, "w", []string{"c"}, StateChange{Archived: &yes}))
	require.Empty(t, followUps(false))
	require.Equal(t, []string{"c"}, followUps(true))
	require.NoError(t, s.SetEngagementState(ctx, actor, "w", []string{"c"}, StateChange{Archived: &off}))

	// Bulk read under the follow-up filter touches only flagged items.
	count, err := s.MarkAllRead(ctx, actor, Query{WorkspaceID: "w", FollowUpOnly: true})
	require.NoError(t, err)
	require.Equal(t, 1, count)
	unread, err := s.ListEngagement(ctx, actor, Query{WorkspaceID: "w", UnreadOnly: true, Limit: 50})
	require.NoError(t, err)
	require.Len(t, unread.Items, 1)
	require.Equal(t, "praise", unread.Items[0].ID)

	// Clearing the flag keeps read state and empties the view.
	require.NoError(t, s.SetEngagementState(ctx, actor, "w", []string{"c"}, StateChange{FollowUp: &off}))
	require.Empty(t, followUps(false))
	detail, err := s.GetEngagement(ctx, actor, "w", "c")
	require.NoError(t, err)
	require.False(t, detail.Item.ReadAt.IsZero())
	require.True(t, detail.Item.ArchivedAt.IsZero())
}
