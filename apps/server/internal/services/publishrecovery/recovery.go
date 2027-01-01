// Package publishrecovery owns recovery of publication delivery jobs whose
// worker stopped renewing its lease. The queue worker runs it on its
// maintenance cadence, and startup migration runs it once before workers start,
// both with the shared jobregistry.StaleProcessingAge window.
package publishrecovery

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/lifecycle"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/uptrace/bun"
)

var (
	errAuthorizationMissing = errors.New("authorization batch binding is missing")
	errAuthorizationInvalid = errors.New("invalid publication job authorization")
	errTargetsMissing       = errors.New("active publication job has no authorization targets to recover")
)

// StaleJobIDs selects publication jobs still processing under a lease last
// renewed at or before cutoff.
func StaleJobIDs(ctx context.Context, db bun.IDB, cutoff time.Time) ([]string, error) {
	var jobIDs []string
	err := db.NewSelect().Model((*models.Job)(nil)).Column("id").
		Where("type IN (?)", bun.List(jobregistry.TypesByRecovery(jobregistry.RecoveryReconcilePublication))).
		Where("status = ?", jobregistry.StatusProcessing).
		Where("locked_at IS NOT NULL AND locked_at <= ?", cutoff).
		Order("id ASC").
		Scan(ctx, &jobIDs)
	return jobIDs, err
}

// Recover returns the exact stale publication jobs to pending. Each job stays
// invisible to polling workers while its scope is repaired, then becomes
// pending in the same transaction that preserves a protected operation
// identity or authorizes provably unsent work. A job renewed since selection
// is left with its live owner.
//
// Each job recovers in its own transactions. A job that cannot be recovered
// safely is quarantined as failed; an operational error is returned joined
// with the others after every remaining job has been attempted, so one job
// cannot hold unrelated recovery hostage.
func Recover(ctx context.Context, db *bun.DB, jobIDs []string, cutoff time.Time) error {
	jobIDs = uniqueJobIDs(jobIDs)
	var failures error
	// Repair every exact scope first, so the aggregate lock below is known
	// before any job becomes visible to workers again.
	repaired := make([]string, 0, len(jobIDs))
	for _, jobID := range jobIDs {
		scoped := false
		if err := db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
			job, err := lockStaleJob(txCtx, tx, jobID, cutoff)
			if err != nil || job == nil {
				return err
			}
			if err := repairScope(txCtx, tx, job); err != nil {
				return err
			}
			if strings.TrimSpace(job.ScopeID) == "" {
				return QuarantineUnscopedStaleJob(txCtx, tx, job.ID, cutoff)
			}
			scoped = true
			return nil
		}); err != nil {
			failures = errors.Join(failures, fmt.Errorf("repair stale publication job %s: %w", jobID, err))
			continue
		}
		if scoped {
			repaired = append(repaired, jobID)
		}
	}
	for _, jobID := range repaired {
		if err := db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
			return recoverStaleJobTx(txCtx, tx, jobID, cutoff)
		}); err != nil {
			failures = errors.Join(failures, fmt.Errorf("recover stale publication job %s: %w", jobID, err))
		}
	}
	return failures
}

func recoverStaleJobTx(ctx context.Context, tx bun.Tx, jobID string, cutoff time.Time) error {
	var candidate models.Job
	if err := tx.NewSelect().Model(&candidate).Where("id = ?", jobID).Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return err
	}
	if err := LockPublication(ctx, tx, candidate.ScopeID); err != nil {
		return err
	}
	job, err := lockStaleJob(ctx, tx, jobID, cutoff)
	if err != nil || job == nil {
		return err
	}
	if err := MakeStaleJobPending(ctx, tx, job.ID, cutoff); err != nil {
		return err
	}
	err = SettlePendingJob(ctx, tx, job.ID)
	if !errors.Is(err, errTargetsMissing) {
		return err
	}
	if superseded, err := completeSupersededJob(ctx, tx, job.ID); err != nil || superseded {
		return err
	}
	// A stale job without authorization targets has nothing it may safely
	// resume, so it is quarantined rather than left to fail recovery forever.
	return quarantineJob(ctx, tx, job.ID, "OpenPost did not resume this interrupted job because it has no authorized destinations. Review the post before publishing again.")
}

