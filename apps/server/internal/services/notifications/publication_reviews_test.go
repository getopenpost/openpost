package notifications

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

func TestDailyDigestLinksEachItemToItsAbsoluteURL(t *testing.T) {
	db := notificationsTestDB(t)
	sender := &recordingNotificationSender{}
	service := NewService(db, Options{EmailDelivery: sender, PublicURL: "https://app.example.com/"})
	now := time.Date(2026, 8, 14, 12, 0, 0, 0, time.UTC)
	service.now = func() time.Time { return now }
	_, err := service.UpdatePreferenceSettings(t.Context(), MuteActor{UserID: "user-1"}, PreferenceUpdate{Preferences: Preferences{TypePostReview: {InApp: true, EmailFrequency: EmailFrequencyDaily}}, DigestTime: "09:00", DigestTimezone: "UTC"})
	require.NoError(t, err)
	outcome, err := NewPostReviewOutcome(PostReviewFacts{RecipientUserID: "user-1", WorkspaceID: "workspace-1", PublicationID: "post-1", ReviewID: "review-1", State: "approved"})
	require.NoError(t, err)
	require.NoError(t, service.RecordWithDB(t.Context(), db, outcome))

	var jobs []models.Job
	require.NoError(t, db.NewSelect().Model(&jobs).Where("type = ?", JobTypeEmailDelivery).Scan(t.Context()))
	require.Len(t, jobs, 1)
	require.NoError(t, service.HandleJob(t.Context(), jobs[0].Type, jobs[0].Payload))
	require.Len(t, sender.messages, 1)
	require.Contains(t, sender.messages[0].Body, "https://app.example.com/publications/post-1?workspace_id=workspace-1")
}
