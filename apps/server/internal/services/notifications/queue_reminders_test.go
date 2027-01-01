package notifications

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/workspaceaccess/authoritytest"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func TestQueueReminderAfterSSOBecomesRequired(t *testing.T) {
	db := notificationsTestDB(t)
	now := time.Date(2026, 9, 5, 9, 0, 0, 0, time.UTC)
	sender := &recordingNotificationSender{}
	service := NewService(db, Options{EmailDelivery: sender, PublicURL: "https://app.openpost.test"})
	service.now = func() time.Time { return now }
	seedQueueReminderWorkspace(t, db, now)
	_, err := service.UpdateQueueReminderSettings(t.Context(), MuteActor{UserID: "user-1"}, "workspace-1", QueueReminderUpdate{LowRunwayEnabled: true, RunwayDays: 7})
	require.NoError(t, err)
	authoritytest.RequireSSO(t, db, "organization-1", "user-1")
	require.NoError(t, service.RunQueueReminderSweep(t.Context()))
	jobs := queueReminderEmailJobs(t, db)
	require.Len(t, jobs, 1)
	require.NoError(t, service.HandleJob(t.Context(), jobs[0].Type, jobs[0].Payload))
	require.Len(t, sender.messages, 1)
}

func TestQueueReminderEmailRechecksRecoveredQueueBeforeDelivery(t *testing.T) {
	db := notificationsTestDB(t)
	now := time.Date(2026, 9, 5, 9, 0, 0, 0, time.UTC)
	sender := &recordingNotificationSender{}
	service := NewService(db, Options{EmailDelivery: sender, PublicURL: "https://app.openpost.test"})
	service.now = func() time.Time { return now }
	seedQueueReminderWorkspace(t, db, now)
	_, err := service.UpdateQueueReminderSettings(t.Context(), MuteActor{UserID: "user-1"}, "workspace-1", QueueReminderUpdate{
		LowRunwayEnabled: true, RunwayDays: 7,
	})
	require.NoError(t, err)

	require.NoError(t, service.RunQueueReminderSweep(t.Context()))
	job := queueReminderEmailJobs(t, db)[0]
	seedQueuedPublication(t, db, "recovered", now.Add(14*24*time.Hour))
	require.NoError(t, service.HandleJob(t.Context(), job.Type, job.Payload))
	require.Empty(t, sender.messages)
}

func TestQueueReminderSettingsRequireActiveMembershipAndPropagateAuthorizationErrors(t *testing.T) {
	db := notificationsTestDB(t)
	service := NewService(db, Options{})
	_, err := db.NewUpdate().Model((*models.WorkspaceMember)(nil)).Set("status = ?", models.WorkspaceMemberStatusInactive).Where("workspace_id = ? AND user_id = ?", "workspace-1", "user-1").Exec(t.Context())
	require.NoError(t, err)

	_, err = service.GetQueueReminderSettings(t.Context(), MuteActor{UserID: "user-1"}, "workspace-1")
	require.ErrorIs(t, err, ErrQueueReminderAccess)

	_, err = db.ExecContext(t.Context(), "DROP TABLE workspace_members")
	require.NoError(t, err)
	_, err = service.GetQueueReminderSettings(t.Context(), MuteActor{UserID: "user-1"}, "workspace-1")
	require.Error(t, err)
	require.NotErrorIs(t, err, ErrQueueReminderAccess)
}

func seedQueueReminderWorkspace(t *testing.T, db *bun.DB, now time.Time) {
	t.Helper()
	_, err := db.NewInsert().Model(&models.SocialAccount{
		ID: "account-1", WorkspaceID: "workspace-1", Platform: "x", AccountID: "x-account-1", AccessTokenEnc: []byte("ciphertext"), IsActive: true,
	}).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.WorkspaceActivation{
		ID: "activation:workspace-1", WorkspaceID: "workspace-1", PublicationID: "queued", CreatedAt: now,
	}).Exec(t.Context())
	require.NoError(t, err)
	seedQueuedPublication(t, db, "queued", now.Add(3*24*time.Hour))
}