// completeSupersededJob ends a job whose destinations all moved to newer jobs.
// Those jobs decide what happens to the post.
func completeSupersededJob(ctx context.Context, tx bun.Tx, jobID string) (bool, error) {
	result, err := tx.NewUpdate().Model((*models.Job)(nil)).
		Set("status = ?", jobregistry.StatusCompleted).
		Where("id = ? AND status = ?", jobID, jobregistry.StatusPending).
		Where("EXISTS (?)", tx.NewSelect().Model((*models.PublicationAuthorization)(nil)).ColumnExpr("1").
			Where("publication_authorization.job_id = job.id AND publication_authorization.action = ?", publicationauth.ActionPublish)).
		Exec(ctx)
	if err != nil {
		return false, err
	}
	rows, err := result.RowsAffected()
	return rows > 0, err
}

// QuarantineUnscopedStaleJob fails a stale job whose payload names no
// aggregate. It cannot become pending without a scope, and replaying it could
// repeat a provider write that already happened.
func QuarantineUnscopedStaleJob(ctx context.Context, tx bun.Tx, jobID string, cutoff time.Time) error {
	const message = "OpenPost could not identify the post for this interrupted job, so it did not retry it. Review the post before publishing again."
	result, err := tx.NewUpdate().Model((*models.Job)(nil)).
		Set("status = ?", "failed").
		Set("last_error = ?", message).
		Set("locked_at = NULL").
		Set("locked_by = ''").
		Where("id = ? AND status = ?", jobID, "processing").
		Where("locked_at IS NOT NULL AND locked_at <= ?", cutoff).
		Exec(ctx)
	if err != nil {
		return err
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected != 1 {
		return errors.New("stale legacy publication job lock changed during recovery")
	}
	return failQuarantinedPublication(ctx, tx, jobID, message)
}

func lockStaleJob(ctx context.Context, tx bun.Tx, jobID string, cutoff time.Time) (*models.Job, error) {
	var job models.Job
	query := tx.NewSelect().Model(&job).
		Where("id = ?", jobID).
		Where("type = ?", jobregistry.TypePublishPublication).
		Where("status = ?", jobregistry.StatusProcessing).
		Where("locked_at IS NOT NULL AND locked_at <= ?", cutoff).
		For("UPDATE")
	if err := query.Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	return &job, nil
}

// repairScope binds a job written before scope_id existed to its publication.
// A payload without a publication leaves the scope empty.
func repairScope(ctx context.Context, db bun.IDB, job *models.Job) error {
	if strings.TrimSpace(job.ScopeID) != "" {
		return nil
	}
	payload := map[string]any{}
	_ = json.Unmarshal([]byte(job.Payload), &payload)
	scopeID := strings.TrimSpace(stringPayloadField(payload, "publication_id"))
	if scopeID == "" {
		// The caller quarantines a job left without a scope.
		return nil
	}
	if _, err := db.NewUpdate().Model((*models.Job)(nil)).
		Set("scope_id = ?", scopeID).
		Where("id = ? AND type = ?", job.ID, job.Type).
		Exec(ctx); err != nil {
		return fmt.Errorf("repair publication job %s scope: %w", job.ID, err)
	}
	job.ScopeID = scopeID
	return nil
}

func uniqueJobIDs(jobIDs []string) []string {
	seen := make(map[string]struct{}, len(jobIDs))
	unique := make([]string, 0, len(jobIDs))
	for _, jobID := range jobIDs {
		jobID = strings.TrimSpace(jobID)
		if jobID == "" {
			continue
		}
		if _, duplicate := seen[jobID]; duplicate {
			continue
		}
		seen[jobID] = struct{}{}
		unique = append(unique, jobID)
	}
	return unique
}

func usesCurrentAuthorization(ctx context.Context, db bun.IDB, jobID string) (bool, error) {
	var job models.Job
	if err := db.NewSelect().Model(&job).Where("id = ?", jobID).Scan(ctx); err != nil {
		return false, err
	}
	payload := map[string]any{}
	if err := json.Unmarshal([]byte(job.Payload), &payload); err != nil {
		return false, nil
	}
	batchID, _ := payload["authorization_batch_id"].(string)
	batchID = strings.TrimSpace(batchID)
	if batchID == "" {
		return false, nil
	}
	var receiptIDs []string
	if err := db.NewSelect().Model((*models.PublicationAuthorization)(nil)).Column("id").
		Where("batch_id = ? AND job_id = ?", batchID, jobID).
		Scan(ctx, &receiptIDs); err != nil {
		return false, err
	}
	receipts := make(map[string]struct{}, len(receiptIDs))
	for _, receiptID := range receiptIDs {
		receipts[receiptID] = struct{}{}
	}
	var attempts []models.ProviderWriteAttempt
	if err := db.NewSelect().Model(&attempts).
		Where("job_id = ?", jobID).
		Where("status IN (?)", bun.List([]string{providerwrite.StatusSending, providerwrite.StatusAmbiguous, providerwrite.StatusAccepted})).
		Scan(ctx); err != nil {
		return false, err
	}
	if len(attempts) == 0 {
		return false, nil
	}
	for _, attempt := range attempts {
		authorizationID := strings.TrimSpace(attempt.AuthorizationID)
		if _, ok := receipts[authorizationID]; !ok || authorizationID == "" {
			return false, nil
		}
		if !strings.HasPrefix(attempt.OperationID, "authorization:"+authorizationID+":") {
			return false, nil
		}
	}
	return true, nil
}

func quarantineProtectedJob(ctx context.Context, tx bun.Tx, jobID string) error {
	return quarantineJob(ctx, tx, jobID, "Provider delivery may already have succeeded before authorization receipts were introduced. OpenPost preserved this job and did not retry it.")
}

func quarantineInvalidJob(ctx context.Context, tx bun.Tx, jobID string, err error) error {
	// Operational errors must still abort startup, rather than silently failing
	// valid work when the database cannot read its authorization receipts.
	if !errors.Is(err, errAuthorizationInvalid) && !errors.Is(err, errAuthorizationMissing) {
		return err
	}
	return quarantineJob(ctx, tx, jobID, "OpenPost did not run this job because its authorization could not be verified. Review the post before retrying. Reason: "+err.Error())
}

func quarantineJob(ctx context.Context, tx bun.Tx, jobID, message string) error {
	result, err := tx.NewUpdate().Model((*models.Job)(nil)).
		Set("status = ?", "failed").
		Set("last_error = ?", message).
		Set("locked_at = NULL").
		Set("locked_by = ''").
		Where("id = ? AND status = ?", jobID, "pending").
		Exec(ctx)
	if err != nil {
		return err
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected != 1 {
		return errors.New("protected legacy publication job could not be quarantined")
	}
	return failQuarantinedPublication(ctx, tx, jobID, message)
}

func resetInterruptedTargets(ctx context.Context, db bun.IDB, jobID string) error {
	var job models.Job
	if err := db.NewSelect().Model(&job).Where("id = ?", jobID).Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return err
	}
	payload := map[string]any{}
	if err := json.Unmarshal([]byte(job.Payload), &payload); err != nil {
		return err
	}
	if strings.EqualFold(strings.TrimSpace(stringPayloadField(payload, "action")), publicationauth.ActionReply) {
		return nil
	}
	receipts, err := publicationauth.JobTargets(ctx, db, job.ScopeID, []string{jobID})
	if err != nil {
		return err
	}
	if len(receipts) == 0 {
		return errTargetsMissing
	}
	renditionIDs := make([]string, 0, len(receipts))
	for _, receipt := range receipts {
		renditionIDs = append(renditionIDs, receipt.RenditionID)
	}
	now := time.Now().UTC()
	if _, err := db.NewUpdate().Model((*models.Rendition)(nil)).
		Set("status = ?", models.RenditionStatusScheduled).
		Set("updated_at = ?", now).
		Where("id IN (?)", bun.List(renditionIDs)).
		Where("status = ?", models.RenditionStatusPublishing).
		Exec(ctx); err != nil {
		return err
	}
	if _, err := db.NewUpdate().Model((*models.RenditionSegment)(nil)).
		Set("status = ?", models.RenditionStatusScheduled).
		Set("updated_at = ?", now).
		Where("rendition_id IN (?)", bun.List(renditionIDs)).
		Where("status = ?", models.RenditionStatusPublishing).
		Exec(ctx); err != nil {
		return err
	}
	return refreshPublicationStatus(ctx, db, job.ScopeID)
}

// refreshPublicationStatus stores what a post's destinations say after one of
// its jobs was recovered. The other destinations keep their own jobs, so one
// interrupted delivery never decides the state of the whole post.
func refreshPublicationStatus(ctx context.Context, db bun.IDB, publicationID string) error {
	state, err := lifecycle.LoadPublicationState(ctx, db, publicationID, "")
	if err != nil {
		return err
	}
	_, err = db.NewUpdate().Model((*models.Publication)(nil)).
		Set("status = ?", state.Status).
		Set("updated_at = ?", time.Now().UTC()).
		Where("id = ? AND status IN (?)", publicationID, bun.List([]string{models.PublicationStatusScheduled, models.PublicationStatusPublishing})).
		Exec(ctx)
	return err
}

func failQuarantinedPublication(ctx context.Context, db bun.IDB, jobID, message string) error {
	var job models.Job
	if err := db.NewSelect().Model(&job).Where("id = ?", jobID).Scan(ctx); err != nil {
		return err
	}
	payload := map[string]any{}
	// A quarantined malformed payload still has a durable aggregate scope.
	_ = json.Unmarshal([]byte(job.Payload), &payload)
	if strings.EqualFold(strings.TrimSpace(stringPayloadField(payload, "action")), publicationauth.ActionReply) {
		return nil
	}
	renditionIDs, err := interruptedQuarantinedRenditionIDs(ctx, db, job, payload)
	if err != nil || len(renditionIDs) == 0 {
		return err
	}
	return failQuarantinedRenditions(ctx, db, job.ScopeID, renditionIDs, message)
}

func interruptedQuarantinedRenditionIDs(
	ctx context.Context,
	db bun.IDB,
	job models.Job,
	payload map[string]any,
) ([]string, error) {
	targetSet := map[string]struct{}{}
	receipts, err := publicationauth.JobTargets(ctx, db, job.ScopeID, []string{job.ID})
	if err != nil {
		return nil, err
	}
	for _, receipt := range receipts {
		targetSet[receipt.RenditionID] = struct{}{}
	}
	// Only a provider write that may have gone out ties an extra destination to
	// this job; a refused one may already belong to a newer job.
	var attemptTargets []string
	attempts := db.NewSelect().Model((*models.ProviderWriteAttempt)(nil)).Column("rendition_id").Where("job_id = ?", job.ID)
	if len(receipts) > 0 {
		attempts = attempts.Where("status IN (?)", bun.List([]string{providerwrite.StatusSending, providerwrite.StatusAmbiguous, providerwrite.StatusAccepted}))
	}
	if err := attempts.Scan(ctx, &attemptTargets); err != nil {
		return nil, err
	}
	for _, renditionID := range attemptTargets {
		if renditionID = strings.TrimSpace(renditionID); renditionID != "" {
			targetSet[renditionID] = struct{}{}
		}
	}
	if payloadTarget := strings.TrimSpace(stringPayloadField(payload, "rendition_id")); payloadTarget != "" {
		owned, err := activeOwner(db, job.ID, "?", payloadTarget).Exists(ctx)
		if err != nil {
			return nil, err
		}
		if owned {
			return nil, nil
		}
		targetSet[payloadTarget] = struct{}{}
	}
	renditionIDs := make([]string, 0, len(targetSet))
	for renditionID := range targetSet {
		renditionIDs = append(renditionIDs, renditionID)
	}
	if len(renditionIDs) == 0 {
		if err := db.NewSelect().Model((*models.Rendition)(nil)).Column("id").
			Where("publication_id = ? AND status IN (?)", job.ScopeID, bun.List([]string{models.RenditionStatusScheduled, models.RenditionStatusPublishing})).
			Where("NOT EXISTS (?)", activeOwner(db, job.ID, "rendition.id")).
			Scan(ctx, &renditionIDs); err != nil {
			return nil, err
		}
		if len(renditionIDs) == 0 {
			return nil, nil
		}
	}
	return renditionIDs, nil
}

// activeOwner selects the other waiting or running jobs that were authorized
// for a destination. Failing one job must not fail what they still deliver.
func activeOwner(db bun.IDB, jobID, destination string, args ...any) *bun.SelectQuery {
	return db.NewSelect().TableExpr("publication_authorizations AS owner").ColumnExpr("1").
		Join("JOIN jobs AS owner_job ON owner_job.id = owner.job_id").
		Where("owner.rendition_id = "+destination, args...).
		Where("owner.action = ? AND owner.job_id <> ?", publicationauth.ActionPublish, jobID).
		Where("owner_job.status IN (?)", bun.List([]string{jobregistry.StatusPending, jobregistry.StatusProcessing}))
}

func failQuarantinedRenditions(
	ctx context.Context,
	db bun.IDB,
	publicationID string,
	renditionIDs []string,
	message string,
) error {
	now := time.Now().UTC()
	for _, query := range []*bun.UpdateQuery{
		db.NewUpdate().Model((*models.Rendition)(nil)).
			Set("status = ?", models.RenditionStatusFailed).
			Set("error_message = ?", message).
			Set("error_retryable = ?", false).
			Set("error_retry_at = NULL").
			Set("updated_at = ?", now).
			Where("id IN (?)", bun.List(renditionIDs)).
			Where("status IN (?)", bun.List([]string{models.RenditionStatusScheduled, models.RenditionStatusPublishing})),
		db.NewUpdate().Model((*models.RenditionSegment)(nil)).
			Set("status = ?", models.RenditionStatusFailed).
			Set("error_message = ?", message).
			Set("error_retryable = ?", false).
			Set("error_retry_at = NULL").
			Set("updated_at = ?", now).
			Where("rendition_id IN (?)", bun.List(renditionIDs)).
			Where("status IN (?)", bun.List([]string{models.RenditionStatusScheduled, models.RenditionStatusPublishing})),
	} {
		if _, err := query.Exec(ctx); err != nil {
			return err
		}
	}
	return refreshPublicationStatus(ctx, db, publicationID)
}

func stringPayloadField(payload map[string]any, key string) string {
	value, _ := payload[key].(string)
	return value
}

// SettlePendingJob decides, in the caller's transaction, what a pending
// publication job that may have been interrupted becomes. Work with a
// protected provider write keeps its operation identity only while its
// authorization receipts still match; provably unsent work is authorized.
// Either way its interrupted destinations return to scheduled, unless the job
// is quarantined.
func SettlePendingJob(ctx context.Context, tx bun.Tx, jobID string) error {
	protected, err := HasProtectedAttempt(ctx, tx, jobID)
	if err != nil {
		return err
	}
	if protected {
		matchesAuthorization, err := usesCurrentAuthorization(ctx, tx, jobID)
		if err != nil {
			return err
		}
		if !matchesAuthorization {
			return quarantineProtectedJob(ctx, tx, jobID)
		}
		if err := verifyPendingAuthorization(ctx, tx, jobID); err != nil {
			return quarantineInvalidJob(ctx, tx, jobID, err)
		}
		return resetInterruptedTargets(ctx, tx, jobID)
	}
	if err := ensurePendingAuthorization(ctx, tx, jobID); err != nil {
		return quarantineInvalidJob(ctx, tx, jobID, err)
	}
	return resetInterruptedTargets(ctx, tx, jobID)
}

// WorkerStoppedMessage records why an interrupted job spent an attempt.
const WorkerStoppedMessage = "The worker stopped while running this job."

func MakeStaleJobPending(
	ctx context.Context,
	tx bun.Tx,
	jobID string,
	cutoff time.Time,
) error {
	result, err := tx.NewUpdate().Model((*models.Job)(nil)).
		Set("status = ?", "pending").
		Set("attempts = attempts + 1").
		Set("last_error = ?", WorkerStoppedMessage).
		Set("locked_at = NULL").
		Set("locked_by = ''").
		Where("id = ? AND status = ?", jobID, "processing").
		Where("locked_at IS NOT NULL AND locked_at <= ?", cutoff).
		Exec(ctx)
	if err != nil {
		return err
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected != 1 {
		return errors.New("stale legacy publication job lock changed during recovery")
	}
	return nil
}

func HasProtectedAttempt(ctx context.Context, db bun.IDB, jobID string) (bool, error) {
	count, err := db.NewSelect().Model((*models.ProviderWriteAttempt)(nil)).
		Where("job_id = ?", jobID).
		Where("status IN (?)", bun.List([]string{
			providerwrite.StatusSending,
			providerwrite.StatusAmbiguous,
			providerwrite.StatusAccepted,
		})).
		Count(ctx)
	if err != nil {
		return false, fmt.Errorf("load protected legacy publication provider attempts: %w", err)
	}
	return count > 0, nil
}

func ensurePendingAuthorization(ctx context.Context, db bun.IDB, jobID string) error {
	err := verifyPendingAuthorization(ctx, db, jobID)
	if !errors.Is(err, errAuthorizationMissing) {
		return err
	}
	// Only genuinely unbound legacy work may acquire a new receipt. Never
	// replace an existing invalid binding, which could authorize changed content.
	if err := publicationauth.AuthorizeLegacyJobs(ctx, db, publicationauth.LegacyJobsInput{JobID: jobID}); err != nil {
		return err
	}
	return verifyPendingAuthorization(ctx, db, jobID)
}

func verifyPendingAuthorization(ctx context.Context, db bun.IDB, jobID string) error {
	var job models.Job
	if err := db.NewSelect().Model(&job).
		Where("id = ? AND type = ? AND status = ?", jobID, jobregistry.TypePublishPublication, jobregistry.StatusPending).
		Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return fmt.Errorf("reload pending legacy publication job: %w", err)
	}
	payload := map[string]any{}
	if err := json.Unmarshal([]byte(job.Payload), &payload); err != nil {
		return fmt.Errorf("%w: payload is not a JSON object", errAuthorizationInvalid)
	}
	publicationID, _ := payload["publication_id"].(string)
	publicationID = strings.TrimSpace(publicationID)
	batchID, _ := payload["authorization_batch_id"].(string)
	batchID = strings.TrimSpace(batchID)
	scheduledAt, _ := payload["authorization_scheduled_at"].(string)
	if publicationID == "" || publicationID != strings.TrimSpace(job.ScopeID) {
		return fmt.Errorf("%w: payload publication does not match its aggregate scope", errAuthorizationInvalid)
	}
	action := strings.TrimSpace(stringPayloadField(payload, "action"))
	if action != "" && action != publicationauth.ActionPublish && action != publicationauth.ActionReply {
		return fmt.Errorf("%w: unsupported action", errAuthorizationInvalid)
	}
	if batchID == "" {
		return verifyUnboundAuthorization(ctx, db, job)
	}
	authorizedAt, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(scheduledAt))
	if err != nil {
		return fmt.Errorf("%w: invalid authorization scheduled time", errAuthorizationInvalid)
	}
	var receipts []models.PublicationAuthorization
	err = db.NewSelect().Model(&receipts).Column("scheduled_at").
		Where("batch_id = ? AND job_id = ? AND publication_id = ?", batchID, job.ID, publicationID).
		Scan(ctx)
	if err != nil {
		return fmt.Errorf("load pending legacy publication authorization receipt: %w", err)
	}
	if len(receipts) == 0 {
		return fmt.Errorf("%w: authorization receipt is missing", errAuthorizationInvalid)
	}
	for _, receipt := range receipts {
		// Authorization is immutable; run_at is a mutable retry/continuation
		// dispatch time. Match receipt precision, as publicationauth does.
		if !receipt.ScheduledAt.UTC().Truncate(time.Microsecond).Equal(authorizedAt.UTC().Truncate(time.Microsecond)) {
			return fmt.Errorf("%w: authorization scheduled time does not match its receipt", errAuthorizationInvalid)
		}
	}
	return nil
}

