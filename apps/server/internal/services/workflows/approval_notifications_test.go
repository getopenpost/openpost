package workflows

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/telemetry"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func approvalTestService(t *testing.T) (*Service, workspaceaccess.ActorFacts) {
	t.Helper()
	s, actor := workflowTestService(t, actionFunc(approvalAction))
	s.SetNotificationService(notifications.NewService(s.db))
	return s, actor
}

func addApprover(t *testing.T, s *Service, userID, role string) {
	t.Helper()
	now := time.Now().UTC()
	_, err := s.db.NewInsert().Model(&models.User{ID: userID, Email: userID + "@example.com", PasswordHash: "hash", CreatedAt: now}).Exec(t.Context())
	require.NoError(t, err)
	_, err = s.db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "ws", UserID: userID, Role: role, Status: models.WorkspaceMemberStatusActive, CreatedAt: now}).Exec(t.Context())
	require.NoError(t, err)
}

func approvalAction(_ context.Context, input EffectRequest) (EffectResult, error) {
	if input.Kind == KindApproval {
		return EffectResult{Output: map[string]any{"publication_id": "post-1", "revision": 1, "text": "review me"}}, nil
	}
	return EffectResult{Output: map[string]any{"ok": true}}, nil
}

func notificationsFor(t *testing.T, s *Service, userID string) []models.UserNotification {
	t.Helper()
	rows := []models.UserNotification{}
	require.NoError(t, s.db.NewSelect().Model(&rows).
		Where("user_id = ? AND type = ?", userID, notifications.TypeWorkflowApproval).
		Order("created_at ASC").Scan(t.Context()))
	return rows
}

func noticesInState(t *testing.T, s *Service, userID, state string) []models.UserNotification {
	t.Helper()
	matching := []models.UserNotification{}
	for _, row := range notificationsFor(t, s, userID) {
		if strings.Contains(row.DedupKey, ":"+state) {
			matching = append(matching, row)
		}
	}
	return matching
}

func parkApproval(t *testing.T, s *Service, actor workspaceaccess.ActorFacts) Run {
	t.Helper()
	workflow := saveTestWorkflow(t, s, actor, []Step{
		{ID: "review", Kind: KindApproval, Inputs: map[string]Value{"publication_id": literal("post-1")}},
		{ID: "outcomes", Kind: KindFields, Inputs: map[string]Value{"fields": reference("review.publication_id")}},
	})
	run, err := s.Start(t.Context(), actor, "ws", workflow.ID, ModeLive, map[string]any{}, workflow.Revision)
	require.NoError(t, err)
	runJob(t, s, run.ID)
	awaiting, err := s.GetRun(t.Context(), actor, "ws", run.ID)
	require.NoError(t, err)
	require.Equal(t, StateApproval, awaiting.State)
	return awaiting
}

func storedRun(t *testing.T, s *Service, id string) runRecord {
	t.Helper()
	var record runRecord
	require.NoError(t, s.db.NewSelect().Model(&record).Where("id = ?", id).Scan(t.Context()))
	return record
}

func replayApprovalNotice(t *testing.T, s *Service, runID, state string) {
	t.Helper()
	var job models.Job
	require.NoError(t, s.db.NewSelect().Model(&job).Where("type = ? AND dedupe_key = ?", jobregistry.TypeWorkflowApprovalNotice, runID+":review:"+state).Scan(t.Context()))
	require.NoError(t, s.HandleJob(t.Context(), job.Type, job.Payload))
}

func TestParkedApprovalNotifiesClientsBecauseTheyCanApprove(t *testing.T) {
	t.Parallel()
	s, actor := approvalTestService(t)
	addApprover(t, s, "client", models.WorkspaceRoleApprover)

	run := parkApproval(t, s, actor)

	client := notificationsFor(t, s, "client")
	require.Len(t, client, 1)
	require.Contains(t, client[0].Href, "run="+run.ID)

	require.Empty(t, notificationsFor(t, s, "user"))
}

