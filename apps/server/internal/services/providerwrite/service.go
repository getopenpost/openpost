package providerwrite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/weblink"
	"github.com/uptrace/bun"
	"github.com/uptrace/bun/dialect/pgdialect"
)

var safeStateValue = regexp.MustCompile(`^[a-zA-Z0-9_.:-]{0,128}$`)

const reconciliationExpiredCode = "provider_reconciliation_expired"

type Service struct {
	db  *bun.DB
	now func() time.Time
}

func New(db *bun.DB) *Service {
	return &Service{db: db, now: func() time.Time { return time.Now().UTC() }}
}

type Control struct {
	service *Service
	attempt *models.ProviderWriteAttempt
	ctx     context.Context
	// entered records that this control committed the sending fence. Only
	// the owner of the fence may persist the attempt's send outcome.
	entered bool
}

// BindPublishRequest attaches the persisted logical identity and durable
// checkpoints to a per-attempt request copy. It never exposes database state
// outside the process or adds any secret material to the request.
func (c *Control) BindPublishRequest(req *platform.PublishRequest) {
	if c == nil || c.attempt == nil || req == nil {
		return
	}
	req.OperationID = c.attempt.OperationID
	req.IdempotencyKey = c.attempt.IdempotencyKey
	req.ResumeProviderState = c.attempt.ProviderState
	req.ResumeProviderReference = c.attempt.ProviderReference
	req.ResumeExternalID = c.attempt.ExternalID
	req.SetWriteFence(c.Begin, c.Checkpoint)
}

// GuardPublishRequest adds the owner's rule to a bound request. It is asked at
// every point where the write can still be stopped: when the fence opens, and
// before an adapter continues a write that began earlier.
func (c *Control) GuardPublishRequest(req *platform.PublishRequest, guard func(context.Context, bun.IDB) error) {
	req.SetWriteFence(func(result platform.PublishResult) error {
		return c.BeginGuarded(result, func(ctx context.Context, tx bun.Tx) error { return guard(ctx, tx) })
	}, c.Checkpoint)
	req.SetStillWanted(func() error { return guard(c.ctx, c.service.db) })
}

func (c *Control) Begin(result platform.PublishResult) error { return c.BeginGuarded(result, nil) }

// BeginGuarded commits owner authorization and write admission under one fence.
// The guard must not perform provider I/O; the transaction ends before sending.
func (c *Control) BeginGuarded(result platform.PublishResult, guard func(context.Context, bun.Tx) error) error {
	if c == nil || c.service == nil || c.attempt == nil {
		return errors.New("provider write control is unavailable")
	}
	now := c.service.now()
	result = normalizeResult(result)
	retrySafety := result.RetrySafety
	if retrySafety == "" {
		retrySafety = platform.PublishRetryNever
	}
	idempotencyExpiresAt := c.attempt.IdempotencyExpiresAt
	if result.IdempotencyTTL > 0 && idempotencyExpiresAt.IsZero() {
		// A replay keeps the deadline of the write it repeats, because the
		// provider counts from the first use of the key.
		idempotencyExpiresAt = now.Add(result.IdempotencyTTL)
	}
	query := c.service.db.NewUpdate().Model((*models.ProviderWriteAttempt)(nil)).
		Set("status = ?", StatusSending).
		Set("submission_state = ?", platform.PublishSubmissionUnknown).
		Set("provider_state = ?", result.ProviderState).
		Set("provider_reference = ?", result.ProviderReference).
		Set("retry_safety = ?", retrySafety).
		Set("sending_started_at = ?", now).
		Set("updated_at = ?", now).
		Where("id = ? AND status = ?", c.attempt.ID, StatusPrepared)
	if !idempotencyExpiresAt.IsZero() {
		query = query.Set("idempotency_expires_at = ?", idempotencyExpiresAt)
	}
	durableCtx, cancel := DurableContext(c.ctx)
	defer cancel()
	err := c.service.db.RunInTx(durableCtx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		if guard != nil {
			if err := guard(txCtx, tx); err != nil {
				return err
			}
		}
		if err := RequireCurrentJobExecution(txCtx, tx, c.attempt.JobID); err != nil {
			return err
		}
		updated, updateErr := query.Conn(tx).Exec(txCtx)
		if updateErr != nil {
			return fmt.Errorf("enter provider write fence: %w", updateErr)
		}
		rows, _ := updated.RowsAffected()
		if rows != 1 {
			return ErrWriteInProgress
		}
		return c.service.syncDeliveryTx(txCtx, tx, c.attempt.ID, false)
	})
	if err != nil {
		return err
	}
	c.entered = true
	c.attempt.Status = StatusSending
	c.attempt.SubmissionState = string(platform.PublishSubmissionUnknown)
	c.attempt.ProviderState = result.ProviderState
	c.attempt.ProviderReference = result.ProviderReference
	c.attempt.RetrySafety = string(retrySafety)
	c.attempt.SendingStartedAt = now
	c.attempt.IdempotencyExpiresAt = idempotencyExpiresAt
	return nil
}

func (c *Control) Checkpoint(result platform.PublishResult) error {
	if c == nil || c.service == nil || c.attempt == nil {
		return errors.New("provider write control is unavailable")
	}
	result = normalizeResult(result)
	if result.SubmissionState != platform.PublishSubmissionAccepted &&
		result.SubmissionState != platform.PublishSubmissionPending {
		return fmt.Errorf("unsupported provider write checkpoint state %q", result.SubmissionState)
	}
	return c.service.persistResult(c.ctx, c.attempt, result, nil, false)
}

func (s *Service) Execute(
	ctx context.Context,
	input Input,
	send SendFunc,
	reconcile ReconcileFunc,
	resumeOptions ...ResumeFunc,
) (platform.PublishResult, error) {
	input = normalizeInput(input)
	if err := validateInput(input); err != nil {
		return platform.PublishResult{}, err
	}
	if send == nil {
		return platform.PublishResult{}, errors.New("provider write send function is required")
	}
	attempt, err := s.loadOrCreateAttempt(ctx, input)
	if err != nil {
		return platform.PublishResult{}, err
	}
	if err := validateAttempt(input, attempt); err != nil {
		return platform.PublishResult{}, err
	}
	var resume ResumeFunc
	if len(resumeOptions) > 0 {
		resume = resumeOptions[0]
	}
	return s.executeAttempt(ctx, input, attempt, send, reconcile, resume)
}

func (s *Service) executeAttempt(
	ctx context.Context,
	input Input,
	attempt *models.ProviderWriteAttempt,
	send SendFunc,
	reconcile ReconcileFunc,
	resume ResumeFunc,
) (platform.PublishResult, error) {
	if s.reconciliationExpired(attempt) {
		return s.expireReconciliation(ctx, attempt)
	}
	switch attempt.Status {
	case StatusAccepted:
		return resultFromAttempt(attempt), nil
	case StatusPrepared:
		return s.sendPrepared(ctx, attempt, send)
	case StatusSending:
		if attempt.SubmissionState == string(platform.PublishSubmissionPending) && attempt.ProviderReference != "" {
			if resume != nil {
				return s.resume(ctx, attempt, resume)
			}
			if reconcile != nil {
				return s.reconcile(ctx, attempt, reconcile)
			}
		}
		return platform.PublishResult{}, &OutcomeError{Kind: StatusAmbiguous, Err: ErrWriteInProgress}
	case StatusAmbiguous:
		return s.resumeAmbiguous(ctx, input, attempt, send, reconcile, resume)
	case StatusDefiniteFailure:
		return s.resumeDefiniteFailure(ctx, input, attempt, send)
	default:
		return platform.PublishResult{}, fmt.Errorf("invalid provider write attempt status %q", attempt.Status)
	}
}