func verifyUnboundAuthorization(ctx context.Context, db bun.IDB, job models.Job) error {
	protected, err := HasProtectedAttempt(ctx, db, job.ID)
	if err != nil {
		return err
	}
	if protected {
		return fmt.Errorf("%w: protected provider write has no authorization batch binding", errAuthorizationInvalid)
	}
	discarded, err := DiscardPendingJobsWithoutDestinations(ctx, db, strings.TrimSpace(job.ScopeID))
	if err != nil || discarded {
		return err
	}
	return errAuthorizationMissing
}

// LockPublication takes the locks of a write that changes a post, in the order
// request handlers use: the Organization, then the post. Job, rendition and
// account rows come after it.
func LockPublication(ctx context.Context, db bun.IDB, publicationID string) error {
	if strings.TrimSpace(publicationID) == "" {
		return nil
	}
	if err := organizationguard.LockPublication(ctx, db, publicationID); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	var lockedPublicationID string
	return db.NewSelect().Model((*models.Publication)(nil)).Column("id").
		Where("id = ?", publicationID).For("NO KEY UPDATE").Scan(ctx, &lockedPublicationID)
}

func DiscardPendingJobsWithoutDestinations(
	ctx context.Context,
	db bun.IDB,
	publicationID string,
) (bool, error) {
	count, err := db.NewSelect().Model((*models.Rendition)(nil)).
		Where("publication_id = ?", publicationID).
		Count(ctx)
	if err != nil {
		return false, fmt.Errorf("count legacy publication destinations: %w", err)
	}
	if count > 0 {
		return false, nil
	}
	if _, err := db.NewDelete().Model((*models.Job)(nil)).
		Where("type = ? AND status = ? AND scope_id = ?", jobregistry.TypePublishPublication, jobregistry.StatusPending, publicationID).
		Exec(ctx); err != nil {
		return false, fmt.Errorf("remove non-executable legacy publication jobs: %w", err)
	}
	return true, nil
}
