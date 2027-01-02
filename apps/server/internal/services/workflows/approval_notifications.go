package workflows

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log"
	"math"
	"strings"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

const approvalExpiredMessage = "The approval expired after 30 days."

type approvalRecipient struct {
	userID   string
	audience string
}

// Only fall back to the author when nobody else can review. On expiry
// always include them once, with the author's version of the notice.
func (s *Service) approvalRecipients(ctx context.Context, record runRecord, state string) ([]approvalRecipient, error) {
	roles := workspaceaccess.RolesMeetingLevel(approvalLevel(decodeRunResults(record)))
	var ids []string
	if err := s.db.NewSelect().Model((*models.WorkspaceMember)(nil)).Column("user_id").
		Where("workspace_id = ? AND status = ?", record.WorkspaceID, models.WorkspaceMemberStatusActive).
		Where("role IN (?)", bun.List(roles)).
		Order("created_at ASC", "user_id ASC").Scan(ctx, &ids); err != nil {
		return nil, err
	}
	author := runAuthor(record)
	audience := notifications.ApprovalAudienceNoApprover
	recipients := make([]approvalRecipient, 0, len(ids)+1)
	for _, id := range ids {
		userID := strings.TrimSpace(id)
		switch userID {
		case "":
			continue
		case author:
			audience = notifications.ApprovalAudienceApprover
		default:
			recipients = append(recipients, approvalRecipient{userID: userID, audience: notifications.ApprovalAudienceApprover})
		}
	}
	if author != "" && (len(recipients) == 0 || state == notifications.ApprovalStateExpired) {
		if state == notifications.ApprovalStateExpired {
			audience = notifications.ApprovalAudienceAuthor
		}
		recipients = append(recipients, approvalRecipient{userID: author, audience: audience})
	}
	return recipients, nil
}

func runAuthor(record runRecord) string {
	var authority workspaceaccess.StoredAuthority
	if err := json.Unmarshal([]byte(record.AuthorityJSON), &authority); err != nil {
		return ""
	}
	return strings.TrimSpace(authority.UserID)
}

func parkedApproval(results []StepResult) (StepResult, bool) {
	for index := len(results) - 1; index >= 0; index-- {
		if results[index].State == StateApproval {
			return results[index], true
		}
	}
	return StepResult{}, false
}

func decodeRunResults(record runRecord) []StepResult {
	results := []StepResult{}
	if err := json.Unmarshal([]byte(record.ResultsJSON), &results); err != nil {
		return nil
	}
	return results
}

func approvalPublicationID(result StepResult) string {
	publicationID, _ := result.Inputs["publication_id"].(string)
	return strings.TrimSpace(publicationID)
}

func approvalDaysLeft(clock, now time.Time) int {
	remaining := clock.Add(MaxRunAge).Sub(now)
	return max(0, int(math.Ceil(remaining.Hours()/24)))
}

func (s *Service) enqueueApprovalNotice(ctx context.Context, db bun.IDB, record runRecord, stepID, state string) error {
	if s.notifications == nil {
		return nil
	}
	payload, err := marshalControlJSON(map[string]string{"run_id": record.ID, "step_id": stepID, "state": state})
	if err != nil {
		return err
	}
	return enqueue(ctx, db, jobregistry.TypeWorkflowApprovalNotice, record.WorkspaceID,
		record.ID+":"+stepID+":"+state, string(payload), time.Now().UTC())
}

// Deliver only after commit. A job retries transitions and sweeps retry reminders.
func (s *Service) tryApprovalNotice(ctx context.Context, record runRecord, state string) {
	if err := s.deliverApprovalNotice(ctx, record.ID, record.CurrentStepID, state); err != nil {
		log.Printf("Failed to deliver %s approval notice for run %s: %v", state, record.ID, err)
	}
}

