package handlers

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	analyticsservice "github.com/openpost/backend/internal/services/analytics"
	engagementservice "github.com/openpost/backend/internal/services/engagement"
	"github.com/openpost/backend/internal/services/entitlements"
	messagingservice "github.com/openpost/backend/internal/services/messaging"
	"github.com/stretchr/testify/require"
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