func (s *Service) reconciliationExpired(attempt *models.ProviderWriteAttempt) bool {
	if attempt.Status != StatusSending && attempt.Status != StatusAmbiguous {
		return false
	}
	if attempt.SafeErrorCode == reconciliationExpiredCode {
		return true
	}
	if attempt.ProviderState == "scheduled" || attempt.ProviderState == DeliveryProviderScheduled {
		return false
	}
	limit := 24 * time.Hour
	if attempt.Provider == "tiktok" && attempt.ProviderState == "inbox_delivered" {
		limit = 30 * 24 * time.Hour
	}
	started := attempt.SendingStartedAt
	if started.IsZero() {
		started = attempt.CreatedAt
	}
	return !started.IsZero() && !s.now().Before(started.Add(limit))
}

func (s *Service) expireReconciliation(ctx context.Context, attempt *models.ProviderWriteAttempt) (platform.PublishResult, error) {
	result := resultFromAttempt(attempt)
	result.RetrySafety = platform.PublishRetryNever
	if err := s.persistAmbiguous(ctx, attempt, result, ErrReconciliationExpired); err != nil {
		return platform.PublishResult{}, err
	}
	current, err := s.loadAttempt(ctx, attempt.ID)
	if err != nil {
		return platform.PublishResult{}, err
	}
	if current.Status == StatusAccepted {
		return resultFromAttempt(current), nil
	}
	return platform.PublishResult{}, &OutcomeError{Kind: StatusAmbiguous, ProviderState: current.ProviderState, Err: ErrReconciliationExpired}
}

func (s *Service) resumeAmbiguous(
	ctx context.Context,
	input Input,
	attempt *models.ProviderWriteAttempt,
	send SendFunc,
	reconcile ReconcileFunc,
	resume ResumeFunc,
) (platform.PublishResult, error) {
	if attempt.ProviderReference != "" {
		if resume != nil {
			return s.resume(ctx, attempt, resume)
		}
		if reconcile != nil {
			return s.reconcile(ctx, attempt, reconcile)
		}
	}
	if !idempotentRetryAvailable(attempt, s.now()) {
		return platform.PublishResult{}, storedAttemptError(attempt)
	}
	next, err := s.createNextAttempt(ctx, input, attempt.AttemptNumber+1, attempt.IdempotencyExpiresAt)
	if err != nil {
		return platform.PublishResult{}, err
	}
	return s.sendPrepared(ctx, next, send)
}

func (s *Service) resume(ctx context.Context, attempt *models.ProviderWriteAttempt, resume ResumeFunc) (platform.PublishResult, error) {
	if !attempt.ReconcileAfter.IsZero() && s.now().Before(attempt.ReconcileAfter) {
		return platform.PublishResult{}, pendingError(resultFromAttempt(attempt))
	}
	previousHTTPStatus := attempt.ErrorHTTPStatus
	control := &Control{service: s, attempt: attempt, ctx: ctx}
	result, resumeErr := resume(ctx, control, attempt.ProviderReference)
	current, loadErr := s.loadAttempt(ctx, attempt.ID)
	if loadErr != nil {
		return platform.PublishResult{}, loadErr
	}
	if current.Status == StatusAccepted {
		return s.alreadyAccepted(ctx, current, result)
	}
	if current.Status != StatusSending && current.Status != StatusAmbiguous && !isLive(result) {
		return platform.PublishResult{}, fmt.Errorf("provider write attempt changed to %q during resume", current.Status)
	}
	if errors.Is(resumeErr, platform.ErrUnreadableCheckpoint) {
		return s.giveUpOnCheckpoint(ctx, current, resumeErr)
	}
	result = mergeResult(resultFromAttempt(current), result)
	proof := settlingProof(current, result)
	switch {
	case result.SubmissionState == platform.PublishSubmissionAccepted:
		// An error beside an acceptance belongs to a later step.
		if err := s.persistResult(ctx, current, result, resumeErr, true); err != nil {
			return platform.PublishResult{}, err
		}
		return result, nil
	case proof != "":
		// A resumed step may be one of several, so only a failure before any
		// send keeps the offer to repeat the whole operation.
		if proof == platform.RefusalAnswered {
			result.RetrySafety = platform.PublishRetryNever
		}
		return s.settleRefusal(ctx, current, proof, result.RetrySafety, resumeErr)
	default:
		result.SubmissionState = platform.PublishSubmissionPending
		result.RetrySafety = platform.PublishRetryReconcileOnly
		result = applyPendingReconcileBackoff(current, previousHTTPStatus, result, resumeErr, s.now())
		if err := s.persistResult(ctx, current, result, resumeErr, true); err != nil {
			return platform.PublishResult{}, err
		}
		return platform.PublishResult{}, pendingError(result)
	}
}

// giveUpOnCheckpoint hands a write to a person when its saved reference cannot
// be used. The provider said nothing, so the outcome stays unknown. Dropping
// the reference ends reconciliation and blocks every replay.
func (s *Service) giveUpOnCheckpoint(ctx context.Context, attempt *models.ProviderWriteAttempt, cause error) (platform.PublishResult, error) {
	slog.WarnContext(ctx, "provider write checkpoint cannot be used",
		"attempt_id", attempt.ID, "provider", attempt.Provider, "provider_reference", attempt.ProviderReference)
	result := platform.PublishResult{ProviderState: attempt.ProviderState, RetrySafety: platform.PublishRetryNever}
	if err := s.persistAmbiguous(ctx, attempt, result, cause); err != nil {
		return platform.PublishResult{}, errors.Join(cause, err)
	}
	return platform.PublishResult{}, &OutcomeError{Kind: StatusAmbiguous, Err: errors.Join(ErrOutcomeAmbiguous, cause)}
}

// settlingProof returns the proof that ends this attempt as a definite failure.
// Once a post id is known, only the provider's own report about that post can.
func settlingProof(attempt *models.ProviderWriteAttempt, result platform.PublishResult) platform.RefusalProof {
	proof := result.RefusalProof()
	if attempt.ExternalID != "" && proof != platform.RefusalReported {
		return ""
	}
	return proof
}

func (s *Service) settleRefusal(
	ctx context.Context,
	attempt *models.ProviderWriteAttempt,
	proof platform.RefusalProof,
	retrySafety platform.PublishRetrySafety,
	cause error,
) (platform.PublishResult, error) {
	if cause == nil {
		cause = errors.New("provider rejected the submitted write")
	}
	if err := s.persistDefiniteFailure(ctx, attempt, proof, retrySafety, cause); err != nil {
		return platform.PublishResult{}, err
	}
	return platform.PublishResult{}, cause
}