// Each recipient commits independently. A poisoned preference cannot prevent
// healthy recipients receiving the notice, and the job retries failed delivery.
func (s *Service) deliverApprovalNotice(ctx context.Context, runID, stepID, state string) error {
	if s.notifications == nil {
		return nil
	}
	var record runRecord
	if err := s.db.NewSelect().Model(&record).Where("id = ?", runID).Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return err
	}
	if state == "resolved" || state == notifications.ApprovalStateExpired {
		if err := s.resolveApprovalNoticeDelivery(ctx, &record, stepID, state); err != nil {
			return err
		}
		if state == "resolved" {
			return nil
		}
	}

	recipients, err := s.approvalRecipients(ctx, record, state)
	if err != nil {
		return err
	}
	var failures []error
	for _, recipient := range recipients {
		err := s.deliverApprovalNoticeToRecipient(ctx, record, stepID, state, recipient)
		if err != nil {
			failures = append(failures, err)
		}
	}
	return errors.Join(failures...)
}

func (s *Service) resolveApprovalNoticeDelivery(ctx context.Context, record *runRecord, stepID, state string) error {
	return organizationguard.WithWorkspace(ctx, s.db, record.WorkspaceID, func(ctx context.Context, tx bun.IDB) error {
		if err := tx.NewSelect().Model(record).Where("id = ?", record.ID).Scan(ctx); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return nil
			}
			return err
		}
		if state == notifications.ApprovalStateExpired && !approvalNoticeIsCurrent(*record, stepID, state) {
			return nil
		}
		if record.State == StateApproval && record.CurrentStepID == stepID {
			return nil
		}
		return s.resolveApprovalNotices(ctx, tx, *record, stepID)
	})
}

func approvalNoticeIsCurrent(record runRecord, stepID, state string) bool {
	if state == notifications.ApprovalStateExpired {
		return record.State == StateFailed && record.Error == approvalExpiredMessage
	}
	return record.State == StateApproval && record.CurrentStepID == stepID
}

func (s *Service) deliverApprovalNoticeToRecipient(ctx context.Context, record runRecord, stepID, state string, recipient approvalRecipient) error {
	return organizationguard.WithWorkspace(ctx, s.db, record.WorkspaceID, func(ctx context.Context, tx bun.IDB) error {
		var current runRecord
		if err := tx.NewSelect().Model(&current).Where("id = ?", record.ID).Scan(ctx); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return nil
			}
			return err
		}
		if !approvalNoticeIsCurrent(current, stepID, state) {
			return nil
		}
		// Recheck membership while holding the same fence as workspace changes.
		results := decodeRunResults(current)
		membership := tx.NewSelect().Model((*models.WorkspaceMember)(nil)).
			Where("workspace_id = ? AND user_id = ? AND status = ?", current.WorkspaceID, recipient.userID, models.WorkspaceMemberStatusActive)
		if recipient.audience == notifications.ApprovalAudienceApprover {
			membership = membership.Where("role IN (?)", bun.List(workspaceaccess.RolesMeetingLevel(approvalLevel(results))))
		}
		active, err := membership.Exists(ctx)
		if err != nil || !active {
			return err
		}
		step := findResult(results, stepID)
		if step == nil || stepID == "" {
			return nil
		}
		policy, err := loadAIPolicy(ctx, tx, current.ID)
		if err != nil {
			return err
		}
		outcome, err := notifications.NewWorkflowApprovalOutcome(notifications.WorkflowApprovalFacts{
			RecipientUserID: recipient.userID, WorkspaceID: current.WorkspaceID, RunID: current.ID, StepID: stepID,
			State: state, Audience: recipient.audience, PublicationID: approvalPublicationID(*step), EngagementID: commentApprovalID(*step),
			WorkflowName: current.WorkflowName, DaysLeft: approvalDaysLeft(policy.clock(current), time.Now().UTC()),
		})
		if err != nil {
			return err
		}
		return s.notifications.RecordWithDB(ctx, tx, outcome)
	})
}

