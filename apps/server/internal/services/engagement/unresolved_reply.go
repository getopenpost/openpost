package engagement

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/uptrace/bun"
)

const (
	ReplyNotSent     = "not_sent"
	ReplyUnconfirmed = "unconfirmed"

	ReplyReasonNotStarted  = "not_started"
	ReplyReasonSignIn      = "sign_in"
	ReplyReasonRateLimited = "rate_limited"
	ReplyReasonRejected    = "rejected"
	ReplyReasonUnknown     = "unknown"
)

// UnresolvedReply is the latest manual reply to an item when it did not go out,
// or when the network never confirmed it.
type UnresolvedReply struct {
	JobID string `json:"job_id"`
	Body  string `json:"body"`
	// State is not_sent only when the network holds no copy. Sending an
	// unconfirmed reply again may publish it twice.
	State       string    `json:"state" enum:"not_sent,unconfirmed" doc:"An unconfirmed reply may already be on the network. Check there before sending it again."`
	Reason      string    `json:"reason" enum:"not_started,sign_in,rate_limited,rejected,unknown"`
	AttemptedAt time.Time `json:"attempted_at"`
}

func (s *Service) loadUnresolvedReply(ctx context.Context, item models.EngagementItem) (*UnresolvedReply, error) {
	if !item.DeletedAt.IsZero() {
		return nil, nil
	}
	var jobs []models.Job
	// An automatic reply reports its own state, and may stop because a person took over.
	if err := s.db.NewSelect().Model(&jobs).
		Where("type IN (?)", bun.List([]string{jobregistry.TypeEngagementAction, jobregistry.TypeEngagementReviewAction})).
		Where("scope_id = ?", item.WorkspaceID).
		Where("payload->>'item_id' = ?", item.ID).
		Where("payload->>'action' IN ('reply', 'delete_reply')").
		Where("COALESCE(payload->>'automation_id', '') = ''").
		OrderExpr("created_at DESC NULLS LAST, run_at DESC, id DESC").
		Scan(ctx); err != nil {
		return nil, err
	}
	if len(jobs) == 0 || jobs[0].Status != jobregistry.StatusFailed {
		return nil, nil
	}
	job := jobs[0]
	var input engagementActionJob
	if err := json.Unmarshal([]byte(job.Payload), &input); err != nil {
		return nil, err
	}
	if input.Action != "reply" || input.Message == "" {
		return nil, nil
	}
	state, reason, err := replyOutcome(ctx, s.db, job)
	if err != nil || state == "" {
		return nil, err
	}
	if state == ReplyUnconfirmed && item.RepliedAt.After(job.RunAt) && !anyCompleted(jobs[1:]) {
		// Collection found our reply on the network. An earlier reply would
		// look the same, so it settles nothing when there was one.
		return nil, nil
	}
	return &UnresolvedReply{JobID: job.ID, Body: input.Message, State: state, Reason: reason, AttemptedAt: job.RunAt}, nil
}

func anyCompleted(jobs []models.Job) bool {
	for _, job := range jobs {
		if job.Status == jobregistry.StatusCompleted {
			return true
		}
	}
	return false
}

// replyOutcome reads what the provider write fence recorded. An accepted write
// has nothing left to recover, so it returns no state.
func replyOutcome(ctx context.Context, db bun.IDB, job models.Job) (state, reason string, err error) {
	prefix := "engagement:"
	if job.Type == jobregistry.TypeEngagementReviewAction {
		prefix = "engagement-review:"
	}
	var attempt models.ProviderWriteAttempt
	err = db.NewSelect().Model(&attempt).Where("operation_id = ?", prefix+job.ID).Order("attempt_number DESC").Limit(1).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return ReplyNotSent, ReplyReasonNotStarted, nil
	}
	if err != nil {
		return "", "", err
	}
	switch attempt.Status {
	case providerwrite.StatusAccepted:
		return "", "", nil
	case providerwrite.StatusPrepared:
		return ReplyNotSent, ReplyReasonNotStarted, nil
	case providerwrite.StatusDefiniteFailure:
		return ReplyNotSent, rejectionReason(attempt), nil
	default:
		return ReplyUnconfirmed, ReplyReasonUnknown, nil
	}
}

func rejectionReason(attempt models.ProviderWriteAttempt) string {
	switch {
	case attempt.SendingStartedAt.IsZero():
		return ReplyReasonNotStarted
	case attempt.ErrorHTTPStatus == http.StatusUnauthorized:
		return ReplyReasonSignIn
	case attempt.ErrorHTTPStatus == http.StatusTooManyRequests:
		return ReplyReasonRateLimited
	case attempt.SubmissionState == string(platform.PublishSubmissionNotSent):
		return ReplyReasonNotStarted
	default:
		return ReplyReasonRejected
	}
}
