package handlers

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/idempotency"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/services/workflows"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/textutil"
	"github.com/uptrace/bun"
)

// How long a step waits before it asks again what became of its reply.
const (
	soonestReplyCheck = 10 * time.Second
	latestReplyCheck  = 15 * time.Minute
)

// reply sends a follow-up under a published post. The step stays open until the
// network has answered, so a run never counts a reply that did not go out.
func (a workflowActions) reply(ctx context.Context, input workflows.EffectRequest) (workflows.EffectResult, error) {
	renditionID := workflowText(input.Inputs, "rendition_id")
	// A worker can stop between queueing the reply and noting it. The receipt
	// still knows, also once the post is gone.
	jobID, err := a.queuedReply(ctx, input)
	if err != nil {
		return workflows.EffectResult{}, err
	}
	if earlier := workflowText(input.Previous, "job_id"); jobID == "" && earlier != "" {
		// A retry follows the reply of the run that failed. Only one that
		// certainly never went out is sent again.
		if result, err := a.replyOutcome(ctx, renditionID, earlier); result.Output["status"] != "failed" {
			return result, err
		}
	}
	if jobID == "" {
		jobID, err = a.queueReply(ctx, input, renditionID)
		var problem *ErrorModel
		switch {
		case postGone(err):
			return skippedReply(renditionID, goneReply), nil
		case errors.As(err, &problem) && problem.Code == problemReplyUnavailable:
			return skippedReply(renditionID, problem.Detail), nil
		case err != nil:
			return workflows.EffectResult{}, err
		}
	}
	return a.replyOutcome(ctx, renditionID, jobID)
}

func (a workflowActions) queueReply(ctx context.Context, input workflows.EffectRequest, renditionID string) (string, error) {
	rendition, publication, err := a.publications.loadRenditionWithPublicationForEdit(ctx, renditionID, input.Authority.UserID)
	if err != nil {
		return "", err
	}
	if publication.WorkspaceID != input.Authority.WorkspaceID {
		return "", workflows.ErrAccess
	}
	reply, err := workflowReply(input)
	if err != nil {
		return "", err
	}
	if strings.TrimSpace(reply.Body) == "" {
		return "", errors.New("enter reply text")
	}
	receipt := workflowReceipt(input, "reply")
	return a.publications.queueRenditionReply(ctx, rendition, publication, reply, &receipt)
}

func workflowReply(input workflows.EffectRequest) (renditionReply, error) {
	runAt, err := time.Parse(time.RFC3339Nano, workflowText(input.Inputs, "run_at"))
	if err != nil {
		return renditionReply{}, errors.New("reply time is unavailable")
	}
	return renditionReply{
		Body: workflowText(input.Inputs, "text"), RunAt: runAt,
		WorkflowID: input.WorkflowID, WorkflowRunID: input.RunID,
	}, nil
}

// queuedReply finds the reply that this run already queued in this step.
func (a workflowActions) queuedReply(ctx context.Context, input workflows.EffectRequest) (string, error) {
	reply, err := workflowReply(input)
	if err != nil {
		return "", err
	}
	receipt := workflowReceipt(input, "reply")
	if receipt.RequestHash, err = reply.requestHash(workflowText(input.Inputs, "rendition_id")); err != nil {
		return "", err
	}
	queued, _, err := idempotency.Replay[string](ctx, a.publications.db, receipt)
	return queued.Value, err
}

var _ workflows.EffectFollower = workflowActions{}

// FollowEffect finds the reply that a failed run had handed over. One that has
// not gone out is taken back, so that the retry sends its own right away.
func (a workflowActions) FollowEffect(ctx context.Context, input workflows.EffectRequest) (map[string]any, error) {
	if input.Kind != workflows.KindReply || input.Inputs["run_at"] == nil {
		return nil, nil
	}
	renditionID := workflowText(input.Inputs, "rendition_id")
	if input.Previous["status"] == replyUnconfirmed {
		// Whoever was told to look at the post decides that the reply is missing,
		// unless the network has confirmed it since.
		jobID := workflowText(input.Previous, "job_id")
		if result, _ := a.replyOutcome(ctx, renditionID, jobID); result.Output["status"] == "published" {
			return queuedReplyOutput(renditionID, jobID), nil
		}
		return nil, nil
	}
	jobID, err := a.queuedReply(ctx, input)
	if err != nil {
		return nil, err
	}
	if jobID = textutil.FirstNonEmpty(jobID, workflowText(input.Previous, "job_id")); jobID == "" {
		return nil, nil
	}
	var taken []string
	err = a.publications.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) (err error) {
		taken, err = takeBackReplies(ctx, tx, input.Authority.WorkspaceID, "id", jobID)
		return err
	})
	if err != nil || len(taken) > 0 {
		return nil, err
	}
	return queuedReplyOutput(renditionID, jobID), nil
}

