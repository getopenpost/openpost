package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	analyticsservice "github.com/openpost/backend/internal/services/analytics"
	engagementservice "github.com/openpost/backend/internal/services/engagement"
	"github.com/openpost/backend/internal/services/entitlements"
	messagingservice "github.com/openpost/backend/internal/services/messaging"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func newTodayServer(t *testing.T, role string, now time.Time) *workspaceTestServer {
	t.Helper()
	srv := newWorkspaceTestServer(t, entitlements.NewSelfHostedService())
	seedWorkspaceUserAndMember(t, srv.db, "user-1", "user@example.com", role)
	_, err := srv.db.NewUpdate().Model((*models.Workspace)(nil)).Set("timezone = ?", "America/New_York").Where("id = ?", "ws-1").Exec(t.Context())
	require.NoError(t, err)
	handler := NewTodayHandler(srv.db, testAuthenticator{}, NewPublicationHandler(srv.db, testAuthenticator{}, nil),
		analyticsservice.NewService(srv.db, nil), engagementservice.NewService(srv.db, nil, nil), messagingservice.NewService(srv.db, nil, nil))
	handler.now = func() time.Time { return now }
	handler.RegisterRoutes(srv.api)
	return srv
}

func readToday(t *testing.T, srv *workspaceTestServer) Today {
	t.Helper()
	response := srv.getJSON(t, "/api/v1/today?workspace_id=ws-1", "web-token")
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	var body Today
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &body))
	return body
}

func seedTodayPost(t *testing.T, srv *workspaceTestServer, publication models.Publication) {
	t.Helper()
	publication.WorkspaceID, publication.CreatedByID = "ws-1", "user-1"
	publication.ContentProfile, publication.SourceText = models.ContentProfileShortText, publication.ID
	publication.CreatedAt, publication.UpdatedAt = time.Now(), time.Now()
	_, err := srv.db.NewInsert().Model(&publication).Exec(t.Context())
	require.NoError(t, err)
}

func postIDs(posts []PublicationResponse) []string {
	ids := make([]string, 0, len(posts))
	for _, post := range posts {
		ids = append(ids, post.ID)
	}
	return ids
}

func TestTodayPlacesPostsOnTheWorkspacesOwnDays(t *testing.T) {
	t.Parallel()
	// Tuesday 2 January 2029, 13:00 in New York, five hours behind UTC.
	now := time.Date(2029, 1, 2, 18, 0, 0, 0, time.UTC)
	srv := newTodayServer(t, models.WorkspaceRoleAdmin, now)
	published, scheduled, failed := models.PublicationStatusPublished, models.PublicationStatusScheduled, models.PublicationStatusFailed
	at := func(day, hour int) time.Time { return time.Date(2029, 1, day, hour, 0, 0, 0, time.UTC) }
	seedTodayPost(t, srv, models.Publication{ID: "last-night", Status: published, ActualRunAt: at(2, 4), ScheduledAt: at(2, 4)})
	seedTodayPost(t, srv, models.Publication{ID: "sent", Status: published, ActualRunAt: at(2, 15), ScheduledAt: at(2, 14)})
	seedTodayPost(t, srv, models.Publication{ID: "broken", Status: failed, ScheduledAt: at(2, 16)})
	seedTodayPost(t, srv, models.Publication{ID: "tonight", Status: scheduled, ScheduledAt: at(3, 4)})
	seedTodayPost(t, srv, models.Publication{ID: "tomorrow", Status: scheduled, ScheduledAt: at(3, 13)})
	seedTodayPost(t, srv, models.Publication{ID: "later", Status: scheduled, ScheduledAt: at(4, 13)})
	seedTodayPost(t, srv, models.Publication{ID: "loose", Status: models.PublicationStatusDraft})
	seedTodayPost(t, srv, models.Publication{ID: "dismissed", Status: failed, ScheduledAt: at(1, 16), FailureDismissedAt: at(1, 17)})

	body := readToday(t, srv)
	require.Equal(t, "America/New_York", body.Timezone)
	require.Len(t, body.Days, 2)
	require.Equal(t, "2029-01-02", body.Days[0].Date)
	require.Equal(t, "2029-01-02T05:00:00Z", body.Days[0].StartsAt)
	require.Equal(t, []string{"sent", "broken", "tonight"}, postIDs(body.Days[0].Posts))
	require.Equal(t, []string{"tomorrow"}, postIDs(body.Days[1].Posts))
	require.Equal(t, []FreePostingTime{{At: "2029-01-02T23:00:00Z", Date: "2029-01-02", Time: "18:00"}}, body.Days[0].FreeTimes, "only the suggested time still ahead")
	require.Equal(t, []string{"broken"}, postIDs(body.Failed.Posts))
	require.Equal(t, 1, body.Failed.Total)
	require.Equal(t, []string{"loose"}, postIDs(*body.Drafts))
	require.EqualValues(t, 2, body.Week.Sent.Value)
	require.Equal(t, []int64{0, 0, 0, 0, 0, 1, 1}, body.Week.Sent.Daily)
	require.EqualValues(t, 0, *body.Week.Sent.Previous)
}

