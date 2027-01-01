package notifications

import (
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

func seedSubjects(t *testing.T) *Service {
	t.Helper()
	db := notificationsTestDB(t)
	now := time.Now().UTC()
	for _, row := range []any{
		&[]models.SocialAccount{
			{ID: "bluesky", WorkspaceID: "workspace-1", Platform: "bluesky", AccountID: "b", Slug: "b", AccountUsername: "tejo.example", AccessTokenEnc: []byte("x"), IsActive: true},
			{ID: "x", WorkspaceID: "workspace-1", Platform: "x", AccountID: "x", Slug: "x", AccountUsername: "tejo", AccessTokenEnc: []byte("x"), IsActive: true},
			{ID: "elsewhere", WorkspaceID: "workspace-2", Platform: "x", AccountID: "e", Slug: "e", AccessTokenEnc: []byte("x"), IsActive: true},
		},
		&[]models.Publication{
			{ID: "post", WorkspaceID: "workspace-1", CreatedByID: "user-1", Title: "Internal title", SourceText: "Kiln opening day\nCome early", Status: models.PublicationStatusFailed},
			{ID: "private", WorkspaceID: "workspace-2", CreatedByID: "user-1", Title: "Private", SourceText: "Private launch", Status: models.PublicationStatusFailed},
		},
		&[]models.Rendition{
			{ID: "r1", PublicationID: "post", SocialAccountID: "bluesky", Platform: "bluesky", Status: models.RenditionStatusPublished, Position: 0},
			{ID: "r2", PublicationID: "post", SocialAccountID: "x", Platform: "x", Status: models.RenditionStatusFailed, ErrorMessage: "Sign in to X again.", ErrorAction: "reconnect", Position: 1},
		},
		&[]models.EngagementItem{
			{ID: "comment", WorkspaceID: "workspace-1", RenditionID: "r1", SocialAccountID: "bluesky", Platform: "bluesky", RemoteID: "1", AuthorName: "Clara", AuthorAvatarURL: "https://cdn.example/clara.jpg", Body: "What time do you open?", LastSeenAt: now},
			{ID: "removed", WorkspaceID: "workspace-1", SocialAccountID: "bluesky", Platform: "bluesky", RemoteID: "2", AuthorName: "Rui", Body: "Something Rui took back", DeletedAt: now, LastSeenAt: now},
			{ID: "other", WorkspaceID: "workspace-2", SocialAccountID: "elsewhere", Platform: "x", RemoteID: "3", AuthorName: "Stranger", Body: "Another workspace", LastSeenAt: now},
		},
		&models.Conversation{ID: "chat", WorkspaceID: "workspace-1", SocialAccountID: "bluesky", Platform: "bluesky", RemoteConversationID: "c", CounterpartName: "Helena"},
		&models.DirectMessage{ID: "message", WorkspaceID: "workspace-1", ConversationID: "chat", Direction: "inbound", Body: strings.Repeat("long words ", 60)},
	} {
		_, err := db.NewInsert().Model(row).Exec(t.Context())
		require.NoError(t, err)
	}
	return NewService(db)
}

func storeNotification(t *testing.T, service *Service, id, topic, payload, href string) {
	t.Helper()
	_, err := service.db.NewInsert().Model(&models.UserNotification{ID: id, UserID: "user-1", WorkspaceID: "workspace-1", Type: topic, Title: "Stored", Href: href, PayloadJSON: payload}).Exec(t.Context())
	require.NoError(t, err)
}

func listed(t *testing.T, service *Service) map[string]models.UserNotification {
	t.Helper()
	page, err := service.List(t.Context(), "user-1", "workspace-1", "", "", 50)
	require.NoError(t, err)
	rows := map[string]models.UserNotification{}
	for _, item := range page.Items {
		rows[item.ID] = item
	}
	return rows
}

func TestListNamesWhatStoredNotificationsAreAbout(t *testing.T) {
	service := seedSubjects(t)
	storeNotification(t, service, "failed", TypePublishFailed, `{"publication_id":"post","actions":[{"label":"View results","href":"/publications?publication=post"}]}`, "/publications?publication=post")
	storeNotification(t, service, "reply", TypeNewEngagement, `{"engagement_id":"comment"}`, "/inbox/engagement?item=comment")
	storeNotification(t, service, "message", TypeNewMessage, `{"conversation_id":"chat","message_id":"message"}`, "/inbox/messages?conversation=chat")
	rows := listed(t, service)

	failed := rows["failed"]
	storeNotification(t, service, "account", TypeAccountNeedsAttention, `{"account_id":"x","publication_id":"post"}`, "/settings?tab=accounts")
	account := listed(t, service)["account"]
	require.Equal(t, "/accounts?account_id=x&workspace_id=workspace-1", account.Href)
	require.Equal(t, account.Href, account.Actions[0].Href)
	require.Equal(t, "/publications/post", failed.Href)
	require.Equal(t, "Kiln opening day Come early", failed.Subject.PostText)
	require.Equal(t, []models.NotificationDestination{
		{Platform: "bluesky", Account: "tejo.example", Status: "published"},
		{Platform: "x", Account: "tejo", Status: "failed", Reason: "Sign in to X again.", Action: "reconnect"},
	}, failed.Subject.Destinations)
	require.Equal(t, []string{"/accounts?account_id=x&workspace_id=workspace-1", "/publications/post"}, []string{failed.Actions[0].Href, failed.Actions[1].Href})

	reply := rows["reply"].Subject
	require.Equal(t, []string{"Clara", "What time do you open?", "post", "https://cdn.example/clara.jpg", "tejo.example"},
		[]string{reply.Person, reply.Excerpt, reply.PostID, reply.PersonAvatar, reply.Account})

	message := rows["message"].Subject
	require.Equal(t, "Helena", message.Person)
	require.True(t, strings.HasSuffix(message.Excerpt, "…"))
	require.LessOrEqual(t, len([]rune(message.Excerpt)), 200)
}

// The row is addressed to this user, but what it points at is not theirs to read.
func TestListNeverQuotesWhatTheRecipientCannotOpen(t *testing.T) {
	service := seedSubjects(t)
	storeNotification(t, service, "foreign-post", TypePublishFailed, `{"publication_id":"private"}`, "")
	storeNotification(t, service, "foreign-comment", TypeNewEngagement, `{"engagement_id":"other"}`, "")
	storeNotification(t, service, "deleted", TypeNewEngagement, `{"engagement_id":"removed"}`, "")
	storeNotification(t, service, "reply", TypeNewEngagement, `{"engagement_id":"comment"}`, "")
	storeNotification(t, service, "approved", TypePostReview, `{"publication_id":"post","state":"approved"}`, "")
	rows := listed(t, service)
	require.Empty(t, rows["foreign-post"].Subject.PostText)
	require.Empty(t, rows["foreign-comment"].Subject.Person+rows["foreign-comment"].Subject.Excerpt)
	require.Equal(t, "Rui", rows["deleted"].Subject.Person)
	require.Empty(t, rows["deleted"].Subject.Excerpt, "a removed comment is no longer quoted")
	require.Equal(t, "Clara", rows["reply"].Subject.Person)

	_, err := service.db.NewUpdate().Model((*models.WorkspaceMember)(nil)).Set("role = ?", models.WorkspaceRoleApprover).Where("user_id = 'user-1'").Exec(t.Context())
	require.NoError(t, err)
	_, err = service.db.NewUpdate().Model((*models.Workspace)(nil)).Set("approver_review_only = TRUE").Where("id = 'workspace-1'").Exec(t.Context())
	require.NoError(t, err)
	rows = listed(t, service)
	require.Nil(t, rows["reply"].Subject, "a review-only approver cannot open the inbox")
	require.Equal(t, "Kiln opening day Come early", rows["approved"].Subject.PostText)
}

func TestFailedPostNamesTheNetworksWhereItMayBeLive(t *testing.T) {
	outcome, err := NewPublicationResultOutcome(PublicationResultFacts{
		RecipientUserID: "user-1", WorkspaceID: "workspace-1", PublicationID: "post", DeliveryID: "1",
		FailedDestinations: []string{"LinkedIn Tejo"}, UnconfirmedDestinations: []string{"X @tejo"},
	})
	require.NoError(t, err)
	notice, err := materializePublicationOutcome(outcome.notificationOutcome())
	require.NoError(t, err)
	require.Equal(t, "Post failed on LinkedIn Tejo", notice.Title)
	require.Equal(t, "Open the post to see why. It may already be live on X @tejo, so check there before you publish it again.", notice.Body)
}

func TestEmailNamesNetworksButNeverQuotesPeopleOrPosts(t *testing.T) {
	service := seedSubjects(t)
	sender := &recordingNotificationSender{}
	service.email, service.publicURL = sender, "https://app.example"
	_, err := service.UpdatePreferenceSettings(t.Context(), MuteActor{UserID: "user-1"}, PreferenceUpdate{
		Preferences: Preferences{
			TypePublishFailed: {InApp: true, EmailFrequency: EmailFrequencyImmediate},
			TypeNewEngagement: {InApp: true, EmailFrequency: EmailFrequencyImmediate},
		},
		DigestTime: "09:00", DigestTimezone: "UTC",
	})
	require.NoError(t, err)
	failed, err := NewPublicationResultOutcome(PublicationResultFacts{RecipientUserID: "user-1", WorkspaceID: "workspace-1", PublicationID: "post", DeliveryID: "1", FailedDestinations: []string{"X @tejo", "LinkedIn Tejo"}})
	require.NoError(t, err)
	reply, err := NewEngagementReceivedOutcome(EngagementReceivedFacts{RecipientUserID: "user-1", WorkspaceID: "workspace-1", EngagementID: "comment", Provider: "bluesky", AuthorName: "Clara"})
	require.NoError(t, err)
	require.NoError(t, service.Record(t.Context(), failed))
	require.NoError(t, service.Record(t.Context(), reply))
	var jobs []models.Job
	require.NoError(t, service.db.NewSelect().Model(&jobs).Where("type = ?", JobTypeEmailDelivery).Scan(t.Context()))
	require.Len(t, jobs, 2)
	for _, job := range jobs {
		require.NoError(t, service.HandleJob(t.Context(), job.Type, job.Payload))
	}
	sent := map[string]EmailMessage{}
	for _, message := range sender.messages {
		sent[message.Title] = message
		for _, private := range []string{"Clara", "What time", "Kiln"} {
			require.NotContains(t, message.Title+message.Body, private)
		}
	}
	require.Equal(t, "https://app.example/publications/post?workspace_id=workspace-1", sent["Post failed on X @tejo and LinkedIn Tejo"].ActionURL)
	require.Contains(t, sent, "New reply on Bluesky")
}