func (s *Service) resumeDefiniteFailure(
	ctx context.Context,
	input Input,
	attempt *models.ProviderWriteAttempt,
	send SendFunc,
) (platform.PublishResult, error) {
	if attempt.RetrySafety != string(platform.PublishRetrySafe) && !idempotentRetryAvailable(attempt, s.now()) {
		return platform.PublishResult{}, storedAttemptError(attempt)
	}
	next, err := s.createNextAttempt(ctx, input, attempt.AttemptNumber+1, time.Time{})
	if err != nil {
		return platform.PublishResult{}, err
	}
	return s.sendPrepared(ctx, next, send)
}

//nolint:gocyclo // Every provider outcome remains visible in this durable state-machine boundary.
func (s *Service) sendPrepared(ctx context.Context, attempt *models.ProviderWriteAttempt, send SendFunc) (platform.PublishResult, error) {
	// Only a replay has a deadline before it is sent.
	replay := !attempt.IdempotencyExpiresAt.IsZero()
	if replay && !s.now().Before(attempt.IdempotencyExpiresAt) {
		return s.persistUnknownReplay(ctx, attempt, platform.PublishResult{}, ErrOutcomeAmbiguous)
	}
	control := &Control{service: s, attempt: attempt, ctx: ctx}
	result, sendErr := send(platform.WithWriteKey(ctx, attempt.IdempotencyKey), control)
	current, loadErr := s.loadAttempt(ctx, attempt.ID)
	if loadErr != nil {
		return platform.PublishResult{}, loadErr
	}
	if current.Status == StatusAccepted {
		return s.alreadyAccepted(ctx, current, result)
	}
	if !control.entered && (errors.Is(sendErr, ErrWriteInProgress) || current.Status == StatusSending || current.Status == StatusAmbiguous) {
		// This caller never owned the fence: its lease was reclaimed, another
		// caller entered first, or a pre-send check failed while an active
		// owner holds the attempt. Leave the owner's durable state untouched.
		if sendErr == nil || errors.Is(sendErr, ErrWriteInProgress) {
			return platform.PublishResult{}, &OutcomeError{Kind: StatusAmbiguous, Err: ErrWriteInProgress}
		}
		return platform.PublishResult{}, sendErr
	}
	if current.Status == StatusPrepared {
		if sendErr == nil {
			sendErr = ErrFenceNotEntered
		}
		if replay {
			return s.persistUnknownReplay(ctx, current, result, sendErr)
		}
		if err := s.persistDefiniteFailure(ctx, current, platform.RefusalNotSent, platform.PublishRetrySafe, sendErr); err != nil {
			return platform.PublishResult{}, err
		}
		return platform.PublishResult{}, sendErr
	}
	if errors.Is(sendErr, platform.ErrUnreadableCheckpoint) {
		return s.giveUpOnCheckpoint(ctx, current, sendErr)
	}
	claimed := result
	if current.Status == StatusAmbiguous && control.entered {
		// Stale-lease recovery marked this in-flight send ambiguous. A
		// confirmed provider outcome is stronger evidence than the
		// interruption marker, so record it instead of discarding a live
		// post id. Any other outcome stays ambiguous.
		confirmed := result.SubmissionState == platform.PublishSubmissionAccepted ||
			(sendErr == nil && result.SubmissionState == platform.PublishSubmissionPending)
		if !confirmed {
			cause := sendErr
			if cause == nil {
				cause = errors.New("provider returned an unconfirmed submission state")
			}
			return platform.PublishResult{}, &OutcomeError{Kind: StatusAmbiguous, Err: errors.Join(ErrOutcomeAmbiguous, cause)}
		}
	} else if current.Status != StatusSending && !isLive(result) {
		return platform.PublishResult{}, fmt.Errorf("provider write attempt changed to %q during send", current.Status)
	}
	result = mergeResult(resultFromAttempt(current), result)
	if sendErr == nil && result.SubmissionState == "" {
		result.SubmissionState = platform.PublishSubmissionAccepted
	}
	if claimed.SubmissionState == platform.PublishSubmissionAccepted && result.ExternalID == "" && result.ProviderReference == "" {
		// A provider acceptance without a native id or a reference to
		// reconcile with proves nothing, and there is nothing to
		// reconcile it with later. Holding it pending would strand the
		// write in an un-reconcilable loop, so fail it as ambiguous with
		// never-retry safety: the delivery resolves to manual resolution
		// and retry selection excludes it.
		result.RetrySafety = platform.PublishRetryNever
		ambiguousErr := errors.New("provider accepted the write without a post id or reconciliation reference")
		if err := s.persistAmbiguous(ctx, current, result, ambiguousErr); err != nil {
			return platform.PublishResult{}, errors.Join(ambiguousErr, err)
		}
		return platform.PublishResult{}, &OutcomeError{
			Kind: StatusAmbiguous, Retryable: false, Err: errors.Join(ErrOutcomeAmbiguous, ambiguousErr),
		}
	}
	if result.SubmissionState == platform.PublishSubmissionAccepted {
		// An error beside an acceptance belongs to a later step. It is kept
		// for diagnostics and never blamed on the live post.
		if err := s.persistResult(ctx, current, result, sendErr, false); err != nil {
			return platform.PublishResult{}, &OutcomeError{Kind: StatusAmbiguous, Err: errors.Join(ErrOutcomeAmbiguous, err)}
		}
		return result, nil
	}
	if result.SubmissionState == platform.PublishSubmissionPending {
		return s.persistPendingSend(ctx, current, result, sendErr)
	}
	if replay && result.ProviderReference == "" {
		return s.persistUnknownReplay(ctx, current, result, sendErr)
	}
	return s.persistSendFailure(ctx, current, claimed, result, sendErr)
}

// persistUnknownReplay records a replay that did not succeed. Even a proven
// refusal is only about the replay: the write it repeats may be live. The same
// key stays safe to repeat until its deadline.
func (s *Service) persistUnknownReplay(ctx context.Context, attempt *models.ProviderWriteAttempt, result platform.PublishResult, sendErr error) (platform.PublishResult, error) {
	if sendErr == nil {
		sendErr = errors.New("provider returned an unknown submission state")
	}
	retryable := s.now().Before(attempt.IdempotencyExpiresAt)
	result.RetrySafety = platform.PublishRetryNever
	if retryable {
		result.RetrySafety = platform.PublishRetryIdempotent
	}
	if err := s.persistAmbiguous(ctx, attempt, result, sendErr); err != nil {
		return platform.PublishResult{}, errors.Join(sendErr, err)
	}
	retryAfter := 30 * time.Second
	var answer *platform.HTTPError
	if errors.As(sendErr, &answer) {
		retryAfter = max(retryAfter, answer.RetryAfter)
	}
	return platform.PublishResult{}, &OutcomeError{
		Kind: StatusAmbiguous, Retryable: retryable, RetryAfter: retryAfter,
		Err: errors.Join(ErrOutcomeAmbiguous, sendErr),
	}
}

