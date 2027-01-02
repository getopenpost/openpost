package engagement

import (
	"context"
	"fmt"
	"slices"
	"strconv"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/stretchr/testify/require"
)

type xRead struct {
	posts   []string
	request platform.IncrementalCommentRequest
}

type xProvider struct {
	moderationProvider
	reads []xRead
	pages []platform.IncrementalCommentPage
	err   error
}

func (p *xProvider) ListCommentPage(_ context.Context, _, _ string, posts []string, request platform.IncrementalCommentRequest) (platform.IncrementalCommentPage, error) {
	p.reads = append(p.reads, xRead{posts, request})
	if p.err != nil || len(p.pages) == 0 {
		return platform.IncrementalCommentPage{}, p.err
	}
	page := p.pages[0]
	p.pages = p.pages[1:]
	return page, nil
}

// xPostID is the ID X gives a post of that moment.
func xPostID(at time.Time) string { return strconv.FormatInt((at.UnixMilli()-1288834974657)<<22, 10) }

// xInbox has an X account with one post for each age, and the clock at the
// start of a UTC day on which the older posts have no turn first.
func xInbox(t *testing.T, provider *xProvider, ages ...time.Duration) (*Service, []string) {
	t.Helper()
	s := admissionTestService(t)
	s.tokenSource = moderationTokens{}
	platformtest.Add(&s.Adapters, "x", provider)
	now := time.Now().UTC().Truncate(24 * time.Hour)
	s.now = func() time.Time { return now }
	for _, statement := range []string{"DELETE FROM engagement_items", "DELETE FROM renditions", "DELETE FROM publications", "UPDATE social_accounts SET platform = 'x'"} {
		_, err := s.db.ExecContext(t.Context(), statement)
		require.NoError(t, err)
	}
	ids := make([]string, 0, len(ages))
	for index, age := range ages {
		id, at := fmt.Sprintf("post-%02d", index), now.Add(-age)
		ids = append(ids, xPostID(at))
		for _, row := range []any{
			&models.Publication{ID: id, WorkspaceID: "w", CreatedByID: "u", Status: models.PublicationStatusPublished, ActualRunAt: at},
			&models.Rendition{ID: id, PublicationID: id, SocialAccountID: "a", Platform: "x", TargetKey: "x", Status: models.RenditionStatusPublished, ExternalID: xPostID(at)},
		} {
			_, err := s.db.NewInsert().Model(row).Exec(t.Context())
			require.NoError(t, err)
		}
	}
	return s, ids
}

// collectX runs the sweep's part for X and returns how many reads it caused.
func collectX(t *testing.T, s *Service, force bool) int {
	t.Helper()
	_, err := s.RefreshWorkspace(t.Context(), Actor{UserID: "u"}, "w", force)
	require.NoError(t, err)
	var jobs []models.Job
	require.NoError(t, s.db.NewSelect().Model(&jobs).Where("type = ? AND status = 'pending'", JobTypeEngagementSync).Scan(t.Context()))
	for _, job := range jobs {
		require.NoError(t, s.HandleJob(t.Context(), job.Type, job.Payload))
		_, err := s.db.NewUpdate().Model((*models.Job)(nil)).Set("status = 'completed'").Where("id = ?", job.ID).Exec(t.Context())
		require.NoError(t, err)
	}
	return len(jobs)
}

func TestXReadsNewestPostsTogetherThroughTheDay(t *testing.T) {
	t.Parallel()
	provider := &xProvider{}
	ages := make([]time.Duration, 20)
	for index := range ages {
		ages[index] = time.Duration(index+1) * 6 * time.Hour
	}
	s, ids := xInbox(t, provider, ages...)
	start := s.now()

	require.Equal(t, 1, collectX(t, s, false))
	require.Equal(t, ids[:12], provider.reads[0].posts, "the twelve newest posts share one read")
	require.Equal(t, ids[11], provider.reads[0].request.SinceID, "nothing answers a post before the post itself")
	require.Zero(t, collectX(t, s, false), "the next read waits for its turn")

	for s.now().Before(start.Add(24*time.Hour - 10*time.Minute)) {
		s.after(10 * time.Minute)
		collectX(t, s, false)
	}
	require.Len(t, provider.reads, 12, "the daily allowance is kept")
	var older []string
	for _, read := range provider.reads {
		if read.posts[0] != ids[0] {
			older = append(older, read.posts...)
		}
	}
	slices.Sort(older)
	require.Subset(t, older, ids[12:], "older posts get a turn too")

	var budget models.XEngagementReadBudget
	require.NoError(t, s.db.NewSelect().Model(&budget).Scan(t.Context()))
	require.True(t, budget.LastReadAt.After(start.Add(18*time.Hour)), "reads are spread over the day, last one at %s", budget.LastReadAt)
}

