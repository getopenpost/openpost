package engagement

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/stretchr/testify/require"
)

func TestPersistEngagementCommentsExcludesOwnRepliesAndDedupesNotifications(t *testing.T) {
	t.Parallel()
	s := admissionTestService(t)
	s.notifications = notifications.NewService(s.db)
	now := time.Now().UTC().Truncate(time.Second)

	_, err := s.db.NewUpdate().Model((*models.SocialAccount)(nil)).
		Set("platform = 'instagram'").
		Set("account_id = '17841400000000123'").
		Set("account_username = 'openpost'").
		Where("id = 'a'").Exec(t.Context())
	require.NoError(t, err)
	_, err = s.db.NewUpdate().Model((*models.Rendition)(nil)).
		Set("platform = 'instagram'").
		Set("target_key = 'instagram'").
		Set("external_id = 'media-1'").
		Where("id = 'r'").Exec(t.Context())
	require.NoError(t, err)
	_, err = s.db.NewDelete().Model((*models.EngagementItem)(nil)).Where("id = 'c'").Exec(t.Context())
	require.NoError(t, err)

	// Record an accepted OpenPost reply receipt whose provider reply omits all author fields.
	_, err = s.db.NewInsert().Model(&models.ProviderWriteAttempt{
		ID:                 "attempt-reply-1",
		OperationID:        "engagement:reply-1",
		AttemptNumber:      1,
		WorkspaceID:        "w",
		SocialAccountID:    "a",
		TargetKey:          "instagram",
		Provider:           "instagram",
		Operation:          "engagement_reply",
		PayloadFingerprint: "sha256:reply1",
		Status:             "accepted",
		SubmissionState:    "accepted",
		RetrySafety:        "never",
		ExternalID:         "reply-via-openpost",
		CreatedAt:          now,
		UpdatedAt:          now,
	}).Exec(t.Context())
	require.NoError(t, err)

	// Seed a stale row from an earlier buggy sync to verify it gets cleaned up.
	_, err = s.db.NewInsert().Model(&models.EngagementItem{
		ID:              "stale-own-row",
		WorkspaceID:     "w",
		RenditionID:     "r",
		SocialAccountID: "a",
		Platform:        "instagram",
		RemoteID:        "reply-via-openpost",
		NativeRemoteID:  "reply-via-openpost",
		Body:            "Thanks for commenting!",
		LastSeenAt:      now.Add(-10 * time.Minute),
		CreatedAt:       now.Add(-10 * time.Minute),
		UpdatedAt:       now.Add(-10 * time.Minute),
	}).Exec(t.Context())
	require.NoError(t, err)

	var account models.SocialAccount
	require.NoError(t, s.db.NewSelect().Model(&account).Where("id = 'a'").Scan(t.Context()))
	var rendition models.Rendition
	require.NoError(t, s.db.NewSelect().Model(&rendition).Where("id = 'r'").Scan(t.Context()))
	var publication models.Publication
	require.NoError(t, s.db.NewSelect().Model(&publication).Where("id = 'p'").Scan(t.Context()))

	comments := []platform.Comment{
		// Case 1: duplicate in the same poll — top-level with IsOurs=true, nested reply with empty author & IsOurs=false.
		{ID: "reply-dup", AuthorID: "17841400000000123", AuthorName: "openpost", Text: "Duplicate reply", IsOurs: true},
		{ID: "reply-dup", ParentID: "fan-comment", Text: "Duplicate reply", IsOurs: false},
		// Case 2: reply sent via OpenPost where Instagram omitted both from and username.
		{ID: "reply-via-openpost", ParentID: "fan-comment", Text: "Thanks for commenting!", IsOurs: false},
		// Case 3: native Instagram reply where from.id differs (e.g. app-scoped IGSID) but username matches our handle.
		{ID: "reply-ig-login", ParentID: "fan-comment", AuthorID: "260000000999", AuthorName: "OpenPost", Text: "Native IG reply", IsOurs: false},
		// Case 4: genuine fan comment.
		{ID: "fan-comment", AuthorID: "fan-1", AuthorName: "fan", Text: "Love this!", IsOurs: false},
	}

	require.NoError(t, s.persistEngagementComments(t.Context(), rendition, account, publication, comments, now))

	var items []models.EngagementItem
	require.NoError(t, s.db.NewSelect().Model(&items).Where("social_account_id = 'a'").Scan(t.Context()))
	require.Len(t, items, 1, "only the genuine fan comment should remain in the inbox")
	require.Equal(t, "fan-comment", items[0].RemoteID)

	notifCount, err := s.db.NewSelect().Model((*models.UserNotification)(nil)).Where("user_id = 'u' AND type = ?", notifications.TypeNewEngagement).Count(t.Context())
	require.NoError(t, err)
	require.Equal(t, int64(1), notifCount, "only one engagement notification should be emitted")

	// Archive and mark the fan comment as read, then sync again 10 minutes later.
	read, archived := true, true
	require.NoError(t, s.SetEngagementState(t.Context(), Actor{UserID: "u"}, "w", []string{items[0].ID}, StateChange{Read: &read, Archived: &archived}))
	require.NoError(t, s.persistEngagementComments(t.Context(), rendition, account, publication, comments, now.Add(10*time.Minute)))

	var after []models.EngagementItem
	require.NoError(t, s.db.NewSelect().Model(&after).Where("social_account_id = 'a'").Scan(t.Context()))
	require.Len(t, after, 1)
	require.Equal(t, items[0].ID, after[0].ID)
	require.False(t, after[0].ReadAt.IsZero(), "read state must survive subsequent syncs")
	require.False(t, after[0].ArchivedAt.IsZero(), "archived state must survive subsequent syncs")

	// Even if a fan comment row were ever deleted and re-inserted with a new UUID,
	// notification deduplication is anchored to (social_account_id, native_remote_id).
	_, err = s.db.NewDelete().Model((*models.EngagementItem)(nil)).Where("id = ?", items[0].ID).Exec(t.Context())
	require.NoError(t, err)
	require.NoError(t, s.persistEngagementComments(t.Context(), rendition, account, publication, comments, now.Add(20*time.Minute)))

	notifCount, err = s.db.NewSelect().Model((*models.UserNotification)(nil)).Where("user_id = 'u' AND type = ?", notifications.TypeNewEngagement).Count(t.Context())
	require.NoError(t, err)
	require.Equal(t, int64(1), notifCount, "re-persisting the same provider comment must never re-notify")
}