func (s *Service) reconcile(ctx context.Context, attempt *models.ProviderWriteAttempt, reconcile ReconcileFunc) (platform.PublishResult, error) {
	if !attempt.ReconcileAfter.IsZero() && s.now().Before(attempt.ReconcileAfter) {
		return platform.PublishResult{}, pendingError(resultFromAttempt(attempt))
	}
	result, reconcileErr := reconcile(ctx, attempt.ProviderReference)
	if errors.Is(reconcileErr, platform.ErrUnreadableCheckpoint) {
		return s.giveUpOnCheckpoint(ctx, attempt, reconcileErr)
	}
	result = mergeResult(resultFromAttempt(attempt), result)
	switch {
	case result.SubmissionState == platform.PublishSubmissionAccepted:
		if err := s.persistResult(ctx, attempt, result, reconcileErr, true); err != nil {
			return platform.PublishResult{}, err
		}
		return result, nil
	// Reconciliation only looks, so an error here is a failed look. Only the
	// provider's report about the submitted write can end it.
	case result.RefusalProof() == platform.RefusalReported:
		return s.settleRefusal(ctx, attempt, platform.RefusalReported, platform.PublishRetryNever, reconcileErr)
	default:
		result.SubmissionState = platform.PublishSubmissionPending
		result.RetrySafety = platform.PublishRetryReconcileOnly
		result = applyPendingReconcileBackoff(attempt, attempt.ErrorHTTPStatus, result, reconcileErr, s.now())
		if err := s.persistResult(ctx, attempt, result, reconcileErr, true); err != nil {
			return platform.PublishResult{}, err
		}
		return platform.PublishResult{}, pendingError(result)
	}
}

func (s *Service) persistSendFailure(
	ctx context.Context,
	attempt *models.ProviderWriteAttempt,
	claimed, result platform.PublishResult,
	sendErr error,
) (platform.PublishResult, error) {
	if sendErr == nil {
		sendErr = errors.New("provider returned an unknown submission state")
	}
	proof, retrySafety := settlingProof(attempt, result), result.RetrySafety
	if proof == "" && errorSettlesSend(attempt, claimed, sendErr) {
		proof, retrySafety = platform.ErrorRefusalProof(sendErr), platform.PublishRetrySafe
	}
	if proof != "" {
		return s.settleRefusal(ctx, attempt, proof, retrySafety, sendErr)
	}
	if result.ProviderReference != "" && (claimed.SubmissionState == platform.PublishSubmissionRejected || awaitsReconciliation(attempt)) {
		// The reference can still tell what happened.
		result.SubmissionState = platform.PublishSubmissionPending
		result.RetrySafety = platform.PublishRetryReconcileOnly
		return s.persistPendingSend(ctx, attempt, result, sendErr)
	}
	if err := s.persistAmbiguous(ctx, attempt, result, sendErr); err != nil {
		return platform.PublishResult{}, errors.Join(sendErr, err)
	}
	retryable := idempotentRetryAvailable(attempt, s.now())
	return platform.PublishResult{}, &OutcomeError{
		Kind: StatusAmbiguous, Retryable: retryable, RetryAfter: 30 * time.Second,
		Err: errors.Join(ErrOutcomeAmbiguous, sendErr),
	}
}

func (s *Service) persistPendingSend(
	ctx context.Context,
	attempt *models.ProviderWriteAttempt,
	result platform.PublishResult,
	sendErr error,
) (platform.PublishResult, error) {
	result = applyPendingReconcileBackoff(attempt, attempt.ErrorHTTPStatus, result, sendErr, s.now())
	if err := s.persistResult(ctx, attempt, result, sendErr, false); err != nil {
		return platform.PublishResult{}, &OutcomeError{Kind: StatusAmbiguous, Err: errors.Join(ErrOutcomeAmbiguous, err)}
	}
	return platform.PublishResult{}, pendingError(result)
}

// errorSettlesSend reports whether an error alone proves the send was refused.
// After the adapter saved a reference the error may concern a later lookup, so
// the adapter must then also say that the write itself was rejected.
func errorSettlesSend(attempt *models.ProviderWriteAttempt, claimed platform.PublishResult, sendErr error) bool {
	if attempt.ExternalID != "" ||
		(awaitsReconciliation(attempt) && claimed.SubmissionState != platform.PublishSubmissionRejected) {
		return false
	}
	return platform.ErrorProvesRefusal(sendErr)
}

// awaitsReconciliation reports that the adapter saved a provider reference
// after entering the fence.
func awaitsReconciliation(attempt *models.ProviderWriteAttempt) bool {
	return attempt.ProviderReference != "" && attempt.SubmissionState == string(platform.PublishSubmissionPending)
}

// alreadyAccepted returns the acceptance an adapter checkpointed itself. Parts
// refused after that checkpoint arrive only now.
func (s *Service) alreadyAccepted(ctx context.Context, attempt *models.ProviderWriteAttempt, returned platform.PublishResult) (platform.PublishResult, error) {
	durableCtx, cancel := DurableContext(ctx)
	defer cancel()
	if err := RecordRefusedParts(durableCtx, s.db, attempt.RenditionID, returned.RefusedParts); err != nil {
		return platform.PublishResult{}, err
	}
	return resultFromAttempt(attempt), nil
}

// RecordRefusedParts adds what a live post is missing to its destination. The
// destination holds it from the moment the network answered, so a worker that
// stops before the post is marked published loses nothing.
func RecordRefusedParts(ctx context.Context, db bun.IDB, renditionID string, parts []platform.PostPart) error {
	if renditionID == "" || len(parts) == 0 {
		return nil
	}
	if _, err := db.NewUpdate().Model((*models.Rendition)(nil)).
		Set("refused_parts = ARRAY(SELECT DISTINCT part FROM unnest(refused_parts || ?::text[]) AS part ORDER BY part)", pgdialect.Array(parts)).
		Where("id = ?", renditionID).
		Exec(ctx); err != nil {
		return fmt.Errorf("record refused post parts: %w", err)
	}
	return nil
}

// isLive reports whether a result proves a live post, whatever another worker
// has recorded about its write.
func isLive(result platform.PublishResult) bool {
	return result.SubmissionState == platform.PublishSubmissionAccepted && result.ExternalID != ""
}

func (s *Service) persistResult(
	ctx context.Context,
	attempt *models.ProviderWriteAttempt,
	result platform.PublishResult,
	resultErr error,
	reconciled bool,
) error {
	result = normalizeResult(result)
	if result.SubmissionState != platform.PublishSubmissionAccepted && s.reconciliationExpired(attempt) {
		_, err := s.expireReconciliation(ctx, attempt)
		return err
	}
	now := s.now()
	status := StatusSending
	completedAt := any(nil)
	if result.SubmissionState == platform.PublishSubmissionAccepted {
		status = StatusAccepted
		completedAt = now
	}
	reconcileAt := any(nil)
	if result.ReconcileAfter > 0 {
		reconcileAt = now.Add(result.ReconcileAfter)
	}
	open := []string{StatusSending, StatusAmbiguous}
	if isLive(result) {
		open = append(open, StatusDefiniteFailure)
	}
	durableCtx, cancel := DurableContext(ctx)
	defer cancel()
	err := s.db.RunInTx(durableCtx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		query := tx.NewUpdate().Model((*models.ProviderWriteAttempt)(nil)).
			Set("status = ?", status).
			Set("submission_state = ?", result.SubmissionState).
			Set("provider_state = ?", result.ProviderState).
			Set("provider_reference = ?", result.ProviderReference).
			Set("retry_safety = ?", firstRetrySafety(result.RetrySafety, platform.PublishRetryNever)).
			Set("external_id = ?", result.ExternalID).
			Set("external_url = ?", result.ExternalURL).
			Apply(withProviderError(resultErr)).
			Set("reconcile_after = ?", reconcileAt).
			Set("completed_at = ?", completedAt).
			Set("updated_at = ?", now).
			Where("id = ? AND status IN (?)", attempt.ID, bun.List(open))
		if result.SubmissionState != platform.PublishSubmissionAccepted {
			if err := requireNotSuperseded(txCtx, tx); err != nil {
				return err
			}
			query = query.Where("safe_error_code != ?", reconciliationExpiredCode)
		}
		updated, updateErr := query.Exec(txCtx)
		if updateErr != nil {
			return updateErr
		}
		rows, _ := updated.RowsAffected()
		if rows != 1 {
			var current models.ProviderWriteAttempt
			if err := tx.NewSelect().Model(&current).Where("id = ?", attempt.ID).Scan(txCtx); err != nil {
				return err
			}
			if current.SafeErrorCode == reconciliationExpiredCode {
				return &OutcomeError{Kind: StatusAmbiguous, ProviderState: current.ProviderState, Err: ErrReconciliationExpired}
			}
			return errors.New("attempt is no longer active")
		}
		if err := s.syncDeliveryTx(txCtx, tx, attempt.ID, reconciled); err != nil {
			return err
		}
		if result.ExternalID == "" {
			return nil
		}
		return RecordRefusedParts(txCtx, tx, attempt.RenditionID, result.RefusedParts)
	})
	if err != nil {
		return fmt.Errorf("persist provider write result: %w", err)
	}
	return nil
}