func TestParkedApprovalSkipsRolesThatCannotApprove(t *testing.T) {
	t.Parallel()
	s, actor := approvalTestService(t)
	addApprover(t, s, "editor", models.WorkspaceRoleEditor)
	addApprover(t, s, "viewer", models.WorkspaceRoleViewer)

	run := parkApproval(t, s, actor)

	for _, userID := range []string{"editor", "viewer"} {
		require.Empty(t, notificationsFor(t, s, userID), userID)
	}

	author := notificationsFor(t, s, "user")
	require.Len(t, author, 1)
	require.Contains(t, author[0].Href, "run="+run.ID)
}

// Demote after parking so the live run still passes its initial access check.
func TestWaitingAudienceMarksAnAuthorWhoCannotApprove(t *testing.T) {
	t.Parallel()
	s, actor := workflowTestService(t, actionFunc(approvalAction))
	run := parkApproval(t, s, actor)

	setMemberRole(t, s, actor.UserID, models.WorkspaceRoleEditor)
	record := storedRun(t, s, run.ID)
	recipients, err := s.approvalRecipients(t.Context(), record, notifications.ApprovalStateWaiting)
	require.NoError(t, err)
	require.Len(t, recipients, 1)
	require.Equal(t, actor.UserID, recipients[0].userID)
	require.Equal(t, notifications.ApprovalAudienceNoApprover, recipients[0].audience)
}

func TestParkedApprovalSkipsInactiveMembers(t *testing.T) {
	t.Parallel()
	s, actor := approvalTestService(t)
	addApprover(t, s, "gone", models.WorkspaceRoleApprover)
	_, err := s.db.NewUpdate().Model((*models.WorkspaceMember)(nil)).
		Set("status = ?", models.WorkspaceMemberStatusInactive).Where("user_id = ?", "gone").Exec(t.Context())
	require.NoError(t, err)

	parkApproval(t, s, actor)

	require.Empty(t, notificationsFor(t, s, "gone"))
}

func TestParkedApprovalNotifiesOncePerWait(t *testing.T) {
	t.Parallel()
	s, actor := approvalTestService(t)
	addApprover(t, s, "approver", models.WorkspaceRoleAdmin)

	run := parkApproval(t, s, actor)
	replayApprovalNotice(t, s, run.ID, "waiting")

	require.Len(t, notificationsFor(t, s, "approver"), 1)
}

func TestExpiredApprovalNotifiesApproversAndAuthor(t *testing.T) {
	t.Parallel()
	s, actor := approvalTestService(t)
	recorder := &telemetry.MemoryRecorder{}
	s.SetTelemetry(recorder)
	addApprover(t, s, "approver", models.WorkspaceRoleAdmin)
	addApprover(t, s, "client", models.WorkspaceRoleApprover)

	run := parkApproval(t, s, actor)
	require.Empty(t, notificationsFor(t, s, "user"))
	waitingAdmin := noticesInState(t, s, "approver", "waiting")
	require.Len(t, waitingAdmin, 1)
	require.Equal(t, "ws", waitingAdmin[0].WorkspaceID)
	require.Contains(t, waitingAdmin[0].Href, "run="+run.ID)

	_, err := s.db.NewUpdate().Model((*runRecord)(nil)).
		Set("created_at = ?", time.Now().UTC().Add(-MaxRunAge-time.Hour)).
		Where("id = ?", run.ID).Exec(t.Context())
	require.NoError(t, err)
	require.NoError(t, s.HandleJob(t.Context(), jobregistry.TypeWorkflowSweep, "{}"))

	stored := storedRun(t, s, run.ID)
	require.Equal(t, StateFailed, stored.State)

	for _, userID := range []string{"approver", "client"} {
		waiting := noticesInState(t, s, userID, "waiting")
		require.Len(t, waiting, 1)
		require.False(t, waiting[0].ReadAt.IsZero())
		require.NotContains(t, waiting[0].PayloadJSON, "Review post")
		require.Contains(t, waiting[0].Title, "expired")
		expired := noticesInState(t, s, userID, "expired")
		require.Len(t, expired, 1, userID)
		require.Contains(t, expired[0].Href, "run="+run.ID)
		require.Contains(t, expired[0].Title, "expired")
	}

	author := noticesInState(t, s, "user", "expired")
	require.Len(t, author, 1)
	require.Contains(t, author[0].Title, "Your post was not published")
	require.Contains(t, author[0].Href, "/publications/post-1")

	require.NoError(t, s.HandleJob(t.Context(), jobregistry.TypeWorkflowSweep, "{}"))
	for _, userID := range []string{"approver", "client", "user"} {
		require.Len(t, noticesInState(t, s, userID, "expired"), 1, userID)
	}
	require.Len(t, recorder.Events, 1)
	require.Equal(t, telemetry.EventWorkflowRunFinished, recorder.Events[0].Name)
	require.Equal(t, StateFailed, recorder.Events[0].Properties["outcome"])
}

