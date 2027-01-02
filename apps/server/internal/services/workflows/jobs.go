package workflows

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"time"

	"github.com/openpost/backend/internal/bytebudget"
	"github.com/openpost/backend/internal/idempotency"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

func enqueueRun(ctx context.Context, db bun.IDB, record runRecord, runAt time.Time) error {
	payload, err := marshalControlJSON(map[string]string{"run_id": record.ID})
	if err != nil {
		return err
	}
	return enqueue(ctx, db, jobregistry.TypeWorkflowRun, record.WorkspaceID, record.ID+":"+strconv.Itoa(record.Revision), string(payload), runAt)
}
func enqueue(ctx context.Context, db bun.IDB, kind, scope, key, payload string, runAt time.Time) error {
	_, _, err := jobregistry.Enqueue(ctx, db, jobregistry.Spec{
		Type: kind, Payload: payload, RunAt: runAt,
		Identity: jobregistry.Identity{ScopeID: scope, DedupeKey: key}, Coalesce: true,
	})
	return err
}
func (s *Service) ScheduleSweep(ctx context.Context, runAt time.Time) error {
	return enqueue(ctx, s.db, jobregistry.TypeWorkflowSweep, "workflows", "sweep", "{}", runAt)
}
func (s *Service) HandleJob(ctx context.Context, kind, payload string) error {
	if kind == jobregistry.TypeWorkflowSweep {
		return s.sweep(ctx)
	}
	var decoded map[string]string
	if err := json.Unmarshal([]byte(payload), &decoded); err != nil {
		return fmt.Errorf("decode workflow job: %w", err)
	}
	switch kind {
	case jobregistry.TypeWorkflowApprovalNotice:
		if decoded["run_id"] == "" || decoded["step_id"] == "" {
			return errors.New("approval notification has no run or step ID")
		}
		switch decoded["state"] {
		case "waiting", "expired", "resolved":
		default:
			return errors.New("invalid approval notification state")
		}
		return s.deliverApprovalNotice(ctx, decoded["run_id"], decoded["step_id"], decoded["state"])
	case jobregistry.TypeWorkflowPoll:
		if decoded["workflow_id"] == "" {
			return errors.New("workflow job has no workflow ID")
		}
		return s.poll(ctx, decoded["workflow_id"])
	case jobregistry.TypeWorkflowRun:
		if decoded["run_id"] == "" {
			return errors.New("workflow job has no run ID")
		}
		return s.executeRun(ctx, decoded["run_id"])
	default:
		return fmt.Errorf("unsupported workflow job %q", kind)
	}
}
func (s *Service) sweep(ctx context.Context) error {
	now := time.Now().UTC()
	var sweepErr error
	records := []workflowRecord{}
	if err := s.db.NewSelect().Model(&records).Column("id", "workspace_id").Where("enabled = ? AND (last_checked_at IS NULL OR last_checked_at <= ?)", true, now.Add(-SourceInterval)).Order("last_checked_at ASC").Limit(100).Scan(ctx); err != nil {
		sweepErr = errors.Join(sweepErr, err)
	} else {
		for _, record := range records {
			payload, err := marshalControlJSON(map[string]string{"workflow_id": record.ID})
			if err != nil {
				sweepErr = errors.Join(sweepErr, err)
				continue
			}
			if err := enqueue(ctx, s.db, jobregistry.TypeWorkflowPoll, record.WorkspaceID, record.ID, string(payload), now); err != nil {
				sweepErr = errors.Join(sweepErr, err)
			}
		}
	}
	// Recover a run whose checkpoint committed but whose queue job exhausted
	// infrastructure retries. Native effects retain the same idempotency key.
	runs := []runRecord{}
	if err := s.db.NewSelect().Model(&runs).Column("id", "workspace_id", "revision").Where("state IN (?)", bun.List([]string{StateQueued, StateRunning, StateWaiting})).Where("(wake_at IS NULL OR wake_at <= ?) AND (lease_until IS NULL OR lease_until <= ?)", now, now).Order("updated_at ASC").Limit(100).Scan(ctx); err != nil {
		sweepErr = errors.Join(sweepErr, err)
	} else {
		for _, run := range runs {
			if err := enqueueRun(ctx, s.db, run, now); err != nil {
				sweepErr = errors.Join(sweepErr, err)
			}
		}
	}
	// Approval waits also expire. They have no running worker or recurring job.
	return errors.Join(sweepErr, s.resumeWithAllowance(ctx, now), s.expireApprovals(ctx, now))
}