const goneReply = "This post is no longer in OpenPost."

// replyUnconfirmed is a reply that the network may have.
const replyUnconfirmed = "unconfirmed"

func queuedReplyOutput(renditionID, jobID string) map[string]any {
	return map[string]any{"rendition_id": renditionID, "job_id": jobID, "status": "queued"}
}

func postGone(err error) bool {
	var problem huma.StatusError
	return errors.Is(err, errPublicationNotFound) || (errors.As(err, &problem) && problem.GetStatus() == http.StatusNotFound)
}

// skippedReply ends a run that has nowhere to send its reply. Nothing is wrong
// with the workflow, so nobody is told that it failed.
func skippedReply(renditionID, reason string) workflows.EffectResult {
	return workflows.EffectResult{Stop: true, Output: map[string]any{"rendition_id": renditionID, "status": "skipped", "reason": reason}}
}

// replyOutcome reads what became of a queued reply. What could not be read stays
// open, because a run that fails invites someone to send the reply again.
func (a workflowActions) replyOutcome(ctx context.Context, renditionID, jobID string) (workflows.EffectResult, error) {
	db := a.publications.db
	result := workflows.EffectResult{Output: queuedReplyOutput(renditionID, jobID)}
	var job models.Job
	err := db.NewSelect().Model(&job).Column("status", "last_error", "run_at").Where("id = ?", jobID).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		// A queued reply leaves together with its post.
		var kept bool
		kept, err = db.NewSelect().Model((*models.Rendition)(nil)).Where("id = ?", renditionID).Exists(ctx)
		switch {
		case err == nil && kept:
			// Finished jobs are not kept forever. What was written is.
			return a.writtenReply(ctx, result, jobID, "this reply left the queue before it was sent")
		case err == nil:
			return skippedReply(renditionID, goneReply), nil
		}
	}
	switch {
	case err != nil:
		result.Pending = true
	case job.Status == jobregistry.StatusCompleted:
		result.Output["status"] = "published"
	case job.Status == jobregistry.StatusFailed:
		return a.writtenReply(ctx, result, jobID, textutil.FirstNonEmpty(job.LastError, "the network did not take this reply"))
	default:
		result.Pending = true
		result.RetryAfter = min(max(time.Until(job.RunAt), soonestReplyCheck), latestReplyCheck)
	}
	return result, nil
}

// writtenReply tells a reply that never went out, for this reason, from one the
// network has, or may have. Only the first can be sent again without looking there.
func (a workflowActions) writtenReply(ctx context.Context, result workflows.EffectResult, jobID, reason string) (workflows.EffectResult, error) {
	var sent []string
	err := a.publications.db.NewSelect().Model((*models.ProviderWriteAttempt)(nil)).Column("status").
		Where("job_id = ? AND status IN (?)", jobID, bun.List(unsettledWriteStatuses)).
		Scan(ctx, &sent)
	switch {
	case err != nil:
		result.Pending = true
	case slices.Contains(sent, providerwrite.StatusAccepted):
		result.Output["status"] = "published"
	case len(sent) > 0:
		result.Output["status"] = replyUnconfirmed
		return result, errors.New("this reply may already be live; check the post before you send it again")
	default:
		result.Output["status"] = "failed"
		return result, errors.New(reason)
	}
	return result, nil
}

var _ workflows.ReplyStopper = workflowActions{}

// StopReplies takes back the replies that a cancelled run, or every run of a
// workflow, still has in the queue. What is being sent at that moment stays, and
// the write fence refuses to repeat it.
func (a workflowActions) StopReplies(ctx context.Context, tx bun.IDB, workspaceID, workflowID, runID string) error {
	owner, id := jobPayloadTextExpr("workflow_run_id"), runID
	if workflowID != "" {
		owner, id = jobPayloadTextExpr("workflow_id"), workflowID
	}
	if _, err := takeBackReplies(ctx, tx, workspaceID, owner, id); err != nil {
		return err
	}
	if a.engagement == nil {
		return nil
	}
	return a.engagement.StopWorkflowReplies(ctx, tx, workspaceID, workflowID, runID)
}