// The notification dedup key makes repeated sweeps idempotent.
func (s *Service) remindApprovals(ctx context.Context, now time.Time) error {
	if s.notifications == nil {
		return nil
	}
	cutoff := now.Add(-MaxRunAge).Add(ReminderLead)
	var cursorTime time.Time
	cursorID := ""
	for {
		reminding := []runRecord{}
		query := s.db.NewSelect().Model(&reminding).Column("id", "current_step_id", "created_at").
			Where("state = ? AND created_at <= ?", StateApproval, cutoff).
			Where(runClock+" <= ? AND "+runClock+" >= ?", cutoff, now.Add(-MaxRunAge)).
			Order("created_at ASC", "id ASC").Limit(100)
		if cursorID != "" {
			query = query.Where("(created_at, id) > (?, ?)", cursorTime, cursorID)
		}
		if err := query.Scan(ctx); err != nil {
			return err
		}
		for _, run := range reminding {
			s.tryApprovalNotice(ctx, run, notifications.ApprovalStateReminder)
		}
		if len(reminding) < 100 {
			break
		}
		last := reminding[len(reminding)-1]
		cursorTime, cursorID = last.CreatedAt, last.ID
	}

	return nil
}

func (s *Service) expireApprovalWait(ctx context.Context, record runRecord, now time.Time) (bool, error) {
	expired := false
	err := organizationguard.WithWorkspace(ctx, s.db, record.WorkspaceID, func(ctx context.Context, tx bun.IDB) error {
		updated, err := tx.NewUpdate().Model((*runRecord)(nil)).
			Set("state = ?, error = ?, revision = revision + 1, updated_at = ?", StateFailed, approvalExpiredMessage, now).
			Where("id = ? AND state = ? AND revision = ?", record.ID, StateApproval, record.Revision).Exec(ctx)
		if err != nil {
			return err
		}
		if affected, _ := updated.RowsAffected(); affected != 1 {
			return nil
		}
		expired = true
		return s.enqueueApprovalNotice(ctx, tx, record, record.CurrentStepID, notifications.ApprovalStateExpired)
	})
	if err != nil || !expired {
		return expired, err
	}
	s.tryApprovalNotice(ctx, record, notifications.ApprovalStateExpired)
	return true, nil
}

// Resolve by the original dedup keys even if the recipients have since lost access.
func (s *Service) resolveApprovalNotices(ctx context.Context, db bun.IDB, record runRecord, stepID string) error {
	if stepID == "" {
		return nil
	}
	keys := []string{
		notifications.WorkflowApprovalDedupKey(record.ID, stepID, notifications.ApprovalStateWaiting),
		notifications.WorkflowApprovalDedupKey(record.ID, stepID, notifications.ApprovalStateReminder),
	}
	recipients := []string{}
	if err := db.NewSelect().Model((*models.UserNotification)(nil)).ColumnExpr("DISTINCT user_id").
		Where("workspace_id = ? AND dedup_key IN (?)", record.WorkspaceID, bun.List(keys)).Scan(ctx, &recipients); err != nil {
		return err
	}
	title, body := "Approval already decided", "This approval was decided, so there is nothing left to review."
	switch record.State {
	case StateFailed:
		if record.Error == approvalExpiredMessage && record.CurrentStepID == stepID {
			title, body = "Approval expired", "The approval window closed, so there is nothing left to review."
		}
	case StateCancelled:
		if step, ok := parkedApproval(decodeRunResults(record)); ok && step.StepID == stepID {
			title, body = "Approval cancelled", "This workflow was cancelled, so there is nothing left to review."
		}
	}

	return s.notifications.ResolveByDedupKeys(ctx, db, recipients, keys,
		title, body)
}

func approvalLevel(results []StepResult) workspaceaccess.Level {
	step, ok := parkedApproval(results)
	if ok && isCommentReply(step.Kind) {
		return workspaceaccess.LevelAdminister
	}
	return workspaceaccess.LevelApprove
}
func commentApprovalID(step StepResult) string {
	if isCommentReply(step.Kind) {
		id, _ := step.Inputs["engagement_id"].(string)
		return id
	}
	return ""
}
