package notifications

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/transactionalmail"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func notificationsTestDB(t *testing.T) *bun.DB {
	t.Helper()
	db := testdb.New(t)
	ctx := context.Background()
	_, err := db.NewInsert().Model(&models.User{ID: "user-1", Email: "one@example.com", PasswordHash: "hash"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Organization{ID: "organization-1", Name: "Notifications"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&[]models.Workspace{
		{ID: "workspace-1", OrganizationID: "organization-1", Name: "One"},
		{ID: "workspace-2", OrganizationID: "organization-1", Name: "Other organization"},
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "workspace-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive}).Exec(ctx)
	require.NoError(t, err)
	return db
}

func TestPublicationResultNotificationDelivery(t *testing.T) {
	for _, tt := range []struct {
		name        string
		preferences Preferences
		failed      []string
		wantInApp   string
		wantEmails  int64
	}{
		{name: "success is quiet by default"},
		{
			name:        "success with in-app opt-in",
			preferences: Preferences{TypePostPublished: {InApp: true, EmailFrequency: EmailFrequencyOff}},
			wantInApp:   TypePostPublished,
		},
		{
			name:        "success with email only",
			preferences: Preferences{TypePostPublished: {InApp: false, EmailFrequency: EmailFrequencyImmediate}},
			wantEmails:  1,
		},
		{
			name:       "partial failure still alerts by default",
			failed:     []string{"LinkedIn"},
			wantInApp:  TypePublishFailed,
			wantEmails: 1,
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			ctx := t.Context()
			db := notificationsTestDB(t)
			service := NewService(db, Options{EmailDelivery: &recordingNotificationSender{}})
			if tt.preferences != nil {
				_, err := service.UpdatePreferenceSettings(ctx, MuteActor{UserID: "user-1"}, PreferenceUpdate{
					Preferences: tt.preferences, DigestTime: "09:00", DigestTimezone: "UTC",
				})
				require.NoError(t, err)
			}
			outcome, err := NewPublicationResultOutcome(PublicationResultFacts{
				RecipientUserID: "user-1", WorkspaceID: "workspace-1", PublicationID: "post-1", DeliveryID: "delivery-1",
				SuccessfulDestinations: []string{"Bluesky"}, FailedDestinations: tt.failed,
			})
			require.NoError(t, err)
			require.NoError(t, service.Record(ctx, outcome))

			page, err := service.List(ctx, "user-1", "workspace-1", "", "", 10)
			require.NoError(t, err)
			if tt.wantInApp == "" {
				require.Empty(t, page.Items)
			} else {
				require.Len(t, page.Items, 1)
				require.Equal(t, tt.wantInApp, page.Items[0].Type)
			}
			jobs, err := db.NewSelect().Model((*models.Job)(nil)).Where("type = ?", JobTypeEmailDelivery).Count(ctx)
			require.NoError(t, err)
			require.Equal(t, tt.wantEmails, jobs)
		})
	}
}

func TestOptionalProducerRechecksMuteWhenCreateReplaceOrEndRacesIt(t *testing.T) {
	for _, action := range []string{"create", "replace", "end"} {
		t.Run(action, func(t *testing.T) {
			db := notificationsTestDB(t)
			service := NewService(db, Options{EmailDelivery: &recordingNotificationSender{}})
			now := time.Date(2026, 8, 14, 12, 0, 0, 0, time.UTC)
			service.now = func() time.Time { return now }
			_, err := service.UpdatePreferenceSettings(t.Context(), MuteActor{UserID: "user-1"}, PreferenceUpdate{Preferences: Preferences{TypeNewMessage: {InApp: true, EmailFrequency: EmailFrequencyImmediate}}, DigestTime: "09:00", DigestTimezone: "UTC"})
			require.NoError(t, err)
			var mute Mute
			if action != "create" {
				mute, err = service.CreateMute(t.Context(), MuteActor{UserID: "user-1"}, MuteCreate{Scope: MuteScopeWorkspace, WorkspaceID: "workspace-1", EndsAt: now.Add(time.Hour)})
				require.NoError(t, err)
			}
			paused, resume := make(chan struct{}), make(chan struct{})
			service.beforeOptionalMuteCheck = func() { close(paused); <-resume }
			result := make(chan error, 1)
			go func() {
				result <- service.createWithDB(t.Context(), db, createInput{UserID: "user-1", WorkspaceID: "workspace-1", Type: TypeNewMessage, Title: action, DedupKey: "race:" + action})
			}()
			<-paused
			switch action {
			case "create":
				_, err = service.CreateMute(t.Context(), MuteActor{UserID: "user-1"}, MuteCreate{Scope: MuteScopeWorkspace, WorkspaceID: "workspace-1", EndsAt: now.Add(time.Hour)})
			case "replace":
				_, err = service.CreateMute(t.Context(), MuteActor{UserID: "user-1"}, MuteCreate{Scope: MuteScopeWorkspace, WorkspaceID: "workspace-1", EndsAt: now.Add(2 * time.Hour)})
			case "end":
				err = service.EndMute(t.Context(), MuteActor{UserID: "user-1"}, mute.ID)
			}
			require.NoError(t, err)
			close(resume)
			require.NoError(t, <-result)
			jobs, countErr := db.NewSelect().Model((*models.Job)(nil)).Count(t.Context())
			require.NoError(t, countErr)
			if action == "end" {
				require.EqualValues(t, 1, jobs)
			} else {
				require.Zero(t, jobs)
			}
		})
	}
}

type recordingNotificationSender struct {
	messages           []EmailMessage
	invitationMessages []transactionalmail.WorkspaceInvitationMessage
	err                error
	onNotification     func(EmailMessage)
}

func (s *recordingNotificationSender) DeliverNotificationEmail(_ context.Context, message EmailMessage) error {
	s.messages = append(s.messages, message)
	if s.onNotification != nil {
		s.onNotification(message)
	}
	return s.err
}

func (s *recordingNotificationSender) DeliverWorkspaceInvitationEmail(_ context.Context, message transactionalmail.WorkspaceInvitationMessage) error {
	s.invitationMessages = append(s.invitationMessages, message)
	return s.err
}

func TestListHidesAccountWideRowsForWorkspaceBoundCredentials(t *testing.T) {
	db := notificationsTestDB(t)
	service := NewService(db)
	ctx := context.Background()
	seed := []models.UserNotification{
		{ID: "notif-workspace", UserID: "user-1", WorkspaceID: "workspace-1", Type: TypePostPublished, Title: "Published"},
		{ID: "notif-account", UserID: "user-1", WorkspaceID: "", Type: TypeWorkspaceInvite, Title: "Invited to Other organization"},
	}
	_, err := db.NewInsert().Model(&seed).Exec(ctx)
	require.NoError(t, err)

	unbound, err := service.List(ctx, "user-1", "workspace-1", "", "", 30)
	require.NoError(t, err)
	require.Len(t, unbound.Items, 2)
	require.Equal(t, 2, unbound.UnreadCount)

	bound, err := service.List(ctx, "user-1", "workspace-1", "workspace-1", "", 30)
	require.NoError(t, err)
	require.Len(t, bound.Items, 1)
	require.Equal(t, "workspace-1", bound.Items[0].WorkspaceID)
	require.Equal(t, 1, bound.UnreadCount)
}

func TestMessageNotificationsDeduplicateWithinConversation(t *testing.T) {
	ctx := t.Context()
	service := NewService(notificationsTestDB(t))
	now := time.Now()
	service.now = func() time.Time { return now }
	for _, conversation := range []string{"first", "second", "first"} {
		outcome, err := NewMessageReceivedOutcome(MessageReceivedFacts{
			RecipientUserID: "user-1", WorkspaceID: "workspace-1", Provider: "instagram",
			ConversationID: conversation, MessageID: "42", SenderName: "Anna",
		})
		require.NoError(t, err)
		require.NoError(t, service.Record(ctx, outcome))
	}

	first, err := service.List(ctx, "user-1", "workspace-1", "", "", 1)
	require.NoError(t, err)
	require.Equal(t, 2, first.UnreadCount)
	require.Len(t, first.Items, 1)
	require.NotEmpty(t, first.NextCursor)
	require.NoError(t, service.MarkRead(ctx, "user-1", "workspace-1", "", []string{first.Items[0].ID}, false))

	second, err := service.List(ctx, "user-1", "workspace-1", "", first.NextCursor, 1)
	require.NoError(t, err)
	require.Equal(t, 1, second.UnreadCount)
	require.Len(t, second.Items, 1)
	require.Empty(t, second.NextCursor)
	require.True(t, second.Items[0].ReadAt.IsZero())
	require.ElementsMatch(t, []string{"/inbox/messages?conversation=first", "/inbox/messages?conversation=second"},
		[]string{first.Items[0].Href, second.Items[0].Href})
}

func TestEngagementOutcomesRetainMissingOptionalContext(t *testing.T) {
	db := notificationsTestDB(t)
	service := NewService(db)
	for _, kind := range []string{"", "mention", "review"} {
		outcome, err := NewEngagementReceivedOutcome(EngagementReceivedFacts{RecipientUserID: "user-1", WorkspaceID: "workspace-1", EngagementID: "item-" + kind, Provider: "bluesky", Kind: kind})
		require.NoError(t, err, "anonymous/native activity and legacy comments need no fabricated context")
		require.NoError(t, service.Record(t.Context(), outcome))
	}
	var rows []models.UserNotification
	require.NoError(t, db.NewSelect().Model(&rows).Order("title ASC").Scan(t.Context()))
	require.Len(t, rows, 3)
	titles := []string{rows[0].Title, rows[1].Title, rows[2].Title}
	require.Contains(t, titles, "New mention on Bluesky")
	require.Contains(t, titles, "New review on Bluesky")
}

func TestEmailProviderResponseStaysOutOfJob(t *testing.T) {
	db := notificationsTestDB(t)
	sender := &recordingNotificationSender{err: errors.New("private address and action link")}
	service := NewService(db, Options{EmailDelivery: sender})
	outcome, err := NewPublicationResultOutcome(PublicationResultFacts{RecipientUserID: "user-1", WorkspaceID: "workspace-1", PublicationID: "post", DeliveryID: "delivery", FailedDestinations: []string{"LinkedIn"}})
	require.NoError(t, err)
	require.NoError(t, service.Record(t.Context(), outcome))
	var job models.Job
	require.NoError(t, db.NewSelect().Model(&job).Where("type = ?", JobTypeEmailDelivery).Scan(t.Context()))
	err = service.HandleJob(t.Context(), job.Type, job.Payload)
	require.Len(t, sender.messages, 1)
	require.Error(t, err)
	require.NotContains(t, err.Error(), "private address")
	require.Nil(t, errors.Unwrap(err))

	sender.err = fmt.Errorf("%w: private address", transactionalmail.ErrAccountRefused)
	err = service.HandleJob(t.Context(), job.Type, job.Payload)
	require.ErrorIs(t, err, ErrEmailDelivery)
	require.ErrorIs(t, err, transactionalmail.ErrAccountRefused)
	require.NotContains(t, err.Error(), "private address")
}