// persistDefiniteFailure records that the write published nothing. Callers
// must hold proof; anything less goes to persistAmbiguous or persistResult.
func (s *Service) persistDefiniteFailure(
	ctx context.Context,
	attempt *models.ProviderWriteAttempt,
	proof platform.RefusalProof,
	retrySafety platform.PublishRetrySafety,
	failure error,
) error {
	submission := proof.SubmissionState()
	if submission == platform.PublishSubmissionUnknown {
		return errors.New("provider write cannot fail definitely without proof")
	}
	now := s.now()
	durableCtx, cancel := DurableContext(ctx)
	defer cancel()
	return s.db.RunInTx(durableCtx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		if err := requireNotSuperseded(txCtx, tx); err != nil {
			return err
		}
		result, err := tx.NewUpdate().Model((*models.ProviderWriteAttempt)(nil)).
			Set("status = ?", StatusDefiniteFailure).
			Set("submission_state = ?", submission).
			Set("retry_safety = ?", retrySafety).
			Apply(withProviderError(failure)).
			Set("completed_at = ?", now).
			Set("updated_at = ?", now).
			// A resumed attempt may already be ambiguous when the provider
			// settles it; an expired one stays with the person resolving it.
			Where("id = ? AND status IN (?, ?, ?)", attempt.ID, StatusPrepared, StatusSending, attempt.Status).
			Where("safe_error_code != ?", reconciliationExpiredCode).
			Exec(txCtx)
		if err != nil {
			return err
		}
		rows, _ := result.RowsAffected()
		if rows == 0 {
			return nil
		}
		return s.syncDeliveryTx(txCtx, tx, attempt.ID, false)
	})
}

func (s *Service) persistAmbiguous(ctx context.Context, attempt *models.ProviderWriteAttempt, result platform.PublishResult, failure error) error {
	now := s.now()
	retrySafety := firstRetrySafety(result.RetrySafety, platform.PublishRetryNever)
	if retrySafety == platform.PublishRetrySafe {
		// Nothing makes an unknown outcome safe to send again.
		retrySafety = platform.PublishRetryNever
	}
	durableCtx, cancel := DurableContext(ctx)
	defer cancel()
	return s.db.RunInTx(durableCtx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		if err := requireNotSuperseded(txCtx, tx); err != nil {
			return err
		}
		updated, err := tx.NewUpdate().Model((*models.ProviderWriteAttempt)(nil)).
			Set("status = ?", StatusAmbiguous).
			Set("submission_state = ?", platform.PublishSubmissionUnknown).
			Set("provider_state = ?", result.ProviderState).
			Set("provider_reference = ?", result.ProviderReference).
			Set("retry_safety = ?", retrySafety).
			Apply(withProviderError(failure)).
			Set("reconcile_after = NULL").
			Set("completed_at = ?", now).
			Set("updated_at = ?", now).
			Where("id = ? AND status IN (?, ?, ?)", attempt.ID, StatusSending, StatusAmbiguous, attempt.Status).
			Exec(txCtx)
		if err != nil {
			return err
		}
		rows, _ := updated.RowsAffected()
		if rows == 0 {
			return nil
		}
		return s.syncDeliveryTx(txCtx, tx, attempt.ID, false)
	})
}

// HasReceipt reports whether the latest write can finish without a new
// submission. Older attempts must not exempt a fresh send from preflight.
func (s *Service) HasReceipt(ctx context.Context, operationID string) (bool, error) {
	attempt, err := s.latestAttempt(ctx, operationID)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	switch attempt.Status {
	case StatusAccepted:
		return true, nil
	case StatusSending:
		return attempt.ProviderReference != "" && attempt.SubmissionState == string(platform.PublishSubmissionPending), nil
	case StatusAmbiguous:
		return attempt.ProviderReference != "", nil
	}
	return false, nil
}

func (s *Service) latestAttempt(ctx context.Context, operationID string) (*models.ProviderWriteAttempt, error) {
	var attempt models.ProviderWriteAttempt
	err := s.db.NewSelect().Model(&attempt).
		Where("operation_id = ?", operationID).
		Order("attempt_number DESC").
		Limit(1).
		Scan(ctx)
	return &attempt, err
}

func (s *Service) loadOrCreateAttempt(ctx context.Context, input Input) (*models.ProviderWriteAttempt, error) {
	attempt, err := s.latestAttempt(ctx, input.OperationID)
	if err == nil {
		return attempt, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("load provider write attempt: %w", err)
	}
	return s.createNextAttempt(ctx, input, 1, time.Time{})
}

// createNextAttempt prepares a new send. replayUntil is set when it repeats a
// write whose outcome is unknown, under the same idempotency key.
func (s *Service) createNextAttempt(ctx context.Context, input Input, number int, replayUntil time.Time) (*models.ProviderWriteAttempt, error) {
	now := s.now()
	attempt := &models.ProviderWriteAttempt{
		ID: uuid.NewString(), OperationID: input.OperationID, AttemptNumber: number,
		JobID: input.JobID, AuthorizationID: input.AuthorizationID,
		WorkspaceID: input.WorkspaceID, PublicationID: input.PublicationID,
		RenditionID: input.RenditionID, SocialAccountID: input.SocialAccountID,
		TargetKey: input.TargetKey, Provider: input.Provider, Operation: input.Operation,
		PayloadFingerprint: input.PayloadFingerprint, Status: StatusPrepared,
		SubmissionState: string(platform.PublishSubmissionNotSent),
		RetrySafety:     string(platform.PublishRetrySafe),
		IdempotencyKey:  operationIdempotencyKey(input.OperationID),

		IdempotencyExpiresAt: replayUntil,
		CreatedAt:            now, UpdatedAt: now,
	}
	err := s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		if _, insertErr := tx.NewInsert().Model(attempt).Exec(txCtx); insertErr != nil {
			return insertErr
		}
		return s.syncDeliveryTx(txCtx, tx, attempt.ID, false)
	})
	if err != nil {
		// A concurrent caller may have inserted this attempt number first.
		// Only a unique violation with a row at or beyond the requested
		// number proves that conflict; anything else is a failed insert.
		if database.IsUniqueViolation(err) {
			var active models.ProviderWriteAttempt
			loadErr := s.db.NewSelect().Model(&active).
				Where("operation_id = ?", input.OperationID).
				Order("attempt_number DESC").Limit(1).Scan(ctx)
			if loadErr == nil && active.AttemptNumber >= number {
				return &active, nil
			}
		}
		return nil, fmt.Errorf("create provider write attempt: %w", err)
	}
	return attempt, nil
}