func TestApprovalReminderFiresInsideTheReminderWindow(t *testing.T) {
	t.Parallel()
	s, actor := approvalTestService(t)
	addApprover(t, s, "approver", models.WorkspaceRoleAdmin)

	run := parkApproval(t, s, actor)

	require.NoError(t, s.sweep(t.Context()))
	require.Empty(t, noticesInState(t, s, "approver", "reminder"))

	_, err := s.db.NewUpdate().Model((*runRecord)(nil)).
		Set("created_at = ?", time.Now().UTC().Add(-MaxRunAge+48*time.Hour)).
		Where("id = ?", run.ID).Exec(t.Context())
	require.NoError(t, err)
	for range 2 {
		require.NoError(t, s.sweep(t.Context()))
		reminded := noticesInState(t, s, "approver", "reminder")
		require.Len(t, reminded, 1)
		require.Contains(t, reminded[0].Body, "2 days")
	}
}

func TestParkedApprovalSurvivesAPoisonedRecipient(t *testing.T) {
	t.Parallel()
	s, actor := approvalTestService(t)
	addApprover(t, s, "approver", models.WorkspaceRoleAdmin)
	addApprover(t, s, "broken", models.WorkspaceRoleApprover)

	_, err := s.db.NewInsert().Model(&models.UserNotificationPreference{
		UserID: "broken", PreferencesJSON: "42", UpdatedAt: time.Now().UTC(),
	}).Exec(t.Context())
	require.NoError(t, err)

	run := parkApproval(t, s, actor)
	require.Equal(t, StateApproval, run.State)
	require.Len(t, notificationsFor(t, s, "approver"), 1)
	require.Empty(t, notificationsFor(t, s, "broken"))
}

func TestExpiryBatchIsNotStoppedByOneRun(t *testing.T) {
	t.Parallel()
	s, actor := approvalTestService(t)
	addApprover(t, s, "approver", models.WorkspaceRoleAdmin)

	first := parkApproval(t, s, actor)
	second := parkApproval(t, s, actor)

	_, err := s.db.NewUpdate().Model((*runRecord)(nil)).
		Set("created_at = ?", time.Now().UTC().Add(-MaxRunAge-time.Hour)).
		Where("id IN (?)", bun.List([]string{first.ID, second.ID})).Exec(t.Context())
	require.NoError(t, err)

	_, err = s.db.ExecContext(t.Context(), fmt.Sprintf(`CREATE FUNCTION reject_one_expiry() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN RAISE EXCEPTION 'expiry unavailable'; END $$;
 CREATE TRIGGER reject_one_expiry BEFORE UPDATE OF state ON workflow_runs FOR EACH ROW
 WHEN (OLD.id = '%s' AND NEW.state = 'failed') EXECUTE FUNCTION reject_one_expiry()`, first.ID))
	require.NoError(t, err)
	require.ErrorContains(t, s.sweep(t.Context()), "expiry unavailable")

	stored := storedRun(t, s, second.ID)
	require.Equal(t, StateFailed, stored.State)
	require.Len(t, noticesInState(t, s, "approver", "expired"), 1)
	blocked := storedRun(t, s, first.ID)
	require.Equal(t, StateApproval, blocked.State)
}