func (s *Service) expireApprovals(ctx context.Context, now time.Time) error {
	combined := s.remindApprovals(ctx, now)
	// Advance past failed rows as well. They remain parked for the next sweep.
	var last runRecord
	for {
		var expiring []runRecord
		query := s.db.NewSelect().Model(&expiring).
			Column("id", "workspace_id", "workflow_id", "mode", "revision", "current_step_id", "created_at").
			Where("state = ? AND created_at < ?", StateApproval, now.Add(-MaxRunAge)).
			Where(runClock+" < ?", now.Add(-MaxRunAge)).
			Order("created_at ASC", "id ASC").Limit(100)
		if s.telemetry != nil {
			query = query.Column("results_json", "authority_json")
		}
		if last.ID != "" {
			query = query.Where("(created_at, id) > (?, ?)", last.CreatedAt, last.ID)
		}
		if err := query.Scan(ctx); err != nil {
			return errors.Join(combined, err)
		}
		for _, run := range expiring {
			if err := ctx.Err(); err != nil {
				return errors.Join(combined, err)
			}
			expired, err := s.expireApprovalWait(ctx, run, now)
			if err != nil {
				combined = errors.Join(combined, fmt.Errorf("expire approval run %s: %w", run.ID, err))
			} else if expired && s.telemetry != nil {
				s.captureFinishedRun(ctx, run, StateFailed, len(decodeRunResults(run)))
			}
		}
		if len(expiring) < 100 {
			return combined
		}
		last = expiring[len(expiring)-1]
	}
}
func (s *Service) poll(ctx context.Context, id string) error {
	now := time.Now().UTC()
	leaseUntil := now.Add(time.Minute)
	var record workflowRecord
	err := s.db.NewUpdate().Model(&record).Set("poll_lease_until = ?", leaseUntil).Where("id = ? AND enabled = ? AND (poll_lease_until IS NULL OR poll_lease_until <= ?)", id, true, now).Returning("*").Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	var def Definition
	var authority workspaceaccess.StoredAuthority
	if err := json.Unmarshal([]byte(record.PublishedJSON), &def); err != nil {
		return err
	}
	if err := json.Unmarshal([]byte(record.AuthorityJSON), &authority); err != nil {
		return err
	}
	decision, err := workspaceaccess.NewAuthorizer(s.db).AuthorizeStored(ctx, authority, workspaceaccess.LevelAdminister)
	if err != nil {
		return err
	}
	if !decision.Allowed {
		return s.pollError(ctx, record, leaseUntil, ErrAccess)
	}
	if def.Source.Kind == "manual" {
		return s.pollError(ctx, record, leaseUntil, nil)
	}
	items, nextPage, err := s.readPolledSource(ctx, record, def.Source)

	if err != nil {
		return s.pollError(ctx, record, leaseUntil, err)
	}
	err = s.commitSourcePoll(ctx, record, def, authority, leaseUntil, items, nextPage)
	if errors.Is(err, ErrInvalid) {
		return s.pollError(ctx, record, leaseUntil, err)
	}
	return err
}
func (s *Service) readPolledSource(ctx context.Context, record workflowRecord, source Source) ([]SourceItem, int, error) {
	since := record.CreatedAt
	if record.SourceStartedAt != nil {
		since = *record.SourceStartedAt
	}
	var err error
	var items []SourceItem
	nextPage := record.SourcePage
	switch source.Kind {
	case "comment_received":
		items, err = s.commentItems(ctx, record.WorkspaceID, source, since, &record)
	case "publication_created":
		items, err = s.publicationItems(ctx, record.WorkspaceID, since, &record)
	case "rendition_failed":
		items, err = s.failedItems(ctx, record.WorkspaceID, source.AccountIDs, since, &record)
	case "rendition_published":
		items, err = s.publishedItems(ctx, record.WorkspaceID, source.AccountIDs, since, &record)
	case "github_release":
		items, nextPage, err = s.pollGitHub(ctx, record, source, since)
	default:
		items, err = s.readSource(ctx, record.WorkspaceID, source, since)
	}
	return items, nextPage, err
}