func (s *Service) loadAttempt(ctx context.Context, id string) (*models.ProviderWriteAttempt, error) {
	// Settlement must still observe an accepted write after the caller leaves.
	ctx, cancel := DurableContext(ctx)
	defer cancel()
	var attempt models.ProviderWriteAttempt
	if err := s.db.NewSelect().Model(&attempt).Where("id = ?", id).Scan(ctx); err != nil {
		return nil, fmt.Errorf("reload provider write attempt: %w", err)
	}
	return &attempt, nil
}

func (s *Service) syncDeliveryTx(
	ctx context.Context,
	tx bun.Tx,
	attemptID string,
	reconciled bool,
) error {
	var attempt models.ProviderWriteAttempt
	if err := tx.NewSelect().Model(&attempt).Where("id = ?", attemptID).Scan(ctx); err != nil {
		return err
	}
	return s.projectDelivery(ctx, tx, attempt, reconciled)
}

func (s *Service) projectDelivery(ctx context.Context, tx bun.Tx, attempt models.ProviderWriteAttempt, reconciled bool) error {
	if attempt.PublicationID == "" || attempt.RenditionID == "" || attempt.Operation != OperationPublish {
		return nil
	}
	now := s.now()
	delivery := &models.ProviderDelivery{
		ID:                      uuid.NewString(),
		WorkspaceID:             attempt.WorkspaceID,
		PublicationID:           attempt.PublicationID,
		RenditionID:             attempt.RenditionID,
		SocialAccountID:         attempt.SocialAccountID,
		TargetKey:               attempt.TargetKey,
		Provider:                attempt.Provider,
		State:                   deliveryState(attempt),
		TerminalReason:          deliveryTerminalReason(attempt),
		CurrentAttemptID:        attempt.ID,
		CurrentAttemptNumber:    attempt.AttemptNumber,
		CurrentAttemptCreatedAt: attempt.CreatedAt,
		ExternalID:              attempt.ExternalID,
		ExternalURL:             attempt.ExternalURL,
		RetrySafety:             attempt.RetrySafety,
		SafeErrorClass:          attempt.SafeErrorClass,
		SafeErrorCode:           attempt.SafeErrorCode,
		MediaFailure:            attempt.MediaFailure,
		ErrorHTTPStatus:         attempt.ErrorHTTPStatus,
		NextReconciliationAt:    attempt.ReconcileAfter,
		CreatedAt:               now,
		UpdatedAt:               now,
	}
	if reconciled {
		delivery.LastReconciledAt = now
	}
	// Bun aliases the insert target as provider_delivery. Qualify existing-row
	// references so Postgres does not confuse them with EXCLUDED columns.
	const targetAlias = "provider_delivery"
	query := tx.NewInsert().Model(delivery).
		On("CONFLICT (rendition_id, target_key) DO UPDATE").
		Set("workspace_id = EXCLUDED.workspace_id").
		Set("publication_id = EXCLUDED.publication_id").
		Set("social_account_id = EXCLUDED.social_account_id").
		Set("provider = EXCLUDED.provider").
		Set("state = EXCLUDED.state").
		Set("terminal_reason = EXCLUDED.terminal_reason").
		Set("current_attempt_id = EXCLUDED.current_attempt_id").
		Set("current_attempt_number = EXCLUDED.current_attempt_number").
		Set("current_attempt_created_at = EXCLUDED.current_attempt_created_at").
		Set("external_id = EXCLUDED.external_id").
		Set("external_url = EXCLUDED.external_url").
		Set("retry_safety = EXCLUDED.retry_safety").
		Set("safe_error_class = EXCLUDED.safe_error_class").
		Set("safe_error_code = EXCLUDED.safe_error_code").
		Set("media_failure = EXCLUDED.media_failure").
		Set("error_http_status = EXCLUDED.error_http_status").
		Set("next_reconciliation_at = EXCLUDED.next_reconciliation_at").
		Set("updated_at = EXCLUDED.updated_at").
		Where(
			"? < EXCLUDED.current_attempt_created_at OR (? = EXCLUDED.current_attempt_created_at AND ? = EXCLUDED.current_attempt_id)",
			bun.Ident(targetAlias+".current_attempt_created_at"),
			bun.Ident(targetAlias+".current_attempt_created_at"),
			bun.Ident(targetAlias+".current_attempt_id"),
		)
	if reconciled {
		query = query.Set("last_reconciled_at = EXCLUDED.last_reconciled_at")
	}
	_, err := query.Exec(ctx)
	return err
}

func deliveryState(attempt models.ProviderWriteAttempt) string {
	providerState := strings.ToLower(strings.TrimSpace(attempt.ProviderState))
	providerScheduled := providerState == "scheduled" || providerState == DeliveryProviderScheduled
	switch attempt.Status {
	case StatusPrepared:
		return DeliveryQueued
	case StatusAccepted:
		if providerScheduled {
			return DeliveryProviderScheduled
		}
		return DeliveryLive
	case StatusDefiniteFailure:
		return DeliveryRejected
	case StatusAmbiguous:
		if attempt.RetrySafety == string(platform.PublishRetryNever) && (attempt.ProviderReference == "" || attempt.SafeErrorCode == reconciliationExpiredCode) {
			return DeliveryManualResolution
		}
		return DeliveryAmbiguous
	case StatusSending:
		if attempt.SubmissionState == string(platform.PublishSubmissionPending) {
			if providerScheduled {
				return DeliveryProviderScheduled
			}
			if providerState == "inbox_delivered" {
				return DeliveryAwaitingUser
			}
			return DeliveryProcessing
		}
		return DeliverySubmitted
	default:
		return DeliveryAmbiguous
	}
}

func deliveryTerminalReason(attempt models.ProviderWriteAttempt) string {
	if attempt.Status != StatusDefiniteFailure && attempt.Status != StatusAmbiguous {
		return ""
	}
	if attempt.SafeErrorClass == "" {
		return attempt.SafeErrorCode
	}
	if attempt.SafeErrorCode == "" {
		return attempt.SafeErrorClass
	}
	return attempt.SafeErrorClass + ":" + attempt.SafeErrorCode
}