func TestExpirySweepReachesPastFirstPage(t *testing.T) {
	t.Parallel()
	s, actor := approvalTestService(t)
	original := storedRun(t, s, parkApproval(t, s, actor).ID)
	s.SetNotificationService(nil)
	original.CreatedAt = time.Now().UTC().Add(-MaxRunAge - time.Hour)
	records := make([]runRecord, 101)
	for i := range records {
		records[i] = original
		records[i].ID = fmt.Sprintf("expired-%03d", i)
	}
	_, err := s.db.NewInsert().Model(&records).Exec(t.Context())
	require.NoError(t, err)
	require.NoError(t, s.sweep(t.Context()))
	count, err := s.db.NewSelect().Model((*runRecord)(nil)).Where("state = ?", StateFailed).Count(t.Context())
	require.NoError(t, err)
	require.EqualValues(t, len(records), count)
}

func TestExpireApprovalWaitRequiresTheCurrentRevision(t *testing.T) {
	t.Parallel()
	s, actor := approvalTestService(t)
	addApprover(t, s, "approver", models.WorkspaceRoleAdmin)

	run := parkApproval(t, s, actor)

	stale := storedRun(t, s, run.ID)
	stale.Revision-- // a reader that saw the row before it parked

	expired, err := s.expireApprovalWait(t.Context(), stale, time.Now().UTC())
	require.NoError(t, err)
	require.False(t, expired, "a stale revision must not expire the wait")

	stored := storedRun(t, s, run.ID)
	require.Equal(t, StateApproval, stored.State)

	expired, err = s.expireApprovalWait(t.Context(), stored, time.Now().UTC())
	require.NoError(t, err)
	require.True(t, expired)
}

func TestApprovingResolvesTheOtherApproversNotices(t *testing.T) {
	t.Parallel()
	s, actor := approvalTestService(t)
	addApprover(t, s, "approver", models.WorkspaceRoleAdmin)
	addApprover(t, s, "client", models.WorkspaceRoleApprover)

	run := parkApproval(t, s, actor)
	require.Len(t, notificationsFor(t, s, "client"), 1)

	clientActor := workspaceaccess.ActorFacts{UserID: "client"}
	_, err := s.Approve(t.Context(), clientActor, "ws", run.ID, run.Revision, 1)
	require.NoError(t, err)

	rows := notificationsFor(t, s, "approver")
	require.Len(t, rows, 1)
	require.False(t, rows[0].ReadAt.IsZero(), "the stale notice must be resolved")
	require.Contains(t, rows[0].Title, "already decided")
	require.NotContains(t, rows[0].Body, "Someone else")
	require.NotContains(t, rows[0].PayloadJSON, "Review post")
}

func TestApprovalRemindersReachBeyondFirstBatch(t *testing.T) {
	t.Parallel()
	s, actor := approvalTestService(t)
	run := parkApproval(t, s, actor)
	original := storedRun(t, s, run.ID)
	now := time.Now().UTC()
	for index := range 101 {
		record := original
		record.ID = fmt.Sprintf("reminder-%03d", index)
		record.CreatedAt = now.Add(-MaxRunAge + 48*time.Hour)
		_, err := s.db.NewInsert().Model(&record).Exec(t.Context())
		require.NoError(t, err)
	}
	require.NoError(t, s.sweep(t.Context()))
	require.Len(t, noticesInState(t, s, "user", "reminder"), 101)
	require.NoError(t, s.sweep(t.Context()))
	require.Len(t, noticesInState(t, s, "user", "reminder"), 101)
}

func TestApprovalResolutionIncludesFormerApprovers(t *testing.T) {
	t.Parallel()
	s, actor := approvalTestService(t)
	addApprover(t, s, "client", models.WorkspaceRoleApprover)
	addApprover(t, s, "approver", models.WorkspaceRoleAdmin)
	run := parkApproval(t, s, actor)
	setMemberRole(t, s, "client", models.WorkspaceRoleViewer)
	_, err := s.Cancel(t.Context(), actor, "ws", run.ID, run.Revision)
	require.NoError(t, err)
	for _, userID := range []string{"client", "approver"} {
		rows := notificationsFor(t, s, userID)
		require.Len(t, rows, 1, userID)
		require.False(t, rows[0].ReadAt.IsZero(), userID)
		require.NotContains(t, rows[0].PayloadJSON, "Review post", userID)
	}
}