func TestTodayListsConversationsWithoutAnAnswer(t *testing.T) {
	t.Parallel()
	now := time.Now().UTC().Truncate(time.Second)
	for role, sees := range map[string]bool{models.WorkspaceRoleEditor: true, models.WorkspaceRoleViewer: false} {
		srv := newTodayServer(t, role, now)
		_, err := srv.db.NewInsert().Model(&models.SocialAccount{ID: "acc-1", WorkspaceID: "ws-1", Platform: "instagram", AccountID: "1", IsActive: true, AccessTokenEnc: []byte("token"), CreatedAt: now}).Exec(t.Context())
		require.NoError(t, err)
		seed := func(id string, hoursAgo int, conversation models.Conversation, directions ...string) {
			conversation.ID, conversation.WorkspaceID, conversation.SocialAccountID, conversation.Platform, conversation.RemoteConversationID = id, "ws-1", "acc-1", "instagram", id
			conversation.LastMessageAt = now.Add(-time.Duration(hoursAgo) * time.Hour)
			_, err := srv.db.NewInsert().Model(&conversation).Exec(t.Context())
			require.NoError(t, err)
			for index, direction := range directions {
				message := models.DirectMessage{ID: id + direction, WorkspaceID: "ws-1", ConversationID: id, RemoteMessageID: id + direction, Direction: direction, AttachmentsJSON: "[]", SendStatus: "received", RemoteCreatedAt: conversation.LastMessageAt.Add(time.Duration(index) * time.Minute)}
				_, err := srv.db.NewInsert().Model(&message).Exec(t.Context())
				require.NoError(t, err)
			}
		}
		seed("newer", 2, models.Conversation{UnreadCount: 1}, "inbound")
		seed("older", 20, models.Conversation{UnreadCount: 1}, "inbound")
		seed("flagged", 1, models.Conversation{FollowUpAt: now}, "inbound")
		seed("read", 5, models.Conversation{}, "inbound")
		seed("answered", 5, models.Conversation{FollowUpAt: now}, "inbound", "outbound")
		seed("archived", 5, models.Conversation{UnreadCount: 1, ArchivedAt: now}, "inbound")
		seed("closed", 30, models.Conversation{UnreadCount: 1, MessagingWindowExpiresAt: now.Add(-time.Hour)}, "inbound")

		body := readToday(t, srv)
		if !sees {
			require.Nil(t, body.Chats)
			continue
		}
		ids := []string{}
		for _, conversation := range body.Chats.Items {
			ids = append(ids, conversation.ID)
		}
		require.Equal(t, []string{"flagged", "older", "newer"}, ids)
		require.Equal(t, 3, body.Chats.Total)
	}
}