// MarkStaleJobAttempts converts every sending attempt owned by a stale worker
// lease into an explicit ambiguous outcome before the jobs are requeued.
func (s *Service) MarkStaleJobAttempts(ctx context.Context, cutoff time.Time) (int64, error) {
	var affected int64
	err := s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		var attemptIDs []string
		now := s.now()
		if err := tx.NewUpdate().Model((*models.ProviderWriteAttempt)(nil)).
			Set("status = ?", StatusAmbiguous).
			Set("submission_state = CASE WHEN submission_state = ? THEN submission_state ELSE ? END", platform.PublishSubmissionPending, platform.PublishSubmissionUnknown).
			Set("retry_safety = CASE WHEN submission_state = ? THEN ? ELSE retry_safety END", platform.PublishSubmissionPending, platform.PublishRetryReconcileOnly).
			Set("safe_error_class = ?", "worker_interrupted").
			Set("completed_at = ?", now).
			Set("updated_at = ?", now).
			Where("status = ?", StatusSending).
			Where("job_id IN (SELECT id FROM jobs WHERE status = ? AND locked_at IS NOT NULL AND locked_at <= ?)", "processing", cutoff.UTC()).
			Returning("id").
			Scan(txCtx, &attemptIDs); err != nil {
			return err
		}
		affected = int64(len(attemptIDs))
		for _, attemptID := range attemptIDs {
			if err := s.syncDeliveryTx(txCtx, tx, attemptID, false); err != nil {
				return err
			}
		}
		return nil
	})
	return affected, err
}

func normalizeInput(input Input) Input {
	input.OperationID = strings.TrimSpace(input.OperationID)
	input.JobID = strings.TrimSpace(input.JobID)
	input.AuthorizationID = strings.TrimSpace(input.AuthorizationID)
	input.WorkspaceID = strings.TrimSpace(input.WorkspaceID)
	input.PublicationID = strings.TrimSpace(input.PublicationID)
	input.RenditionID = strings.TrimSpace(input.RenditionID)
	input.SocialAccountID = strings.TrimSpace(input.SocialAccountID)
	input.TargetKey = strings.TrimSpace(input.TargetKey)
	input.Provider = strings.ToLower(strings.TrimSpace(input.Provider))
	input.Operation = strings.ToLower(strings.TrimSpace(input.Operation))
	input.PayloadFingerprint = strings.TrimSpace(input.PayloadFingerprint)
	return input
}

func validateInput(input Input) error {
	if input.OperationID == "" || input.WorkspaceID == "" || input.SocialAccountID == "" ||
		input.TargetKey == "" || input.Provider == "" || input.Operation == "" {
		return errors.New("provider write identity and ownership are required")
	}
	if !strings.HasPrefix(input.PayloadFingerprint, "sha256:") {
		return errors.New("provider write payload fingerprint is required")
	}
	return nil
}

func validateAttempt(input Input, attempt *models.ProviderWriteAttempt) error {
	if attempt == nil || attempt.OperationID != input.OperationID ||
		attempt.WorkspaceID != input.WorkspaceID || attempt.PublicationID != input.PublicationID ||
		attempt.RenditionID != input.RenditionID || attempt.SocialAccountID != input.SocialAccountID ||
		attempt.TargetKey != input.TargetKey || attempt.Provider != input.Provider ||
		attempt.Operation != input.Operation || attempt.PayloadFingerprint != input.PayloadFingerprint ||
		attempt.AuthorizationID != input.AuthorizationID {
		return ErrOperationChanged
	}
	return nil
}

func normalizeResult(result platform.PublishResult) platform.PublishResult {
	result.ProviderState = safeShortValue(result.ProviderState, 128)
	if !validProviderState(result.ProviderState) {
		result.ProviderState = ""
	}
	result.ProviderReference = safeProviderReference(result.ProviderReference)
	result.ExternalID = safeShortValue(result.ExternalID, 4096)
	result.ExternalURL = weblink.Clean(safeExternalURL(string(result.ExternalURL)))
	if !validSubmissionState(result.SubmissionState) {
		result.SubmissionState = ""
	}
	if !validRetrySafety(result.RetrySafety) {
		result.RetrySafety = ""
	}
	if result.SubmissionState == platform.PublishSubmissionAccepted &&
		result.ExternalID == "" && result.ProviderReference == "" {
		// A provider acceptance without a native id or a reference to
		// reconcile with proves nothing. It must not become live: hold it
		// pending with reconcile-only safety so it reconciles instead of
		// retrying, and never reports published.
		result.SubmissionState = platform.PublishSubmissionPending
		result.RetrySafety = platform.PublishRetryReconcileOnly
	}
	return result
}

func mergeResult(stored, returned platform.PublishResult) platform.PublishResult {
	if returned.ExternalID == "" {
		returned.ExternalID = stored.ExternalID
	}
	if returned.ExternalURL == "" {
		returned.ExternalURL = stored.ExternalURL
	}
	if returned.SubmissionState == "" {
		returned.SubmissionState = stored.SubmissionState
	}
	if returned.ProviderState == "" {
		returned.ProviderState = stored.ProviderState
	}
	if returned.ProviderReference == "" {
		returned.ProviderReference = stored.ProviderReference
	}
	if returned.RetrySafety == "" {
		returned.RetrySafety = stored.RetrySafety
	}
	return normalizeResult(returned)
}

func resultFromAttempt(attempt *models.ProviderWriteAttempt) platform.PublishResult {
	if attempt == nil {
		return platform.PublishResult{}
	}
	result := platform.PublishResult{
		ExternalID: attempt.ExternalID, ExternalURL: attempt.ExternalURL,
		SubmissionState: platform.PublishSubmissionState(attempt.SubmissionState),
		ProviderState:   attempt.ProviderState, ProviderReference: attempt.ProviderReference,
		RetrySafety: platform.PublishRetrySafety(attempt.RetrySafety),
	}
	if !attempt.ReconcileAfter.IsZero() {
		result.ReconcileAfter = max(0, time.Until(attempt.ReconcileAfter))
	}
	return result
}

const (
	reconcileRateLimitMinDelay    = 15 * time.Minute
	reconcileRateLimitRepeatDelay = 30 * time.Minute
	reconcileRateLimitMaxDelay    = 60 * time.Minute
	reconcileSlowThreshold        = 5 * time.Minute
	reconcileSlowInterval         = 5 * time.Minute
	reconcileLongThreshold        = 30 * time.Minute
	reconcileLongInterval         = 15 * time.Minute
)

// applyPendingReconcileBackoff prevents tight reconciliation loops from
// exhausting provider rate limits: 429/Retry-After responses wait out the
// cooldown (escalating on repeated rate limits), and long-running pending
// writes taper their polling interval after the first five minutes.
func applyPendingReconcileBackoff(
	attempt *models.ProviderWriteAttempt,
	previousHTTPStatus int,
	result platform.PublishResult,
	err error,
	now time.Time,
) platform.PublishResult {
	delay := max(result.ReconcileAfter, reconcileAgeFloor(attempt, result.ProviderState, now))
	delay = max(delay, reconcileErrorCooldown(previousHTTPStatus, err))
	result.ReconcileAfter = delay
	return result
}

func reconcileAgeFloor(attempt *models.ProviderWriteAttempt, providerState string, now time.Time) time.Duration {
	if attempt == nil || providerState == "scheduled" || providerState == DeliveryProviderScheduled {
		return 0
	}
	started := attempt.SendingStartedAt
	if started.IsZero() {
		started = attempt.CreatedAt
	}
	if started.IsZero() {
		return 0
	}
	elapsed := now.Sub(started)
	switch {
	case elapsed >= reconcileLongThreshold:
		return reconcileLongInterval
	case elapsed >= reconcileSlowThreshold:
		return reconcileSlowInterval
	default:
		return 0
	}
}