func TestXRepliesReachTheirPostAcrossPages(t *testing.T) {
	t.Parallel()
	provider := &xProvider{}
	s, ids := xInbox(t, provider, time.Hour, 2*time.Hour)
	reply := func(id, post string) platform.Comment {
		return platform.Comment{ID: id, ConversationID: post, AuthorID: "7", AuthorName: "Clara Nunes", Text: "Is it food safe?", CreatedAt: "2026-12-01T10:00:00Z"}
	}
	high := xPostID(s.now())
	provider.pages = []platform.IncrementalCommentPage{
		{Comments: []platform.Comment{reply("901", ids[0])}, NextToken: "more", HighestID: high},
		{Comments: []platform.Comment{reply("900", ids[1])}, HighestID: "900"},
	}
	collectX(t, s, true)
	collectX(t, s, true)
	collectX(t, s, true)
	require.Equal(t, "more", provider.reads[1].request.NextToken)
	require.Equal(t, provider.reads[0].posts, provider.reads[1].posts)
	require.Equal(t, provider.reads[0].request.SinceID, provider.reads[1].request.SinceID)
	require.Equal(t, platform.IncrementalCommentRequest{SinceID: high, Limit: xCommentPageSize}, provider.reads[2].request, "a finished read moves the mark")
	var items []models.EngagementItem
	require.NoError(t, s.db.NewSelect().Model(&items).Order("remote_id").Scan(t.Context()))
	require.Len(t, items, 2)
	require.Equal(t, []string{"post-01", "post-00"}, []string{items[0].RenditionID, items[1].RenditionID})
}

func TestXAllowanceIsNoCollectionIssue(t *testing.T) {
	t.Parallel()
	provider := &xProvider{}
	s, _ := xInbox(t, provider, time.Hour)
	s.SetXDailyReadBudget(1)
	read := s.now()
	collectX(t, s, true)
	s.after(time.Hour)
	require.Zero(t, collectX(t, s, true), "the allowance is used")

	states, err := s.ListEngagementSyncStates(t.Context(), Actor{UserID: "u"}, "w")
	require.NoError(t, err)
	require.Len(t, states, 2)
	for _, state := range states {
		require.Equal(t, "ok", state.Status)
	}
	require.Equal(t, "replies", states[1].Feed)
	require.WithinDuration(t, read, states[1].LastSuccessAt, 0)
	require.WithinDuration(t, read.Add(24*time.Hour), states[1].NextSyncAt, 0)
}

func TestXFailureStartsTheReadAgain(t *testing.T) {
	t.Parallel()
	provider := &xProvider{pages: []platform.IncrementalCommentPage{{NextToken: "more"}}}
	s, ids := xInbox(t, provider, time.Hour)
	collectX(t, s, true)
	provider.err = &platform.HTTPError{StatusCode: 503}
	collectX(t, s, true)
	provider.err = nil
	s.after(time.Hour)
	collectX(t, s, true)
	require.Len(t, provider.reads, 3)
	require.Equal(t, platform.IncrementalCommentRequest{SinceID: ids[0], Limit: xCommentPageSize}, provider.reads[2].request)
}

func TestOnlyProblemsSomeoneCanSolveAreListed(t *testing.T) {
	t.Parallel()
	for _, tt := range []struct {
		name    string
		state   models.EngagementAccountSyncState
		message string
		listed  bool
	}{
		{"missing permission", models.EngagementAccountSyncState{Status: "permission_required", ErrorMessage: "insufficient scope"}, "Reconnect Mastodon to see mentions.", true},
		{"refilling allowance", models.EngagementAccountSyncState{Status: "budget_exhausted"}, "", false},
		{"short outage", models.EngagementAccountSyncState{Status: "temporarily_unavailable", LastSuccessAt: time.Now().Add(-time.Hour)}, "", false},
		{"long outage", models.EngagementAccountSyncState{Status: "temporarily_unavailable", LastSuccessAt: time.Now().Add(-25 * time.Hour), ErrorMessage: "Mastodon is not answering."}, "Mastodon is not answering.", true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			s := admissionTestService(t)
			tt.state.WorkspaceID, tt.state.SocialAccountID, tt.state.Platform, tt.state.Feed = "w", "a", "mastodon", "mentions"
			_, err := s.db.NewInsert().Model(&tt.state).Exec(t.Context())
			require.NoError(t, err)
			states, err := s.ListEngagementSyncStates(t.Context(), Actor{UserID: "u"}, "w")
			require.NoError(t, err)
			if !tt.listed {
				require.Empty(t, states)
				return
			}
			require.Len(t, states, 1)
			require.Equal(t, tt.message, states[0].ErrorMessage)
		})
	}
}