func seedQueuedPublication(t *testing.T, db *bun.DB, id string, runAt time.Time) {
	t.Helper()
	publication := &models.Publication{
		ID: id, WorkspaceID: "workspace-1", CreatedByID: "user-1", SourceText: id,
		SourceContent: id, Status: models.PublicationStatusScheduled, ScheduledAt: runAt,
		ActualRunAt: runAt, MetadataJSON: "{}", ReleasePlanJSON: "{}", CreatedAt: runAt.Add(-time.Hour), UpdatedAt: runAt.Add(-time.Hour),
	}
	_, err := db.NewInsert().Model(publication).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Rendition{
		ID: "rendition-" + id, PublicationID: id, SocialAccountID: "account-1", Platform: "x",
		Body: id, SettingsJSON: "{}", Status: models.RenditionStatusScheduled, CreatedAt: runAt.Add(-time.Hour), UpdatedAt: runAt.Add(-time.Hour),
	}).Exec(t.Context())
	require.NoError(t, err)
}

func queueReminderEmailJobs(t *testing.T, db *bun.DB) []models.Job {
	t.Helper()
	var jobs []models.Job
	require.NoError(t, db.NewSelect().Model(&jobs).
		Where("type = ?", jobregistry.TypeNotificationEmail).
		Where("payload::text LIKE ?", "%queue_reminder%").
		Order("run_at ASC", "id ASC").Scan(t.Context()))
	return jobs
}

func TestRunQueueReminderSweepContinuesAfterSubscriptionFailure(t *testing.T) {
	db := notificationsTestDB(t)
	ctx := t.Context()
	now := time.Date(2026, 9, 5, 9, 0, 0, 0, time.UTC)
	sender := &recordingNotificationSender{}
	service := NewService(db, Options{EmailDelivery: sender, PublicURL: "https://app.openpost.test"})
	service.now = func() time.Time { return now }

	seedQueueReminderWorkspace(t, db, now)
	// Add user-1 to workspace-2 and activate workspace-2 with low runway too.
	for _, row := range []any{
		&models.WorkspaceMember{WorkspaceID: "workspace-2", UserID: "user-1", Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive},
		&models.SocialAccount{ID: "account-2", WorkspaceID: "workspace-2", Platform: "x", AccountID: "x-account-2", AccessTokenEnc: []byte("ciphertext"), IsActive: true},
		&models.WorkspaceActivation{ID: "activation:workspace-2", WorkspaceID: "workspace-2", PublicationID: "queued-2", CreatedAt: now},
		&models.Publication{
			ID: "queued-2", WorkspaceID: "workspace-2", CreatedByID: "user-1", SourceText: "queued-2",
			SourceContent: "queued-2", Status: models.PublicationStatusScheduled, ScheduledAt: now.Add(3 * 24 * time.Hour),
			ActualRunAt: now.Add(3 * 24 * time.Hour), MetadataJSON: "{}", ReleasePlanJSON: "{}", CreatedAt: now, UpdatedAt: now,
		},
		&models.Rendition{
			ID: "rendition-queued-2", PublicationID: "queued-2", SocialAccountID: "account-2", Platform: "x",
			Body: "queued-2", SettingsJSON: "{}", Status: models.RenditionStatusScheduled, CreatedAt: now, UpdatedAt: now,
		},
	} {
		_, err := db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}
	for _, ws := range []string{"workspace-1", "workspace-2"} {
		_, err := service.UpdateQueueReminderSettings(ctx, MuteActor{UserID: "user-1"}, ws, QueueReminderUpdate{
			LowRunwayEnabled: true, RunwayDays: 7,
		})
		require.NoError(t, err)
	}

	_, err := db.ExecContext(ctx, `
		CREATE FUNCTION fail_ws1_reminder() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN
			IF NEW.type = 'notification_email' AND NEW.payload->>'workspace_id' = 'workspace-1' THEN
				RAISE EXCEPTION 'forced reminder enqueue failure';
			END IF;
			RETURN NEW;
		END;
		$$;
		CREATE TRIGGER fail_ws1_reminder_trg
			BEFORE INSERT ON jobs FOR EACH ROW EXECUTE FUNCTION fail_ws1_reminder();
	`)
	require.NoError(t, err)

	err = service.RunQueueReminderSweep(ctx)
	require.ErrorContains(t, err, "forced reminder enqueue failure")

	jobs := queueReminderEmailJobs(t, db)
	require.Len(t, jobs, 1, "later workspace reminder must still enqueue after workspace-1 fails")
	require.Contains(t, jobs[0].Payload, `"workspace_id": "workspace-2"`)
}