func TestTodayListsPeopleWithoutAnAnswerByWorthThenAge(t *testing.T) {
	t.Parallel()
	now := time.Now().UTC().Truncate(time.Second)
	srv := newTodayServer(t, models.WorkspaceRoleAdmin, now)
	_, err := srv.db.NewInsert().Model(&models.SocialAccount{ID: "acc-1", WorkspaceID: "ws-1", Platform: "bluesky", AccountID: "did:1", IsActive: true, AccessTokenEnc: []byte("token"), CreatedAt: now}).Exec(t.Context())
	require.NoError(t, err)
	seed := func(id, body string, hoursAgo int, change func(*models.EngagementItem)) {
		item := models.EngagementItem{
			ID: id, WorkspaceID: "ws-1", SocialAccountID: "acc-1", Platform: "bluesky", RemoteID: id, Kind: "comment", Body: body,
			CanReply: true, SubjectJSON: "{}", AttachmentsJSON: "[]", RemoteCreatedAt: now.Add(-time.Duration(hoursAgo) * time.Hour), LastSeenAt: now, CreatedAt: now, UpdatedAt: now,
		}
		if change != nil {
			change(&item)
		}
		_, err := srv.db.NewInsert().Model(&item).Exec(t.Context())
		require.NoError(t, err)
	}
	seed("praise", "Lovely.", 90, nil)
	seed("new-question", "いくらですか？", 2, nil)
	seed("old-question", "Do you ship?", 50, nil)
	seed("flagged", "Call me back", 1, func(item *models.EngagementItem) { item.FollowUpAt, item.ReadAt = now, now })
	seed("answered", "Still open?", 80, func(item *models.EngagementItem) { item.RepliedAt = now.Add(-time.Hour) })
	seed("read", "Seen?", 80, func(item *models.EngagementItem) { item.ReadAt = now })
	seed("ours", "Thanks?", 80, func(item *models.EngagementItem) { item.IsOurs = true })

	body := readToday(t, srv)
	ids := make([]string, 0, len(body.Waiting.Items))
	for _, item := range body.Waiting.Items {
		ids = append(ids, item.ID)
	}
	require.Equal(t, []string{"flagged", "old-question", "new-question", "praise"}, ids)
	require.Equal(t, 4, body.Waiting.Total)
	require.EqualValues(t, 1, body.Week.Answered.Value)
}

func TestTodayKeepsEditorsWorkFromViewersAndStrangers(t *testing.T) {
	t.Parallel()
	srv := newTodayServer(t, models.WorkspaceRoleViewer, time.Now())
	seedTodayPost(t, srv, models.Publication{ID: "loose", Status: models.PublicationStatusDraft})
	body := readToday(t, srv)
	require.Nil(t, body.Drafts)
	require.Nil(t, body.Waiting)
	require.Nil(t, body.Notes)
	require.Nil(t, body.Repeats)
	require.Empty(t, body.Days[0].FreeTimes)
	require.Equal(t, http.StatusForbidden, srv.getJSON(t, "/api/v1/today?workspace_id=ws-2", "web-token").Code)
}

type todayStatementCounter struct {
	active atomic.Bool
	count  atomic.Int64
}

func (c *todayStatementCounter) BeforeQuery(ctx context.Context, _ *bun.QueryEvent) context.Context {
	return ctx
}

func (c *todayStatementCounter) AfterQuery(_ context.Context, _ *bun.QueryEvent) {
	if c.active.Load() {
		c.count.Add(1)
	}
}

