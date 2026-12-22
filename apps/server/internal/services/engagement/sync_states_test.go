package engagement

import (
	"errors"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

// A listed problem must be one collection can still fix. Nothing retries these
// posts, so a problem recorded earlier would stay in the Inbox forever.
func TestCollectionProblemsCoverOnlyPostsStillCollected(t *testing.T) {
	t.Parallel()
	for _, tt := range []struct {
		name    string
		profile string
		age     time.Duration
		active  bool
		listed  bool
	}{
		{"recent post", models.ContentProfileShortText, 48 * time.Hour, true, true},
		{"disconnected account", models.ContentProfileShortText, 48 * time.Hour, false, false},
		{"post past the collection window", models.ContentProfileShortText, 91 * 24 * time.Hour, true, false},
		{"live Story", models.ContentProfileStory, 23 * time.Hour, true, true},
		{"expired Story", models.ContentProfileStory, 25 * time.Hour, true, false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			s := admissionTestService(t)
			s.SetProvider("bluesky", &moderationProvider{})
			ctx, actor := t.Context(), Actor{UserID: "u"}
			for _, change := range []struct {
				query string
				args  []any
			}{
				{"UPDATE publications SET actual_run_at = ? WHERE id = 'p'", []any{s.now().Add(-tt.age)}},
				{"UPDATE renditions SET external_id = 'remote-post', profile = ? WHERE id = 'r'", []any{tt.profile}},
				{"UPDATE social_accounts SET is_active = ? WHERE id = 'a'", []any{tt.active}},
			} {
				_, err := s.db.ExecContext(ctx, change.query, change.args...)
				require.NoError(t, err)
			}
			for _, row := range []any{
				&models.EngagementSyncState{ID: "s", WorkspaceID: "w", RenditionID: "r", SocialAccountID: "a", Platform: "bluesky", Status: "failed"},
				&models.EngagementAccountSyncState{WorkspaceID: "w", SocialAccountID: "a", Platform: "bluesky", Feed: "mentions", Status: "permission_required"},
			} {
				_, err := s.db.NewInsert().Model(row).Exec(ctx)
				require.NoError(t, err)
			}

			states, err := s.ListEngagementSyncStates(ctx, actor, "w")
			require.NoError(t, err)
			feeds := make([]string, 0, len(states))
			for _, state := range states {
				feeds = append(feeds, state.Feed)
			}
			want := []string{}
			if tt.listed {
				want = append(want, "comments")
			}
			if tt.active {
				want = append(want, "mentions")
			}
			require.Equal(t, want, feeds)

			queued, err := s.RefreshWorkspace(ctx, actor, "w", true)
			require.NoError(t, err)
			require.Equal(t, tt.listed, queued > 0, "listed problems and collection must cover the same posts")
		})
	}
}

func TestPlatformRefusalOfOnePostDoesNotAskToReconnect(t *testing.T) {
	t.Parallel()
	for _, tt := range []struct {
		code, want string
	}{{"platform_api_error", "failed"}, {"insufficient_permissions", "permission_required"}, {"", "permission_required"}} {
		refused := errors.Join(errors.New("refused"), &platform.HTTPError{StatusCode: 403, Code: tt.code})
		status, code, _, _ := classifyEngagementReadError(refused)
		require.Equal(t, tt.want, status, tt.code)
		if tt.code != "" {
			require.Equal(t, tt.code, code)
		}
	}
}