// takeBackReplies removes the replies whose field holds this value and that have
// not gone out, also from a worker that has only just taken one: a worker locks
// its job right before it sends, and sends nothing once the job is gone. What the
// network has, or may have, stays, so that its outcome is still recorded.
func takeBackReplies(ctx context.Context, tx bun.IDB, workspaceID, field, value string) ([]string, error) {
	posts := tx.NewSelect().Model((*models.Publication)(nil)).Column("id").Where("workspace_id = ?", workspaceID)
	var jobIDs []string
	err := tx.NewSelect().Model((*models.Job)(nil)).Column("id").
		Where("type = ? AND status IN (?)", jobTypePublishPublication, bun.List([]string{jobStatusPending, jobStatusProcessing})).
		Where(jobPayloadTextExpr("action")+" = 'reply'").
		Where(field+" = ?", value).
		Where("scope_id IN (?)", posts).
		Order("id").For("UPDATE").
		Scan(ctx, &jobIDs)
	if err != nil || len(jobIDs) == 0 {
		return nil, err
	}
	// A statement of its own, so that it sees what a worker wrote while the one
	// above waited for its lock.
	sent := tx.NewSelect().Model((*models.ProviderWriteAttempt)(nil)).Column("job_id").
		Where("job_id IN (?) AND status IN (?)", bun.List(jobIDs), bun.List(unsettledWriteStatuses))
	var taken []string
	_, err = tx.NewDelete().Model((*models.Job)(nil)).
		Where("id IN (?)", bun.List(jobIDs)).
		Where("id NOT IN (?)", sent).
		Returning("id").
		Exec(ctx, &taken)
	return taken, err
}

// ValidateSource checks, before a workflow is turned on, that the accounts it
// listens to can take what its steps send.
func (a workflowActions) ValidateSource(ctx context.Context, authority workspaceaccess.StoredAuthority, source workflows.Source, steps []workflows.Step) error {
	switch source.Kind {
	case "comment_received":
		return a.validateCommentSource(ctx, authority, source, steps)
	case "rendition_published":
		return a.validateReplySource(ctx, authority, source, steps)
	}
	return nil
}

func (a workflowActions) validateCommentSource(ctx context.Context, authority workspaceaccess.StoredAuthority, source workflows.Source, steps []workflows.Step) error {
	if a.engagement == nil {
		return errors.New("comment reply automation is unavailable")
	}
	private := workflows.HasStep(steps, func(step workflows.Step) bool {
		return step.Kind == workflows.KindPrivateReply || (step.Kind == workflows.KindCommentReply && step.Inputs["channel"].Literal == "private")
	})
	for _, id := range source.AccountIDs {
		if err := a.engagement.CheckAutomationAccount(ctx, authority, id, private); err != nil {
			return err
		}
	}
	return nil
}

// validateReplySource refuses a follow-up that no chosen account could send. One
// account that can is enough, because a run skips the reply for the others.
func (a workflowActions) validateReplySource(ctx context.Context, authority workspaceaccess.StoredAuthority, source workflows.Source, steps []workflows.Step) error {
	if len(source.AccountIDs) == 0 || !workflows.HasStep(steps, repliesToSource) {
		return nil
	}
	var accounts []models.SocialAccount
	if err := requestAccounts(ctx, a.publications.db, &accounts).
		Column("platform", "publishing_connection_id").
		Where("workspace_id = ? AND id IN (?)", authority.WorkspaceID, bun.List(source.AccountIDs)).
		Scan(ctx); err != nil {
		return err
	}
	for _, account := range accounts {
		if capabilities.TakesReplies(account, false) {
			return nil
		}
	}
	if len(accounts) == 0 {
		return nil
	}
	return errors.New("none of these accounts can send a reply; choose another account or remove the reply step")
}

// repliesToSource reports a reply under the post whose publishing started the run.
func repliesToSource(step workflows.Step) bool {
	return step.Kind == workflows.KindReply && step.Inputs["rendition_id"].FromSource()
}