func TestApprovalExpiryNotificationRetriesAfterRecipientFailure(t *testing.T) {
	t.Parallel()
	s, actor := approvalTestService(t)
	addApprover(t, s, "approver", models.WorkspaceRoleApprover)
	run := parkApproval(t, s, actor)
	_, err := s.db.NewInsert().Model(&models.UserNotificationPreference{
		UserID: "approver", PreferencesJSON: "42", UpdatedAt: time.Now().UTC(),
	}).Exec(t.Context())
	require.NoError(t, err)
	_, err = s.db.NewUpdate().Model((*runRecord)(nil)).Set("created_at = ?", time.Now().UTC().Add(-MaxRunAge-time.Hour)).Where("id = ?", run.ID).Exec(t.Context())
	require.NoError(t, err)
	require.NoError(t, s.sweep(t.Context()))
	require.Empty(t, noticesInState(t, s, "approver", "expired"))
	require.Len(t, noticesInState(t, s, "user", "expired"), 1, "a poisoned recipient must not block healthy recipients")
	_, err = s.db.NewDelete().Model((*models.UserNotificationPreference)(nil)).Where("user_id = ?", "approver").Exec(t.Context())
	require.NoError(t, err)
	replayApprovalNotice(t, s, run.ID, "expired")
	require.Len(t, noticesInState(t, s, "approver", "expired"), 1)
	require.Len(t, noticesInState(t, s, "user", "expired"), 1)
}

func TestDelayedApprovalNoticeDoesNotReopenDecidedWait(t *testing.T) {
	t.Parallel()
	s, actor := approvalTestService(t)
	run := parkApproval(t, s, actor)
	_, err := s.db.NewDelete().Model((*models.UserNotification)(nil)).Where("workspace_id = ?", "ws").Exec(t.Context())
	require.NoError(t, err)
	_, err = s.Cancel(t.Context(), actor, "ws", run.ID, run.Revision)
	require.NoError(t, err)
	replayApprovalNotice(t, s, run.ID, "waiting")
	require.Empty(t, notificationsFor(t, s, "user"))
}

func TestApprovalRecipientRechecksRoleBeforeDelivery(t *testing.T) {
	t.Parallel()
	s, actor := approvalTestService(t)
	addApprover(t, s, "client", models.WorkspaceRoleApprover)
	run := parkApproval(t, s, actor)
	record := storedRun(t, s, run.ID)
	_, err := s.db.NewDelete().Model((*models.UserNotification)(nil)).Where("user_id = ?", "client").Exec(t.Context())
	require.NoError(t, err)
	setMemberRole(t, s, "client", models.WorkspaceRoleViewer)
	require.NoError(t, s.deliverApprovalNoticeToRecipient(t.Context(), record, "review", notifications.ApprovalStateWaiting,
		approvalRecipient{userID: "client", audience: notifications.ApprovalAudienceApprover}))
	require.Empty(t, notificationsFor(t, s, "client"))
}

func TestApprovedNoticeRetainsDecisionAfterRunEnds(t *testing.T) {
	t.Parallel()
	for _, state := range []string{StateFailed, StateCancelled} {
		t.Run(state, func(t *testing.T) {
			s, actor := approvalTestService(t)
			run := parkApproval(t, s, actor)
			approved, err := s.Approve(t.Context(), actor, "ws", run.ID, run.Revision, 1)
			require.NoError(t, err)
			if state == StateCancelled {
				_, err = s.Cancel(t.Context(), actor, "ws", run.ID, approved.Revision)
			} else {
				_, err = s.db.NewUpdate().Model((*runRecord)(nil)).Set("state = ?, error = ?, current_step_id = ?", state, "Later step failed", "outcomes").Where("id = ?", run.ID).Exec(t.Context())
			}
			require.NoError(t, err)
			replayApprovalNotice(t, s, run.ID, "resolved")
			rows := notificationsFor(t, s, "user")
			require.Len(t, rows, 1)
			require.Contains(t, rows[0].Title, "decided")
			require.NotContains(t, rows[0].Title, "expired")
			require.NotContains(t, rows[0].Title, "cancelled")
		})
	}
}