func (s *Service) commitSourcePoll(ctx context.Context, record workflowRecord, def Definition, authority workspaceaccess.StoredAuthority, leaseUntil time.Time, items []SourceItem, nextPage int) error {
	now, id := time.Now().UTC(), record.ID
	return organizationguard.WithWorkspace(ctx, s.db, record.WorkspaceID, func(ctx context.Context, tx bun.IDB) error {
		current, err := tx.NewUpdate().Model((*workflowRecord)(nil)).Set("source_initialized = ?, source_error = '', last_checked_at = ?, source_page = ?, poll_lease_until = NULL", true, now, nextPage).
			Where("id = ? AND enabled = ? AND published_revision = ? AND poll_lease_until = ?", id, true, record.PublishedRevision, leaseUntil).Exec(ctx)
		if err != nil {
			return err
		}
		if n, _ := current.RowsAffected(); n != 1 {
			return nil
		}
		active, err := tx.NewSelect().Model((*runRecord)(nil)).Where("workspace_id = ? AND state IN (?)", record.WorkspaceID, bun.List(activeRunStates)).Count(ctx)
		if err != nil {
			return err
		}
		// The workspace lock serializes admission, so count today's runs once.
		remaining := int64(len(items))
		if def.Source.Kind == "comment_received" {
			count, err := tx.NewSelect().Model((*runRecord)(nil)).Where("workflow_id = ? AND mode = ? AND created_at >= ?", record.ID, ModeLive, now.Truncate(24*time.Hour)).Count(ctx)
			if err != nil {
				return err
			}
			remaining = int64(def.Source.DailyLimit) - count
		}

		// Admit oldest first so a feed's newest-first presentation does not reverse
		// the order in which its posts reach the publication queue.
		for i := len(items) - 1; i >= 0 && remaining > 0; i-- {
			item := items[i]
			if active >= maxActiveRuns && record.SourceInitialized {
				// Keep this page available until its unadmitted events have room to run.
				_, err := tx.NewUpdate().Model((*workflowRecord)(nil)).Set("source_page = ?, source_error = ?", record.SourcePage, "workspace has reached 1000 active workflow runs").Where("id = ?", id).Exec(ctx)
				return err
			}
			admit, err := admitSourceEvent(ctx, tx, record, def, item, now)
			if err != nil {
				return err
			}
			if !admit {
				continue
			}

			source, err := bytebudget.MarshalJSON(bytebudget.New(maxStepOutputBytes), item)
			if err != nil {
				return err
			}
			run, err := createRun(ctx, tx, record, def, authority, ModeLive, string(source), runSeed{})
			if err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "INSERT INTO workflow_ai_runs (run_id,automatic) VALUES (?,true)", run.ID); err != nil {
				return err
			}
			active++
			remaining--
		}
		return nil
	})
}
func (s *Service) pollError(ctx context.Context, record workflowRecord, leaseUntil time.Time, cause error) error {
	message := ""
	if cause != nil {
		message = cause.Error()
	}
	_, err := s.db.NewUpdate().Model((*workflowRecord)(nil)).Set("source_error = ?, last_checked_at = ?, poll_lease_until = NULL", message, time.Now().UTC()).Where("id = ? AND published_revision = ? AND poll_lease_until = ?", record.ID, record.PublishedRevision, leaseUntil).Exec(ctx)
	return err
}

func sourceEventKey(kind, id string) (string, error) {
	if kind == "rendition_published" || kind == "publication_created" || kind == "rendition_failed" || kind == "comment_received" {
		return id, nil
	}
	return idempotency.Hash([]string{kind, id})
}

func admitSourceEvent(ctx context.Context, tx bun.IDB, record workflowRecord, def Definition, item SourceItem, now time.Time) (bool, error) {
	key, err := sourceEventKey(def.Source.Kind, item.ID)
	if err != nil {
		return false, err
	}

	event := eventRecord{WorkflowID: record.ID, SourceFingerprint: record.SourceFingerprint, EventKey: key, CreatedAt: now}
	inserted, err := tx.NewInsert().Model(&event).On("CONFLICT DO NOTHING").Exec(ctx)
	if err != nil {
		return false, err
	}
	n, err := inserted.RowsAffected()
	if err != nil {
		return false, err
	}
	if n == 0 || !record.SourceInitialized || item.Excluded {
		return false, nil
	}
	if def.Source.Kind == "comment_received" {
		return commentWorkflowWins(ctx, tx, record, def.Steps, item.ID)
	}
	return true, nil
}