func seedTodayFullPost(t *testing.T, srv *workspaceTestServer, publication models.Publication, accountID string, views int64) {
	t.Helper()
	seedTodayPost(t, srv, publication)
	ctx := t.Context()
	now := time.Now().UTC()
	segID := "pseg-" + publication.ID
	renID := "ren-" + publication.ID
	rsegID := "rseg-" + publication.ID
	_, err := srv.db.NewInsert().Model(&models.PublicationSegment{
		ID: segID, PublicationID: publication.ID, Position: 0, Body: publication.ID, Title: publication.ID,
		CreatedAt: now, UpdatedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = srv.db.NewInsert().Model(&models.Rendition{
		ID: renID, PublicationID: publication.ID, SocialAccountID: accountID,
		TargetKey: "bluesky:default", Platform: "bluesky", Profile: models.ContentProfileShortText,
		Position: 0, Body: publication.ID, Status: publication.Status,
		CreatedAt: now, UpdatedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = srv.db.NewInsert().Model(&models.RenditionSegment{
		ID: rsegID, RenditionID: renID, PublicationSegmentID: segID,
		Position: 0, Body: publication.ID, Status: publication.Status,
		CreatedAt: now, UpdatedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)
	if views > 0 {
		_, err = srv.db.NewInsert().Model(&models.AnalyticsSyncState{
			ID: "rendition:" + renID, WorkspaceID: "ws-1", SubjectType: "rendition", SubjectID: renID,
			SocialAccountID: accountID, Platform: "bluesky", Status: "ok",
			MetricsJSON: fmt.Sprintf(`{"views":%d}`, views), MetricMetadataJSON: "{}",
			CreatedAt: now, UpdatedAt: now,
		}).Exec(ctx)
		require.NoError(t, err)
	}
}

func TestTodayUsesFixedStatementCountRegardlessOfPostCount(t *testing.T) {
	t.Parallel()
	loc, err := time.LoadLocation("America/New_York")
	require.NoError(t, err)
	localToday := time.Now().In(loc)
	now := time.Date(localToday.Year(), localToday.Month(), localToday.Day(), 13, 0, 0, 0, loc).UTC()
	day0 := time.Date(localToday.Year(), localToday.Month(), localToday.Day(), 0, 0, 0, 0, loc).UTC()
	day1 := time.Date(localToday.Year(), localToday.Month(), localToday.Day()+1, 0, 0, 0, 0, loc).UTC()

	measure := func(role string, perBucket int) (int64, Today) {
		srv := newTodayServer(t, role, now)
		_, err := srv.db.NewInsert().Model(&models.SocialAccount{
			ID: "acc-1", WorkspaceID: "ws-1", Platform: "bluesky", AccountID: "did:1",
			IsActive: true, AccessTokenEnc: []byte("token"), CreatedAt: now,
		}).Exec(t.Context())
		require.NoError(t, err)

		for i := range perBucket {
			// Published today (with views headline)
			seedTodayFullPost(t, srv, models.Publication{
				ID:          fmt.Sprintf("today-pub-%02d", i),
				Status:      models.PublicationStatusPublished,
				ScheduledAt: day0.Add(9*time.Hour + time.Duration(i)*time.Minute),
				ActualRunAt: day0.Add(9*time.Hour + time.Duration(i)*time.Minute),
			}, "acc-1", int64(100+i))
			// Scheduled today
			seedTodayFullPost(t, srv, models.Publication{
				ID:          fmt.Sprintf("today-sched-%02d", i),
				Status:      models.PublicationStatusScheduled,
				ScheduledAt: now.Add(time.Hour + time.Duration(i)*time.Minute),
			}, "acc-1", 0)
			// Scheduled tomorrow
			seedTodayFullPost(t, srv, models.Publication{
				ID:          fmt.Sprintf("tomorrow-%02d", i),
				Status:      models.PublicationStatusScheduled,
				ScheduledAt: day1.Add(10*time.Hour + time.Duration(i)*time.Minute),
			}, "acc-1", 0)
			// Failed earlier (undismissed)
			seedTodayFullPost(t, srv, models.Publication{
				ID:          fmt.Sprintf("failed-%02d", i),
				Status:      models.PublicationStatusFailed,
				ScheduledAt: day0.AddDate(0, 0, -2).Add(time.Duration(i) * time.Minute),
			}, "acc-1", 0)
			// Undated draft
			seedTodayFullPost(t, srv, models.Publication{
				ID:     fmt.Sprintf("draft-%02d", i),
				Status: models.PublicationStatusDraft,
			}, "acc-1", 0)
			// Older published repeat candidate (60 days ago, with views)
			seedTodayFullPost(t, srv, models.Publication{
				ID:          fmt.Sprintf("repeat-%02d", i),
				Status:      models.PublicationStatusPublished,
				ScheduledAt: now.AddDate(0, 0, -60).Add(-time.Duration(i) * time.Hour),
				ActualRunAt: now.AddDate(0, 0, -60).Add(-time.Duration(i) * time.Hour),
			}, "acc-1", int64(500+i*10))
		}

		counter := &todayStatementCounter{}
		srv.db.AddQueryHook(counter)
		counter.active.Store(true)
		body := readToday(t, srv)
		counter.active.Store(false)
		return counter.count.Load(), body
	}

	smallAdminCount, smallAdmin := measure(models.WorkspaceRoleAdmin, 1)
	largeAdminCount, largeAdmin := measure(models.WorkspaceRoleAdmin, 15)
	require.Equal(t, smallAdminCount, largeAdminCount, "admin statement count must not grow with post count")
	require.Len(t, smallAdmin.Days[0].Posts, 2)
	require.Len(t, largeAdmin.Days[0].Posts, 30)
	require.Len(t, largeAdmin.Days[1].Posts, 15)
	require.Len(t, largeAdmin.Failed.Posts, todayFailedLimit)
	require.Equal(t, 15, largeAdmin.Failed.Total)
	require.NotNil(t, largeAdmin.Drafts)
	require.Len(t, *largeAdmin.Drafts, todayDraftLimit)
	require.NotNil(t, largeAdmin.Repeats)
	require.Len(t, *largeAdmin.Repeats, todayRepeatLimit)
	require.NotNil(t, largeAdmin.Days[0].Posts[0].HeadlineMetric)
	require.NotNil(t, (*largeAdmin.Repeats)[0].HeadlineMetric)

	smallViewerCount, smallViewer := measure(models.WorkspaceRoleViewer, 1)
	largeViewerCount, largeViewer := measure(models.WorkspaceRoleViewer, 15)
	require.Equal(t, smallViewerCount, largeViewerCount, "viewer statement count must not grow with post count")
	require.Less(t, smallViewerCount, smallAdminCount)
	require.Nil(t, smallViewer.Drafts)
	require.Nil(t, largeViewer.Repeats)
}

// Not parallel: the plan rule is on for the whole process while this runs.
func TestTodayHidesEditorWorkWhenHostedWorkspaceHasNoPlan(t *testing.T) {
	workspaceaccess.RequirePlans(true)
	t.Cleanup(func() { workspaceaccess.RequirePlans(false) })
	srv := newTodayServer(t, models.WorkspaceRoleAdmin, time.Now().UTC())
	seedTodayPost(t, srv, models.Publication{ID: "loose", Status: models.PublicationStatusDraft})

	body := readToday(t, srv)
	require.Nil(t, body.Drafts)
	require.Nil(t, body.Waiting)
	require.Nil(t, body.Chats)
	require.Nil(t, body.Notes)
	require.Nil(t, body.Repeats)
	require.Empty(t, body.Days[0].FreeTimes)
}

func TestTodaySplitsDaysAcrossDaylightSavingChanges(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name             string
		now              time.Time
		wantDay0Date     string
		wantDay0StartsAt string
		wantDay0EndsAt   string
		wantDay1Date     string
		wantDay1StartsAt string
		wantDay1EndsAt   string
		posts            []models.Publication
		wantDay0PostIDs  []string
		wantDay1PostIDs  []string
	}{
		{
			name: "spring forward 23-hour day",
			// Sunday 11 March 2029, 12:00 EDT in America/New_York (clocks jumped at 02:00 EST -> 03:00 EDT).
			// Local midnight is 05:00Z -> 04:00Z (23 hours, not 24).
			now:              time.Date(2029, 3, 11, 16, 0, 0, 0, time.UTC),
			wantDay0Date:     "2029-03-11",
			wantDay0StartsAt: "2029-03-11T05:00:00Z",
			wantDay0EndsAt:   "2029-03-12T04:00:00Z",
			wantDay1Date:     "2029-03-12",
			wantDay1StartsAt: "2029-03-12T04:00:00Z",
			wantDay1EndsAt:   "2029-03-13T04:00:00Z",
			posts: []models.Publication{
				// 23:30 EDT on March 11 (published)
				{ID: "pub-late-today", Status: models.PublicationStatusPublished, ActualRunAt: time.Date(2029, 3, 12, 3, 30, 0, 0, time.UTC), ScheduledAt: time.Date(2029, 3, 12, 3, 30, 0, 0, time.UTC)},
				// 23:59 EDT on March 11 (scheduled)
				{ID: "sched-before-midnight", Status: models.PublicationStatusScheduled, ScheduledAt: time.Date(2029, 3, 12, 3, 59, 0, 0, time.UTC)},
				// 00:00 EDT on March 12 (23h after day0 start; must land on tomorrow, not today)
				{ID: "sched-at-23h-midnight", Status: models.PublicationStatusScheduled, ScheduledAt: time.Date(2029, 3, 12, 4, 0, 0, 0, time.UTC)},
				// 00:30 EDT on March 12 (before 24h mark; must land on tomorrow)
				{ID: "draft-after-23h-midnight", Status: models.PublicationStatusDraft, ScheduledAt: time.Date(2029, 3, 12, 4, 30, 0, 0, time.UTC)},
				// 00:00 EDT on March 13 (outside the two-day window)
				{ID: "day-after-tomorrow", Status: models.PublicationStatusScheduled, ScheduledAt: time.Date(2029, 3, 13, 4, 0, 0, 0, time.UTC)},
			},
			wantDay0PostIDs: []string{"pub-late-today", "sched-before-midnight"},
			wantDay1PostIDs: []string{"sched-at-23h-midnight", "draft-after-23h-midnight"},
		},
		{
			name: "fall back 25-hour day",
			// Sunday 4 November 2029, 12:00 EST in America/New_York (clocks fell back at 02:00 EDT -> 01:00 EST).
			// Local midnight is 04:00Z -> 05:00Z (25 hours, not 24).
			now:              time.Date(2029, 11, 4, 17, 0, 0, 0, time.UTC),
			wantDay0Date:     "2029-11-04",
			wantDay0StartsAt: "2029-11-04T04:00:00Z",
			wantDay0EndsAt:   "2029-11-05T05:00:00Z",
			wantDay1Date:     "2029-11-05",
			wantDay1StartsAt: "2029-11-05T05:00:00Z",
			wantDay1EndsAt:   "2029-11-06T05:00:00Z",
			posts: []models.Publication{
				// 23:30 EST on November 4 (24.5h after day0 start; must stay on today, not tomorrow)
				{ID: "sched-25th-hour", Status: models.PublicationStatusScheduled, ScheduledAt: time.Date(2029, 11, 5, 4, 30, 0, 0, time.UTC)},
				// 00:00 EST on November 5 (25h after day0 start; must land on tomorrow)
				{ID: "sched-at-25h-midnight", Status: models.PublicationStatusScheduled, ScheduledAt: time.Date(2029, 11, 5, 5, 0, 0, 0, time.UTC)},
				// 00:00 EST on November 6 (outside the two-day window)
				{ID: "day-after-tomorrow", Status: models.PublicationStatusScheduled, ScheduledAt: time.Date(2029, 11, 6, 5, 0, 0, 0, time.UTC)},
			},
			wantDay0PostIDs: []string{"sched-25th-hour"},
			wantDay1PostIDs: []string{"sched-at-25h-midnight"},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			srv := newTodayServer(t, models.WorkspaceRoleAdmin, tc.now)
			for _, post := range tc.posts {
				seedTodayPost(t, srv, post)
			}
			body := readToday(t, srv)
			require.Len(t, body.Days, 2)
			require.Equal(t, tc.wantDay0Date, body.Days[0].Date)
			require.Equal(t, tc.wantDay0StartsAt, body.Days[0].StartsAt)
			require.Equal(t, tc.wantDay0EndsAt, body.Days[0].EndsAt)
			require.Equal(t, tc.wantDay1Date, body.Days[1].Date)
			require.Equal(t, tc.wantDay1StartsAt, body.Days[1].StartsAt)
			require.Equal(t, tc.wantDay1EndsAt, body.Days[1].EndsAt)
			require.Equal(t, tc.wantDay0PostIDs, postIDs(body.Days[0].Posts))
			require.Equal(t, tc.wantDay1PostIDs, postIDs(body.Days[1].Posts))
		})
	}
}