func reconcileErrorCooldown(previousHTTPStatus int, err error) time.Duration {
	var providerErr *platform.HTTPError
	if !errors.As(err, &providerErr) {
		return 0
	}
	var delay time.Duration
	if providerErr.RetryAfter > 0 {
		delay = min(providerErr.RetryAfter, reconcileRateLimitMaxDelay)
	}
	if providerErr.StatusCode == http.StatusTooManyRequests {
		minDelay := reconcileRateLimitMinDelay
		if previousHTTPStatus == http.StatusTooManyRequests {
			minDelay = reconcileRateLimitRepeatDelay
		}
		delay = max(delay, minDelay)
	}
	return delay
}

func pendingError(result platform.PublishResult) error {
	delay := result.ReconcileAfter
	if delay <= 0 {
		delay = time.Minute
	}
	return &OutcomeError{Kind: string(platform.PublishSubmissionPending), ProviderState: result.ProviderState, RetryAfter: delay, Err: ErrOutcomePending}
}

func withProviderError(err error) func(*bun.UpdateQuery) *bun.UpdateQuery {
	return func(q *bun.UpdateQuery) *bun.UpdateQuery {
		class, code, status := safeError(err)
		return q.Set("safe_error_class = ?", class).
			Set("safe_error_code = ?", code).
			Set("error_http_status = ?", status).
			Set("media_failure = ?", MediaFailure(err))
	}
}

// MediaFailure extracts only the media diagnostics safe to retain in delivery and publication history.
func MediaFailure(err error) *models.ProviderMediaFailure {
	var item *platform.MediaItemError
	if !errors.As(err, &item) {
		return nil
	}
	switch item.Operation {
	case platform.MediaItemCreateContainer, platform.MediaItemContainerStatus, platform.MediaItemPublishContainer:
	default:
		return nil
	}
	detail := &models.ProviderMediaFailure{Operation: item.Operation, Item: max(0, item.Index)}
	var provider *platform.HTTPError
	if errors.As(item.Err, &provider) && safeStateValue.MatchString(provider.TraceID) {
		detail.TraceID = safeShortValue(provider.TraceID, 96)
	}
	return detail
}

func safeError(err error) (string, string, int) {
	if err == nil {
		return "", "", 0
	}
	if errors.Is(err, ErrReconciliationExpired) {
		return "reconciliation_expired", reconciliationExpiredCode, 0
	}
	if errors.Is(err, platform.ErrUnreadableCheckpoint) {
		return "checkpoint_unreadable", "provider_checkpoint_unreadable", 0
	}
	var limit platform.TikTokPublishError
	if errors.As(err, &limit) && limit.Valid() {
		return "validation", string(limit), 0
	}
	var providerErr *platform.HTTPError
	if errors.As(err, &providerErr) {
		class := "provider_unknown"
		if platform.ErrorProvesRefusal(err) {
			class = "provider_rejected"
		}
		code := providerErr.Code
		if providerErr.Subcode != "" {
			code += ":subcode:" + providerErr.Subcode
		}
		return class, safeShortValue(code, 96), providerErr.StatusCode
	}
	var outcome *OutcomeError
	if errors.As(err, &outcome) {
		return safeShortValue(outcome.Kind, 96), "", 0
	}
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return "transport_interrupted", "", 0
	}
	return "provider_unknown", "", 0
}

func storedAttemptError(attempt *models.ProviderWriteAttempt) error {
	var err error
	switch {
	case attempt.ErrorHTTPStatus > 0:
		code, subcode := splitStoredProviderErrorCode(attempt.SafeErrorCode)
		err = &platform.HTTPError{StatusCode: attempt.ErrorHTTPStatus, Code: code, Subcode: subcode}
	case attempt.Status == StatusAmbiguous:
		err = ErrOutcomeAmbiguous
	case attempt.SafeErrorClass == "validation" && platform.TikTokPublishError(attempt.SafeErrorCode).Valid():
		err = platform.TikTokPublishError(attempt.SafeErrorCode)
	default:
		err = errors.New("provider write definitely failed")
	}
	if detail := attempt.MediaFailure; detail != nil {
		if provider, ok := err.(*platform.HTTPError); ok {
			provider.TraceID = detail.TraceID
		}
		err = &platform.MediaItemError{Index: detail.Item, Operation: detail.Operation, Err: err}
	}
	if attempt.Status == StatusAmbiguous && attempt.ErrorHTTPStatus > 0 {
		err = errors.Join(ErrOutcomeAmbiguous, err)
	}
	return &OutcomeError{Kind: attempt.Status, Err: err}
}

// safeError stores a provider subcode in the existing code column using this
// delimiter. Restore it for replayed errors so downstream classifiers see the
// same bounded HTTPError fields they saw before persistence. Ambiguous or
// malformed legacy values remain an opaque Code.
func splitStoredProviderErrorCode(value string) (string, string) {
	const delimiter = ":subcode:"
	if len(value) > 96 || strings.Count(value, delimiter) != 1 {
		return value, ""
	}
	index := strings.LastIndex(value, delimiter)
	code, subcode := value[:index], value[index+len(delimiter):]
	if !safeStateValue.MatchString(code) || code == "" || !safeStateValue.MatchString(subcode) || subcode == "" {
		return value, ""
	}
	return code, subcode
}

func idempotentRetryAvailable(attempt *models.ProviderWriteAttempt, now time.Time) bool {
	return attempt.RetrySafety == string(platform.PublishRetryIdempotent) &&
		!attempt.IdempotencyExpiresAt.IsZero() && now.Before(attempt.IdempotencyExpiresAt)
}

func firstRetrySafety(value, fallback platform.PublishRetrySafety) platform.PublishRetrySafety {
	if value != "" {
		return value
	}
	return fallback
}

func safeShortValue(value string, maximum int) string {
	value = strings.TrimSpace(value)
	if len(value) > maximum {
		return ""
	}
	return value
}

func safeProviderReference(value string) string {
	value = safeShortValue(value, 512)
	if value == "" || strings.Contains(value, "://") || strings.ContainsAny(value, "?#\r\n\t") {
		return ""
	}
	return value
}

func safeExternalURL(value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return ""
	}
	parsed, err := url.Parse(value)
	if err != nil || !platform.IsSafeContentURL(value) {
		return ""
	}
	for key := range parsed.Query() {
		normalized := strings.ToLower(strings.ReplaceAll(key, "-", "_"))
		switch normalized {
		case "access_token", "token", "auth", "authorization", "signature", "sig", "key", "code":
			return ""
		}
	}
	return value
}

func validSubmissionState(value platform.PublishSubmissionState) bool {
	switch value {
	case "", platform.PublishSubmissionNotSent, platform.PublishSubmissionAccepted,
		platform.PublishSubmissionPending, platform.PublishSubmissionRejected,
		platform.PublishSubmissionUnknown:
		return true
	default:
		return false
	}
}

func validRetrySafety(value platform.PublishRetrySafety) bool {
	switch value {
	case "", platform.PublishRetrySafe, platform.PublishRetryIdempotent,
		platform.PublishRetryReconcileOnly, platform.PublishRetryNever:
		return true
	default:
		return false
	}
}

// DurableContext keeps a write that records what already happened alive after
// the job that did it was cancelled.
func DurableContext(ctx context.Context) (context.Context, context.CancelFunc) {
	if ctx == nil {
		ctx = context.Background()
	}
	return context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
}

func validProviderState(value string) bool {
	return safeStateValue.MatchString(value)
}
