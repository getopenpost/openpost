package queue

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/deliveryfailure"
	"github.com/openpost/backend/internal/diagnostics"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/pgnotify"
	"github.com/openpost/backend/internal/platform"
	accountpreflightservice "github.com/openpost/backend/internal/services/accountpreflight"
	"github.com/openpost/backend/internal/services/aiusage"
	analyticsservice "github.com/openpost/backend/internal/services/analytics"
	billingservice "github.com/openpost/backend/internal/services/billing"
	botingressservice "github.com/openpost/backend/internal/services/botingress"
	"github.com/openpost/backend/internal/services/crossposts"
	"github.com/openpost/backend/internal/services/dataretention"
	engagementservice "github.com/openpost/backend/internal/services/engagement"
	"github.com/openpost/backend/internal/services/externalwebhooks"
	"github.com/openpost/backend/internal/services/feedback"
	growthservice "github.com/openpost/backend/internal/services/growth"
	"github.com/openpost/backend/internal/services/imagegeneration"
	"github.com/openpost/backend/internal/services/medialifecycle"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/services/mediauploadverify"
	messagingservice "github.com/openpost/backend/internal/services/messaging"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/organizationownership"
	"github.com/openpost/backend/internal/services/ownerissues"
	"github.com/openpost/backend/internal/services/ownermail"
	"github.com/openpost/backend/internal/services/planningruns"
	postimportservice "github.com/openpost/backend/internal/services/postimport"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/services/publicationbuilder"
	"github.com/openpost/backend/internal/services/publisher"
	"github.com/openpost/backend/internal/services/publishrecheck"
	"github.com/openpost/backend/internal/services/publishrecovery"
	repostservice "github.com/openpost/backend/internal/services/reposts"
	"github.com/openpost/backend/internal/services/repurpose"
	"github.com/openpost/backend/internal/services/secretlifecycle"
	"github.com/openpost/backend/internal/services/tokenmanager"
	"github.com/openpost/backend/internal/services/trackedlinks"
	"github.com/openpost/backend/internal/services/videoprocessing"
	"github.com/openpost/backend/internal/services/waitlist"
	"github.com/openpost/backend/internal/services/workflows"
	"github.com/openpost/backend/internal/services/youtubeprofile"
	"github.com/openpost/backend/internal/telemetry"
	"github.com/uptrace/bun"
)

const (
	// StorageDeleteMaxKeys is the largest storage deletion payload the worker accepts.
	StorageDeleteMaxKeys      = jobregistry.StorageDeleteMaxKeys
	jobTypePublishPublication = jobregistry.TypePublishPublication
	jobTypeMediaCleanup       = jobregistry.TypeMediaCleanup
	jobTypeStorageDelete      = jobregistry.TypeStorageDelete
	jobTypeRefreshToken       = jobregistry.TypeRefreshToken
	jobStatusPending          = jobregistry.StatusPending
	jobStatusProcessing       = jobregistry.StatusProcessing
	jobStatusFailed           = jobregistry.StatusFailed
	jobStatusCompleted        = jobregistry.StatusCompleted

	processingHeartbeat   = jobregistry.StaleProcessingAge / 3
	staleRecoveryInterval = 30 * time.Second
	// IdleSafetyPoll is the longest an idle lane sleeps without a jobs
	// notification. Notifications wake lanes at once; this covers a process
	// without a listener and anything a reconnect could miss.
	IdleSafetyPoll                     = 30 * time.Second
	jobRetentionInterval               = time.Hour
	publicationBuilderUnavailableRetry = time.Minute
	// jobFinalizationTimeout lets a finished job be recorded after its run
	// context ends, so a brief database stall cannot strand it in processing.
	jobFinalizationTimeout = 15 * time.Second
	jobAbandonGrace        = time.Minute
	schedulingInterval     = 15 * time.Minute
	// heartbeatFailureBudget is how long a worker keeps running without a
	// confirmed heartbeat. Past it, recovery may already treat the lease as
	// stale, so the worker stops rather than run beside a new owner.
	heartbeatFailureBudget = jobregistry.StaleProcessingAge - processingHeartbeat
)

// publishJobSettler stores what the end of a publish job means for its post, in
// the transaction that fences the job's terminal failure. The post is locked
// before the job, the order every other writer uses.
type publishJobSettler interface {
	LockEndedJob(ctx context.Context, db bun.IDB, jobType, jobPayload string) error
	SettleEndedJob(ctx context.Context, db bun.IDB, jobID, jobType, jobPayload string, cause error) error
}

// BackgroundWorker claims pending jobs of its lane. It wakes on the jobs
// notification, at its earliest scheduled job, and at least every interval.
type BackgroundWorker struct {
	jobTypes         []string
	excludedJobTypes []string
	db               *bun.DB
	workerID         string
	interval         time.Duration
	services         Services
	publishJobs      publishJobSettler
	onIdle           func()
	executors        map[jobregistry.ExecutionKind]jobExecutor
	// jobTimeout returns the execution deadline of a job kind.
	jobTimeout func(string) time.Duration
	// abandonGrace is how long a job past its deadline or lease may take to
	// return before the lane stops waiting for it.
	abandonGrace time.Duration
	// heartbeatTick replaces the heartbeat ticker when set.
	heartbeatTick <-chan time.Time
	// heartbeatInterval replaces processingHeartbeat when positive.
	heartbeatInterval time.Duration
	done              chan struct{}
	quiesce           chan struct{}
	quiesceOnce       sync.Once
}

type jobExecutor func(context.Context, *models.Job) error

// Services supplies the same executors to every lane. The registry restricts
// which kinds each lane can claim. Telemetry and Diagnostics are optional.
type Services struct {
	TrackedLinks          trackedlinks.Config
	Publisher             *publisher.Service
	Tokens                *tokenmanager.TokenManager
	Storage               mediastore.BlobStorage
	Workflows             *workflows.Service
	Crossposts            *crossposts.Service
	Feedback              *feedback.Service
	OwnerIssues           *ownerissues.Automation
	OwnerMail             *ownermail.Service
	Analytics             *analyticsservice.Service
	YouTubeProfile        *youtubeprofile.Service
	Billing               *billingservice.Service
	Waitlist              *waitlist.Service
	BotIngress            *botingressservice.Service
	Engagement            *engagementservice.Service
	Messaging             *messagingservice.Service
	Notifications         *notifications.Service
	OrganizationOwnership *organizationownership.Service
	Reposts               *repostservice.Service
	Video                 *videoprocessing.Service
	Growth                *growthservice.Service
	PublicationBuilder    *publicationbuilder.Application
	RepurposeSuggestions  *repurpose.Service
	PlanningRuns          *planningruns.Service
	ImageGeneration       *imagegeneration.Service
	PostImports           *postimportservice.Service
	AccountPreflight      *accountpreflightservice.Service
	ExternalWebhooks      *externalwebhooks.Service
	PublishRecheck        *publishrecheck.Service
	Telemetry             telemetry.Recorder
	Diagnostics           *diagnostics.Reporter
}

type jobTypeHandler interface {
	HandleJob(ctx context.Context, jobType, payload string) error
}

type payloadHandler interface {
	HandleJob(ctx context.Context, payload string) error
}

func byType(handler jobTypeHandler) jobExecutor {
	return func(ctx context.Context, job *models.Job) error { return handler.HandleJob(ctx, job.Type, job.Payload) }
}

func byPayload(handler payloadHandler) jobExecutor {
	return func(ctx context.Context, job *models.Job) error { return handler.HandleJob(ctx, job.Payload) }
}

// Check concrete pointers before converting them to handler interfaces:
// an interface holding a typed nil would pass a nil check.
func (w *BackgroundWorker) registerExecutors() {
	s := w.services
	add := func(kind jobregistry.ExecutionKind, configured bool, executor jobExecutor) {
		if configured {
			w.executors[kind] = executor
		}
	}
	add(jobregistry.ExecutePublishPublication, s.Publisher != nil, func(ctx context.Context, job *models.Job) error {
		return s.Publisher.HandlePublishPublicationJob(ctx, job.Payload)
	})
	add(jobregistry.ExecuteFacebookThumbnail, s.Publisher != nil, func(ctx context.Context, job *models.Job) error {
		return s.Publisher.HandleFacebookThumbnailJob(ctx, job.Payload)
	})
	add(jobregistry.ExecuteRefreshToken, s.Tokens != nil, func(ctx context.Context, job *models.Job) error {
		return w.handleRefreshTokenJob(ctx, job.Payload)
	})
	add(jobregistry.ExecuteMediaCleanup, s.Storage != nil, func(ctx context.Context, job *models.Job) error {
		return w.handleMediaCleanup(ctx, job.Payload)
	})
	add(jobregistry.ExecuteMediaUploadVerify, s.Storage != nil, func(ctx context.Context, job *models.Job) error {
		return mediauploadverify.HandleJob(ctx, w.db, s.Storage, job)
	})
	add(jobregistry.ExecuteStorageDelete, s.Storage != nil, func(ctx context.Context, job *models.Job) error {
		return w.handleStorageDelete(ctx, job.Payload)
	})
	add(jobregistry.ExecuteTrackedLinkSweep, true, func(ctx context.Context, _ *models.Job) error {
		return trackedlinks.NewService(w.db, s.TrackedLinks).Sweep(ctx)
	})
	add(jobregistry.ExecuteWorkflow, s.Workflows != nil, byType(s.Workflows))
	add(jobregistry.ExecuteCrosspost, s.Crossposts != nil, byType(s.Crossposts))
	add(jobregistry.ExecuteFeedback, s.Feedback != nil, func(ctx context.Context, job *models.Job) error {
		return s.Feedback.HandleDeliveryJob(ctx, job.Payload)
	})
	// Even when Hosted is disabled, drain any outstanding poll once.
	add(jobregistry.ExecuteOwnerIssues, true, func(ctx context.Context, job *models.Job) error {
		return s.OwnerIssues.Run(ctx, job.Type)
	})
	add(jobregistry.ExecuteOwnerEmail, s.OwnerMail != nil, func(ctx context.Context, job *models.Job) error {
		return s.OwnerMail.Deliver(ctx, job.Payload, job.Attempts+1 >= job.MaxAttempts)
	})
	add(jobregistry.ExecuteFounderMessage, s.Feedback != nil, func(ctx context.Context, job *models.Job) error {
		return s.Feedback.DeliverChat(ctx, job.Payload)
	})
	add(jobregistry.ExecuteFeedbackChatSync, s.Feedback != nil, func(ctx context.Context, _ *models.Job) error {
		return s.Feedback.SyncChat(ctx)
	})
	add(jobregistry.ExecuteAnalytics, s.Analytics != nil, byType(s.Analytics))
	add(jobregistry.ExecuteYouTubeProfile, s.YouTubeProfile != nil, byType(s.YouTubeProfile))
	add(jobregistry.ExecuteBilling, s.Billing != nil, byType(s.Billing))
	add(jobregistry.ExecuteWaitlist, s.Waitlist != nil, func(ctx context.Context, job *models.Job) error {
		return s.Waitlist.HandleNotification(ctx, job.Payload)
	})
	add(jobregistry.ExecuteBotIngress, s.BotIngress != nil, byType(s.BotIngress))
	add(jobregistry.ExecuteEngagement, s.Engagement != nil, byType(s.Engagement))
	add(jobregistry.ExecuteMessaging, s.Messaging != nil, byType(s.Messaging))
	add(jobregistry.ExecuteNotification, s.Notifications != nil, byType(s.Notifications))
	add(jobregistry.ExecuteOrganizationOwnership, s.OrganizationOwnership != nil, byType(s.OrganizationOwnership))
	add(jobregistry.ExecuteRepost, s.Reposts != nil, byType(s.Reposts))
	add(jobregistry.ExecuteVideo, s.Video != nil, byType(s.Video))
	add(jobregistry.ExecuteGrowth, s.Growth != nil, byType(s.Growth))
	add(jobregistry.ExecuteImageGeneration, s.ImageGeneration != nil, byPayload(s.ImageGeneration))
	add(jobregistry.ExecutePlanningRun, s.PlanningRuns != nil, byPayload(s.PlanningRuns))
	add(jobregistry.ExecutePostImport, s.PostImports != nil, byType(s.PostImports))
	add(jobregistry.ExecuteScheduledAccountCheck, s.AccountPreflight != nil, func(ctx context.Context, job *models.Job) error {
		return s.AccountPreflight.HandleJob(ctx, job.Type)
	})
	add(jobregistry.ExecuteExternalWebhook, s.ExternalWebhooks != nil, byPayload(s.ExternalWebhooks))
	add(jobregistry.ExecuteInstagramRecheck, s.PublishRecheck != nil, byPayload(s.PublishRecheck))
	// Builds and suggestions always have an executor: without their runtime
	// they fail with a retryable unavailable error instead of stalling the lane.
	add(jobregistry.ExecutePublicationBuild, true, func(ctx context.Context, job *models.Job) error {
		if s.PublicationBuilder == nil {
			return publicationbuilder.ErrRuntimeUnavailable
		}
		return s.PublicationBuilder.HandleJob(ctx, job.Type, job.Payload)
	})
	add(jobregistry.ExecuteRepurposeSuggestions, true, func(ctx context.Context, job *models.Job) error {
		if s.RepurposeSuggestions == nil {
			return repurpose.ErrUnavailable
		}
		return s.RepurposeSuggestions.HandleJob(ctx, job.Payload)
	})
}

// executeJobGuarded runs one job, converting panics into durable failures.
// Without this boundary a panicking job would take down the worker before
// any failure — or diagnostic — could be recorded.
func (w *BackgroundWorker) executeJobGuarded(ctx context.Context, job *models.Job) (err error) {
	defer func() {
		if recovered := recover(); recovered != nil {
			err = &diagnostics.PanicError{Recovered: recovered, Frames: diagnostics.CaptureFrames(2)}
		}
	}()
	return w.executeJob(ctx, job)
}

// reportWorkerDiagnostic reports an unexpected worker failure independently
// of whether the job's final state persisted. Temporary outages and rate
// limits aggregate as counts. Expected user outcomes stay in the app.
func (w *BackgroundWorker) reportWorkerDiagnostic(job *models.Job, processErr error) {
	if w.services.Diagnostics == nil || processErr == nil {
		return
	}
	if database.IsUnavailable(processErr) {
		w.services.Diagnostics.Report(diagnostics.DatabaseReport())
		return
	}
	code, expected := classifyWorkerDiagnostic(processErr, job.Type)
	if code == "" {
		return
	}
	operation := normalizeWorkerOperation(job.Type)
	attempts := job.Attempts + 1
	if errors.Is(processErr, errWorkerStopped) {
		code = diagnostics.CodeWorkerFailed
		operation += ".worker_stopped"
		attempts = job.Attempts
	}
	provider := ""
	if directed := (*publisher.RetryableError)(nil); errors.As(processErr, &directed) {
		provider = directed.Provider
	}
	report := diagnostics.Report{
		Surface:      diagnostics.SurfaceWorker,
		Operation:    operation,
		ErrorCode:    code,
		ErrorKind:    diagnostics.ErrorKind(processErr),
		Provider:     provider,
		AttemptCount: attempts,
		RetryCount:   attempts - 1,
		FirstSeen:    time.Now().UTC(),
		LastSeen:     time.Now().UTC(),
	}
	if panicErr := (*diagnostics.PanicError)(nil); errors.As(processErr, &panicErr) {
		report.Frames = panicErr.Frames
	} else if !expected {
		report.Frames = diagnostics.CaptureFrames(2)
	}
	w.services.Diagnostics.Report(report)
}

// classifyWorkerDiagnostic maps a job failure to a normalized diagnostics
// code. The second return reports whether the failure is an expected
// condition (counted, not alerted). Empty code means "do not report".
func classifyWorkerDiagnostic(processErr error, jobType string) (string, bool) {
	if panicErr := (*diagnostics.PanicError)(nil); errors.As(processErr, &panicErr) {
		return diagnostics.CodeWorkerPanic, false
	}
	// A sweep can join an expired credential with a persistence failure.
	// Keep the unexpected failure, even if the provider answered first.
	if batch, ok := processErr.(interface{ Unwrap() []error }); ok {
		return classifyBatchDiagnostic(batch.Unwrap(), jobType)
	}
	if expectedJobOutcome(processErr, jobType) {
		return "", true
	}
	if directed := (*publisher.RetryableError)(nil); errors.As(processErr, &directed) {
		if code, expected, handled := diagnosticForFailure(directed.Failure); handled {
			return code, expected
		}
	}
	if hasDeliveryCause(processErr) {
		if code, expected, handled := diagnosticForFailure(deliveryfailure.Classify(processErr)); handled {
			return code, expected
		}
	}
	if jobType == jobregistry.TypePublishPost || jobType == jobregistry.TypePublishPublication {
		if !providerwrite.IsAmbiguous(processErr) && (platform.ErrorProvesRefusal(processErr) || legacyPublishOutcome(processErr)) {
			return "", true
		}
	}
	return workerCodeForJobType(jobType), false
}

func classifyBatchDiagnostic(batch []error, jobType string) (string, bool) {
	var count string
	for _, err := range batch {
		code, expected := classifyWorkerDiagnostic(err, jobType)
		if code == "" {
			continue
		}
		if !expected {
			return code, false
		}
		count = code
	}
	return count, true
}

func legacyPublishOutcome(err error) bool {
	lower := strings.ToLower(err.Error())
	return strings.Contains(lower, "not found") || strings.Contains(lower, "404") || strings.Contains(lower, "validation")
}

// Delivery guidance also recognizes words such as "refresh" and "token".
// Those words alone cannot distinguish a provider response from a broken job.
func hasDeliveryCause(err error) bool {
	var provider *platform.HTTPError
	var classified deliveryfailure.ClassifiedError
	var credential deliveryfailure.CredentialCauseError
	var network net.Error
	return errors.As(err, &provider) || errors.As(err, &classified) || errors.As(err, &credential) ||
		errors.As(err, &network) || errors.Is(err, context.Canceled) || errors.Is(err, providerwrite.ErrReconciliationExpired)
}

// Only failures the owning service has already explained to a person belong
// here. Database, persistence and unexpected execution errors still surface.
func expectedJobOutcome(err error, kind string) bool {
	switch kind {
	case jobregistry.TypeNotificationEmail:
		return errors.Is(err, notifications.ErrEmailDelivery)
	case jobregistry.TypePublicationBuild:
		return publicationbuilder.IsBuildOutcome(err)
	case jobregistry.TypeBillingWebhook:
		return errors.Is(err, billingservice.ErrSubscriptionPending)
	case jobregistry.TypeEngagementAccountSync:
		return errors.Is(err, context.DeadlineExceeded)
	}
	return false
}

func diagnosticForFailure(failure deliveryfailure.Failure) (string, bool, bool) {
	switch failure.Kind {
	case deliveryfailure.KindAuthExpired, deliveryfailure.KindReconnectRequired:
		return "", true, true
	case deliveryfailure.KindRateLimited:
		return diagnostics.CodeProviderRateLimited, true, true
	case deliveryfailure.KindNetwork, deliveryfailure.KindProviderServer:
		return diagnostics.CodeProviderOutage, true, true
	case deliveryfailure.KindValidation, deliveryfailure.KindPermission,
		deliveryfailure.KindBillingRequired, deliveryfailure.KindDuplicateContent:
		return "", false, true
	case deliveryfailure.KindProviderProcessing:
		if failure.Code == "provider_reconciliation_expired" {
			return diagnostics.CodePublishFailed, false, true
		}
		return "", true, true
	default:
		return "", false, failure.Code == deliveryfailure.CodeInterrupted
	}
}

// workerCodeForJobType selects the unexpected-failure code by job family.
func workerCodeForJobType(jobType string) string {
	lower := strings.ToLower(jobType)
	switch {
	case strings.Contains(lower, "publish") || strings.Contains(lower, "deliver") ||
		strings.Contains(lower, "webhook") || strings.Contains(lower, "repost") ||
		strings.Contains(lower, "message"):
		return diagnostics.CodePublishFailed
	case strings.Contains(lower, "media") || strings.Contains(lower, "image") ||
		strings.Contains(lower, "video") || strings.Contains(lower, "transcri"):
		return diagnostics.CodeMediaFailed
	case strings.Contains(lower, "export"):
		return diagnostics.CodeExportFailed
	default:
		return diagnostics.CodeWorkerFailed
	}
}

// normalizeWorkerOperation keeps the job type as the operation when it is a
// known identifier, so report aggregation cannot be polluted by payloads.
func normalizeWorkerOperation(jobType string) string {
	jobType = strings.TrimSpace(jobType)
	if jobType == "" {
		return "worker_job"
	}
	if len(jobType) > 160 {
		jobType = jobType[:160]
	}
	return jobType
}

// NewWorker returns a worker that claims every job kind with the executors
// its services provide. SetLane narrows the claim scope.
func NewWorker(db *bun.DB, id string, interval time.Duration, services Services) *BackgroundWorker {
	w := &BackgroundWorker{
		db:           db,
		workerID:     id,
		interval:     interval,
		services:     services,
		executors:    map[jobregistry.ExecutionKind]jobExecutor{},
		jobTimeout:   jobregistry.Timeout,
		abandonGrace: jobAbandonGrace,
		done:         make(chan struct{}),
		quiesce:      make(chan struct{}),
	}
	if services.Publisher != nil {
		w.publishJobs = services.Publisher
	}
	w.registerExecutors()
	return w
}

// ValidateExecutors checks the claim scope before the worker touches the queue.
func (w *BackgroundWorker) ValidateExecutors() error {
	var missing []string
	for _, kind := range w.jobTypes {
		if _, ok := jobregistry.Lookup(kind); !ok {
			return fmt.Errorf("worker %s: unknown job type %q", w.workerID, kind)
		}
	}
	for _, definition := range jobregistry.Definitions() {
		if w.inLane(definition.Type) && w.executors[definition.Execution] == nil {
			missing = append(missing, definition.Type)
		}
	}
	if len(missing) > 0 {
		return fmt.Errorf("worker %s: missing executors for %s", w.workerID, strings.Join(missing, ", "))
	}
	return nil
}

func (w *BackgroundWorker) Start(ctx context.Context) {
	defer close(w.done)
	if err := w.ValidateExecutors(); err != nil {
		slog.Error("worker_start_failed", "worker", w.workerID, "error", err)
		return
	}
	scheduleTicker := time.NewTicker(schedulingInterval)
	defer scheduleTicker.Stop()
	// Subscribe before the first claim so a job committed in between wakes us.
	jobs := pgnotify.Of(w.db).Subscribe(pgnotify.ChannelJobs, w.inLane)
	defer jobs.Close()

	slog.Debug("worker_started", "worker", w.workerID, "safety_poll", w.interval)
	if w.isQuiescing() {
		return
	}
	maintenanceCtx, stopMaintenance := context.WithCancel(ctx)
	maintenanceDone := make(chan struct{})
	go func() {
		defer close(maintenanceDone)
		w.runMaintenance(maintenanceCtx)
	}()
	defer func() {
		stopMaintenance()
		<-maintenanceDone
	}()
	if len(w.jobTypes) == 0 {
		w.ensureMediaLifecycleJobs(ctx)
		w.ensureQueueReminderSweepJob(ctx)
	}
	w.scheduleDueJobs(ctx)
	w.processDueJobs(ctx)

	for {
		idle := time.NewTimer(w.idleWait(ctx))
		if w.onIdle != nil {
			w.onIdle()
		}
		select {
		case <-ctx.Done():
			idle.Stop()
			slog.Debug("worker_stopping", "worker", w.workerID)
			return
		case <-w.quiesce:
			idle.Stop()
			slog.Debug("worker_drained", "worker", w.workerID)
			return
		case <-jobs.C:
		case <-idle.C:
		case <-scheduleTicker.C:
			w.scheduleDueJobs(ctx)
		}
		idle.Stop()
		w.processDueJobs(ctx)
	}
}

// idleWait is how long an idle lane sleeps when no notification arrives: until
// its earliest scheduled job, capped by the safety poll that covers a missing
// listener. A due job this lane could not claim (row-locked elsewhere, or a
// database error) is retried after a second rather than in a tight loop.
func (w *BackgroundWorker) idleWait(ctx context.Context) time.Duration {
	var next sql.NullTime
	query := w.db.NewSelect().Model((*models.Job)(nil)).ColumnExpr("min(run_at)").Where("status = ?", jobStatusPending)
	if err := scopeToLane(w, query).Scan(ctx, &next); err != nil || !next.Valid {
		return w.interval
	}
	wait := time.Until(next.Time)
	if wait <= 0 {
		return min(time.Second, w.interval)
	}
	return min(wait, w.interval)
}

// Only the general lane schedules work. Recheck recurring polls in case
// the database was unavailable at startup.
func (w *BackgroundWorker) scheduleDueJobs(ctx context.Context) {
	if len(w.jobTypes) > 0 {
		return
	}
	if w.feedbackChatEnabled() {
		w.ensureFeedbackChatSync(ctx)
	}
	if err := w.services.OwnerIssues.Schedule(ctx); err != nil {
		slog.Warn("owner_issue_schedule_failed", "worker", w.workerID, "error", err)
	}
	if w.services.PostImports == nil {
		return
	}
	if _, err := w.services.PostImports.EnqueueDue(ctx); err != nil {
		slog.Warn("post_import_enqueue_failed", "worker", w.workerID, "error", err)
	}
}

// Quiesce stops the worker from claiming another job. A job already running is
// allowed to finish so its durable status can be committed safely.
func (w *BackgroundWorker) Quiesce() {
	w.quiesceOnce.Do(func() { close(w.quiesce) })
}

// Wait waits until the worker has drained or the caller's termination budget
// expires.
func (w *BackgroundWorker) Wait(ctx context.Context) error {
	select {
	case <-w.done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// Stop preserves the old blocking API for callers outside the process runner.
func (w *BackgroundWorker) Stop() {
	w.Quiesce()
	_ = w.Wait(context.Background())
}

func (w *BackgroundWorker) isQuiescing() bool {
	select {
	case <-w.quiesce:
		return true
	default:
		return false
	}
}

func (w *BackgroundWorker) processDueJobs(ctx context.Context) {
	if w.isQuiescing() {
		return
	}
	for {
		if w.isQuiescing() {
			return
		}
		if !w.processNextJobIfAvailable(ctx) {
			return
		}
	}
}

// inLane reports whether this worker claims jobs of the given type.
func (w *BackgroundWorker) inLane(jobType string) bool {
	for _, excluded := range w.excludedJobTypes {
		if excluded == jobType {
			return false
		}
	}
	if len(w.jobTypes) == 0 {
		return true
	}
	for _, included := range w.jobTypes {
		if included == jobType {
			return true
		}
	}
	return false
}

func (w *BackgroundWorker) laneTypes(jobTypes []string) []string {
	scoped := make([]string, 0, len(jobTypes))
	for _, jobType := range jobTypes {
		if w.inLane(jobType) {
			scoped = append(scoped, jobType)
		}
	}
	return scoped
}

type typeFilteredQuery[Q any] interface {
	Where(string, ...any) Q
}

// scopeToLane limits a jobs query to the types this worker claims, so a lane
// worker recovers its own stale leases and never another lane's.
func scopeToLane[Q typeFilteredQuery[Q]](w *BackgroundWorker, query Q) Q {
	if len(w.jobTypes) > 0 {
		query = query.Where("type IN (?)", bun.List(w.jobTypes))
	}
	if len(w.excludedJobTypes) > 0 {
		query = query.Where("type NOT IN (?)", bun.List(w.excludedJobTypes))
	}
	return query
}

// runMaintenance recovers this lane's stale leases beside the lane, so a long
// job cannot delay the recovery of a crashed one. The general lane also owns
// retention of finished jobs and of short-lived credentials.
func (w *BackgroundWorker) runMaintenance(ctx context.Context) {
	recovery := time.NewTicker(staleRecoveryInterval)
	defer recovery.Stop()
	ownsRetention := len(w.jobTypes) == 0
	var retentionTicks <-chan time.Time
	if ownsRetention {
		retention := time.NewTicker(jobRetentionInterval)
		defer retention.Stop()
		retentionTicks = retention.C
	}
	w.recoverStaleJobs(ctx)
	if ownsRetention {
		w.pruneFinishedJobs(ctx)
		w.purgeExpiredSecrets(ctx)
	}
	for {
		select {
		case <-ctx.Done():
			return
		case <-w.quiesce:
			return
		case <-recovery.C:
			w.recoverStaleJobs(ctx)
		case <-retentionTicks:
			w.pruneFinishedJobs(ctx)
			w.purgeExpiredSecrets(ctx)
		}
	}
}

func (w *BackgroundWorker) pruneFinishedJobs(ctx context.Context) {
	pruned, err := jobregistry.PruneFinishedJobs(ctx, w.db, time.Now().UTC())
	if err != nil && ctx.Err() == nil {
		slog.Warn("job_prune_failed", "worker", w.workerID, "error", err)
	}
	if pruned > 0 {
		slog.Debug("jobs_pruned", "worker", w.workerID, "count", pruned)
	}
	if err := aiusage.NewAllowance(w.db, w.services.Notifications).SettleForgotten(ctx); err != nil && ctx.Err() == nil {
		slog.Warn("ai_allowance_settle_failed", "worker", w.workerID, "error", err)
	}
	if err := aiusage.Prune(ctx, w.db, time.Now().UTC()); err != nil && ctx.Err() == nil {
		slog.Warn("ai_allowance_prune_failed", "worker", w.workerID, "error", err)
	}
	runs, err := planningruns.PruneFinished(ctx, w.db, time.Now().UTC())
	if err != nil && ctx.Err() == nil {
		slog.Warn("planning_prune_failed", "worker", w.workerID, "error", err)
	}
	if runs > 0 {
		slog.Debug("planning_runs_pruned", "worker", w.workerID, "count", runs)
	}
	if _, err := dataretention.PurgeCrosspostItems(ctx, w.db, time.Now().UTC()); err != nil && ctx.Err() == nil {
		slog.Warn("copied_post_prune_failed", "worker", w.workerID, "error", err)
	}
}

// purgeExpiredSecrets deletes sign-ins, codes and links that were used or
// abandoned, as the secret register describes.
func (w *BackgroundWorker) purgeExpiredSecrets(ctx context.Context) {
	purged, err := secretlifecycle.PurgeExpired(ctx, w.db, time.Now().UTC())
	if err != nil && ctx.Err() == nil {
		slog.Warn("credential_purge_failed", "worker", w.workerID, "error", err)
	}
	if purged > 0 {
		slog.Debug("credentials_purged", "worker", w.workerID, "count", purged)
	}
}

// recoverStaleJobs applies each job kind's recovery policy to this lane's jobs
// whose lease was last renewed more than jobregistry.StaleProcessingAge ago.
// Recovery isolates each publication job; one it could not recover stays
// processing for the next sweep without blocking unrelated work.
func (w *BackgroundWorker) recoverStaleJobs(ctx context.Context) {
	publicationJobIDs := w.requeueStaleProcessingJobs(ctx)
	if len(publicationJobIDs) == 0 {
		return
	}
	cutoff := time.Now().UTC().Add(-jobregistry.StaleProcessingAge)
	if err := publishrecovery.Recover(ctx, w.db, publicationJobIDs, cutoff); err != nil {
		slog.Error("publication_recovery_failed", "worker", w.workerID, "error", err)
	}
}

// requeueStaleProcessingJobs fences and requeues stale jobs and returns the
// stale publication jobs, which recover through their owner.
func (w *BackgroundWorker) requeueStaleProcessingJobs(ctx context.Context) []string {
	cutoff := time.Now().UTC().Add(-jobregistry.StaleProcessingAge)
	protected, err := providerwrite.New(w.db).MarkStaleJobAttempts(ctx, cutoff)
	if err != nil {
		slog.Error("stale_write_fence_failed", "worker", w.workerID, "error", err)
		return nil
	}
	if protected > 0 {
		slog.Warn("stale_writes_ambiguous", "worker", w.workerID, "count", protected)
	}
	if err := w.failAmbiguousStaleJobs(ctx, cutoff); err != nil {
		slog.Error("ambiguous_job_fence_failed", "worker", w.workerID, "error", err)
		return nil
	}
	for _, jobType := range w.laneTypes(jobregistry.TypesByRecovery(jobregistry.RecoverySupersedeSweep)) {
		definition, _ := jobregistry.Lookup(jobType)
		result, supersedeErr := w.db.NewUpdate().
			Model((*models.Job)(nil)).
			Set("status = ?", jobStatusCompleted).
			Set("last_error = ?", definition.RecoveryMessage).
			Set("locked_at = NULL").
			Set("locked_by = ''").
			Where("type = ? AND status = ?", jobType, jobStatusProcessing).
			Where("locked_at IS NOT NULL AND locked_at <= ?", cutoff).
			Where("EXISTS (SELECT 1 FROM jobs AS queued_sweep WHERE queued_sweep.type = ? AND queued_sweep.status = ?)", jobType, jobStatusPending).
			Exec(ctx)
		if supersedeErr != nil {
			slog.Warn("stale_job_supersede_failed", "worker", w.workerID, "job_type", jobType, "error", supersedeErr)
			return nil
		}
		if rows, rowsErr := result.RowsAffected(); rowsErr == nil && rows > 0 {
			slog.Debug("stale_jobs_superseded", "worker", w.workerID, "job_type", jobType, "count", rows)
		}
	}

	var requeuedPublicationJobIDs []string
	if len(w.laneTypes(jobregistry.TypesByRecovery(jobregistry.RecoveryReconcilePublication))) > 0 {
		requeuedPublicationJobIDs, err = publishrecovery.StaleJobIDs(ctx, w.db, cutoff)
		if err != nil {
			slog.Error("stale_publication_lookup_failed", "worker", w.workerID, "error", err)
			return nil
		}
	}

	result, err := scopeToLane(w, w.db.NewUpdate().
		Model((*models.Job)(nil))).
		Set("status = ?", jobStatusPending).
		Set("attempts = attempts + 1").
		Set("last_error = ?", publishrecovery.WorkerStoppedMessage).
		Set("locked_at = NULL").
		Set("locked_by = ''").
		Where("type NOT IN (?)", bun.List(append(
			jobregistry.TypesByRecovery(jobregistry.RecoveryReconcilePublication),
			jobregistry.TypesByRecovery(jobregistry.RecoveryFailAmbiguous)...,
		))).
		Where("status = ?", jobStatusProcessing).
		Where("locked_at IS NOT NULL").
		Where("locked_at <= ?", cutoff).
		Exec(ctx)
	if err != nil {
		slog.Error("stale_job_requeue_failed", "worker", w.workerID, "error", err)
		return nil
	}
	rows, err := result.RowsAffected()
	if err == nil && rows > 0 {
		slog.Warn("stale_jobs_requeued", "worker", w.workerID, "count", rows)
	}
	return requeuedPublicationJobIDs
}

func (w *BackgroundWorker) failAmbiguousStaleJobs(ctx context.Context, cutoff time.Time) error {
	for _, jobType := range w.laneTypes(jobregistry.TypesByRecovery(jobregistry.RecoveryFailAmbiguous)) {
		definition, _ := jobregistry.Lookup(jobType)
		var jobs []models.Job
		if err := w.db.NewSelect().Model(&jobs).
			Where("type = ? AND status = ? AND locked_at IS NOT NULL AND locked_at <= ?", jobType, jobStatusProcessing, cutoff).
			Scan(ctx); err != nil {
			return err
		}
		for _, job := range jobs {
			result, err := w.db.NewUpdate().Model((*models.Job)(nil)).
				Set("status = ?", jobStatusFailed).
				Set("last_error = ?", definition.RecoveryMessage).
				Set("locked_at = NULL").
				Set("locked_by = ''").
				Where("id = ? AND status = ? AND locked_by = ?", job.ID, jobStatusProcessing, job.LockedBy).
				Where("lease_generation=?", job.LeaseGeneration).
				Where("locked_at IS NOT NULL AND locked_at <= ?", cutoff).
				Exec(ctx)
			if err != nil {
				return err
			}
			affected, err := result.RowsAffected()
			if err != nil {
				return err
			}
			if affected > 0 && definition.Execution == jobregistry.ExecuteRepost && w.services.Reposts != nil {
				w.services.Reposts.MarkAmbiguousWrite(ctx, job.Payload)
			}
		}
	}
	return nil
}

func (w *BackgroundWorker) processNextJobIfAvailable(ctx context.Context) bool {
	job := new(models.Job)

	err := w.db.NewRaw(`
		WITH next_job AS (
			SELECT id
			FROM jobs
			WHERE status = ? AND run_at <= CURRENT_TIMESTAMP AND (? OR type IN (?)) AND (? OR type NOT IN (?))
			ORDER BY run_at ASC, id ASC
			FOR UPDATE SKIP LOCKED
			LIMIT 1
		)
		UPDATE jobs
		SET status = ?, locked_at = CURRENT_TIMESTAMP, locked_by = ?, lease_generation = lease_generation + 1
		FROM next_job
		WHERE jobs.id = next_job.id AND jobs.status = ?
		RETURNING jobs.id, jobs.type, jobs.scope_id, jobs.dedupe_key, jobs.payload, jobs.status, jobs.run_at,
			jobs.attempts, jobs.max_attempts, jobs.last_error, jobs.locked_at, jobs.locked_by, jobs.lease_generation, jobs.created_at
	`, jobStatusPending, len(w.jobTypes) == 0, bun.List(w.jobTypes), len(w.excludedJobTypes) == 0, bun.List(w.excludedJobTypes), jobStatusProcessing, w.workerID, jobStatusPending).Scan(ctx, job)

	if err != nil {
		if !errors.Is(err, sql.ErrNoRows) {
			slog.Warn("job_poll_failed", "worker", w.workerID, "error", err)
		}
		return false
	}

	w.handleLockedJob(ctx, job)
	return true
}

func (w *BackgroundWorker) handleLockedJob(ctx context.Context, job *models.Job) {
	slog.Debug("job_started", "worker", w.workerID, "job_type", job.Type, "job_id", job.ID, "attempt", job.Attempts+1)

	owned, processErr := w.runLeasedJob(ctx, job)
	if !owned {
		return
	}
	finalizeCtx, cancelFinalize := workerFinalizationContext(ctx)
	defer cancelFinalize()

	if processErr != nil {
		w.finishFailedJob(finalizeCtx, job, processErr)
		return
	}
	if definition, ok := jobregistry.Lookup(job.Type); ok && definition.Recurrence > 0 && w.pollEnabled(job.Type) {
		nextRun := time.Now().UTC().Add(definition.Recurrence)
		result, dbErr := w.db.NewUpdate().Model((*models.Job)(nil)).
			Set("status = ?", jobStatusPending).
			Set("attempts = 0").
			Set("last_error = ''").
			Set("run_at = ?", nextRun).
			Set("locked_at = NULL").
			Set("locked_by = ''").
			Where("id = ? AND status = ? AND locked_by = ?", job.ID, jobStatusProcessing, w.workerID).
			Where("lease_generation=?", job.LeaseGeneration).
			Exec(finalizeCtx)
		if dbErr != nil {
			slog.Error("job_reschedule_failed", "worker", w.workerID, "job_type", job.Type, "job_id", job.ID, "error", dbErr)
			return
		}
		if rows, rowsErr := result.RowsAffected(); rowsErr != nil {
			slog.Error("job_reschedule_inspection_failed", "worker", w.workerID, "job_type", job.Type, "job_id", job.ID, "error", rowsErr)
		} else if rows == 1 {
			slog.Debug("job_scheduled", "worker", w.workerID, "job_type", job.Type, "job_id", job.ID, "run_at", nextRun)
		}
		return
	}

	result, dbErr := w.db.NewUpdate().Model((*models.Job)(nil)).
		Set("status = ?", jobStatusCompleted).
		Set("locked_at = NULL").
		Set("locked_by = ''").
		Where("id = ? AND status = ? AND locked_by = ?", job.ID, jobStatusProcessing, w.workerID).
		Where("lease_generation=?", job.LeaseGeneration).
		Exec(finalizeCtx)
	if dbErr != nil {
		slog.Error("job_completion_failed", "worker", w.workerID, "job_type", job.Type, "job_id", job.ID, "error", dbErr)
		return
	}
	if rows, rowsErr := result.RowsAffected(); rowsErr != nil {
		slog.Error("job_completion_inspection_failed", "worker", w.workerID, "job_type", job.Type, "job_id", job.ID, "error", rowsErr)
	} else if rows == 1 {
		slog.Debug("job_completed", "worker", w.workerID, "job_type", job.Type, "job_id", job.ID)
	}
}

// runLeasedJob executes one claimed job under its registered deadline while a
// heartbeat renews its lease. The heartbeat stops at the deadline, so a job
// that outlives it lets its lease expire for recovery. owned is false when the
// attempt must not be finalized: its lease moved to another worker, or it
// ignored cancellation and the lane stopped waiting for it.
func (w *BackgroundWorker) runLeasedJob(ctx context.Context, job *models.Job) (owned bool, processErr error) {
	// Recovery counted the lost worker. Allow two restarts even for short
	// retry policies, then claim only to settle the job under a fresh lease.
	if job.Attempts >= max(job.MaxAttempts, 3) {
		return true, errWorkerStopped
	}
	timeout := w.jobTimeout(job.Type)
	deadlineCtx, cancelDeadline := context.WithTimeoutCause(ctx, timeout, errJobDeadline)
	defer cancelDeadline()
	jobCtx, cancelJob := context.WithCancelCause(deadlineCtx)
	defer cancelJob(nil)

	heartbeatCtx, stopHeartbeat := context.WithCancel(jobCtx)
	defer stopHeartbeat()
	heartbeatDone := make(chan struct{})
	go func() {
		defer close(heartbeatDone)
		w.heartbeatJobLock(heartbeatCtx, job, cancelJob)
	}()
	result := make(chan error, 1)
	go func() { result <- w.executeJobGuarded(jobCtx, job) }()

	select {
	case processErr = <-result:
	case <-jobCtx.Done():
		grace := time.NewTimer(w.abandonGrace)
		select {
		case processErr = <-result:
			grace.Stop()
		case <-grace.C:
			stopHeartbeat()
			<-heartbeatDone
			slog.Error("job_stop_timeout", "worker", w.workerID, "job_type", job.Type, "job_id", job.ID, "grace", w.abandonGrace, "error", context.Cause(jobCtx))

			return false, nil
		}
	}
	stopHeartbeat()
	<-heartbeatDone

	switch cause := context.Cause(jobCtx); {
	case errors.Is(cause, errJobLeaseLost):
		slog.Warn("job_lease_lost", "worker", w.workerID, "job_type", job.Type, "job_id", job.ID)
		return false, nil
	case processErr != nil && errors.Is(cause, errJobDeadline):
		processErr = fmt.Errorf("%w (%s): %w", errJobDeadline, timeout, processErr)
	}
	return true, processErr
}

func workerFinalizationContext(ctx context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.WithoutCancel(ctx), jobFinalizationTimeout)
}

//nolint:gocyclo // Durable retry, fencing, and terminal persistence share this transaction-aware path.
func (w *BackgroundWorker) finishFailedJob(ctx context.Context, job *models.Job, processErr error) {
	failure := w.classifyJobFailure(ctx, job, processErr)
	if !failure.preserveAttempts {
		// Waiting for a lease, provider or configuration is a continuation.
		// Report actual failures before attempting to persist the outcome.
		w.reportWorkerDiagnostic(job, processErr)
		if !errors.Is(processErr, errWorkerStopped) {
			job.Attempts++
		}
	}
	attempt := job.Attempts
	definition, registered := jobregistry.Lookup(job.Type)
	switch {
	case failure.preserveAttempts:
		job.Status = jobStatusPending
		job.RunAt = time.Now().UTC().Add(failure.retryAfter)
	case registered && definition.Recurrence > 0 && failure.retryable && job.Attempts >= job.MaxAttempts:
		job.Status = jobStatusPending
		job.Attempts = 0
		job.RunAt = time.Now().UTC().Add(max(definition.Recurrence, failure.retryAfter))
	case !failure.retryable || job.Attempts >= job.MaxAttempts:
		job.Status = jobStatusFailed
	case job.Attempts <= len(definition.RetryDelays):
		job.Status = jobStatusPending
		job.RunAt = time.Now().UTC().Add(max(definition.RetryDelays[job.Attempts-1], failure.retryAfter))
	default:
		job.Status = jobStatusPending
		jitter := float64((time.Now().UnixNano()%401)-200) / 1000
		backoff := deliveryfailure.RetryDelay(job.Attempts, failure.retryAfter, jitter)
		// The backoff cap and negative jitter must not shorten a provider cooldown.
		job.RunAt = time.Now().Add(max(backoff, failure.retryAfter)).UTC()
	}
	job.LastError = failure.message

	persistFailure := func(db bun.IDB) (int64, error) {
		result, err := db.NewUpdate().Model((*models.Job)(nil)).
			Set("status = ?", job.Status).
			Set("attempts = ?", job.Attempts).
			Set("last_error = ?", job.LastError).
			Set("run_at = ?", job.RunAt).
			Set("locked_at = NULL").
			Set("locked_by = ''").
			Where("id = ? AND status = ? AND locked_by = ?", job.ID, jobStatusProcessing, w.workerID).
			Where("lease_generation=?", job.LeaseGeneration).
			Exec(ctx)
		if err != nil {
			return 0, err
		}
		return result.RowsAffected()
	}

	var rows int64
	var dbErr error
	// Domain projections of this failure commit with the lease-fenced job
	// write, so an attempt that lost its lease cannot change them.
	var lockFirst, projectFailure func(context.Context, bun.IDB) error
	switch {
	case job.Status == jobStatusFailed && job.Type == jobregistry.TypePublicationBuild && w.services.PublicationBuilder != nil:
		projectFailure = func(txCtx context.Context, tx bun.IDB) error {
			return w.services.PublicationBuilder.MarkTerminalJobFailure(txCtx, tx, job.Payload)
		}
	case job.Status == jobStatusFailed && job.Type == jobregistry.TypeRepurposeSuggestions && w.services.RepurposeSuggestions != nil:
		projectFailure = func(txCtx context.Context, tx bun.IDB) error {
			return w.services.RepurposeSuggestions.MarkTerminalJobFailure(txCtx, tx, job.Payload)
		}
	case job.Status == jobStatusFailed && job.Type == jobregistry.TypePlanningRun && w.services.PlanningRuns != nil:
		projectFailure = func(txCtx context.Context, tx bun.IDB) error {
			return w.services.PlanningRuns.MarkTerminalJobFailure(txCtx, tx, job.Payload)
		}
	case job.Status == jobStatusFailed && job.Type == jobregistry.TypeImageGeneration && w.services.ImageGeneration != nil:
		projectFailure = func(txCtx context.Context, tx bun.IDB) error {
			return w.services.ImageGeneration.MarkTerminalJobFailure(txCtx, tx, job.Payload)
		}
	case job.Status == jobStatusFailed && job.Type == jobregistry.TypeFacebookThumbnail && w.services.Publisher != nil:
		projectFailure = func(txCtx context.Context, tx bun.IDB) error {
			return w.services.Publisher.MarkFacebookThumbnailFailure(txCtx, tx, job.Payload)
		}
	case job.Status == jobStatusFailed && job.Type == jobregistry.TypePublishPublication && w.publishJobs != nil:
		projectFailure = func(txCtx context.Context, tx bun.IDB) error {
			return w.publishJobs.SettleEndedJob(txCtx, tx, job.ID, job.Type, job.Payload, processErr)
		}
		lockFirst = func(txCtx context.Context, tx bun.IDB) error {
			return w.publishJobs.LockEndedJob(txCtx, tx, job.Type, job.Payload)
		}
	case job.Status == jobStatusPending && !failure.preserveAttempts && registered && definition.Failure == jobregistry.FailurePublish && w.services.Publisher != nil:
		projectFailure = func(txCtx context.Context, tx bun.IDB) error {
			return w.services.Publisher.UpdateJobRetryAt(txCtx, tx, job.ID, job.Type, job.Payload, job.RunAt)
		}
	}
	if projectFailure != nil {
		dbErr = w.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
			if lockFirst != nil {
				if err := lockFirst(txCtx, tx); err != nil {
					return err
				}
			}
			var err error
			rows, err = persistFailure(tx)
			if err != nil || rows == 0 {
				return err
			}
			return projectFailure(txCtx, tx)
		})
	} else {
		rows, dbErr = persistFailure(w.db)
	}
	if dbErr != nil {
		slog.Error("job_status_update_failed", "worker", w.workerID, "job_type", job.Type, "job_id", job.ID, "error", dbErr)
		return
	}
	if rows == 0 {
		// Another worker owns this job now; its outcome is not ours to report.
		slog.Warn("job_failure_lease_lost", "worker", w.workerID, "job_type", job.Type, "job_id", job.ID)
		return
	}
	switch {
	case failure.preserveAttempts:
		slog.Debug("job_waiting", "job_type", job.Type, "job_id", job.ID, "resume_at", job.RunAt)
	case job.Status == jobStatusFailed:
		w.recordTerminalFailure(ctx, job, processErr, failure)
	default:
		code, _ := classifyWorkerDiagnostic(processErr, job.Type)
		slog.Warn("job_retry", "job_type", job.Type, "job_id", job.ID, "attempt", attempt, "code", code, "error", failure.message, "retry_at", job.RunAt)
	}
	w.observeCommittedJobFailure(ctx, job)
}

func (w *BackgroundWorker) observeCommittedJobFailure(ctx context.Context, job *models.Job) {
	if job.Status == jobStatusFailed && job.Type == jobregistry.TypePublicationBuild && w.services.PublicationBuilder != nil {
		w.services.PublicationBuilder.ObserveTerminalJobFailure(ctx, job.Payload)
	}
}

func (w *BackgroundWorker) recordTerminalFailure(ctx context.Context, job *models.Job, processErr error, failure classifiedJobFailure) {
	properties := map[string]any{
		"job_id": job.ID, "job_type": job.Type, "attempts": job.Attempts, "max_attempts": job.MaxAttempts,
		"error_type": telemetry.ErrorType(processErr), "error_boundary": "background_job", "retryable": failure.retryable,
	}
	providerFailure := deliveryfailure.Classify(processErr)
	var directed *publisher.RetryableError
	if errors.As(processErr, &directed) {
		providerFailure = directed.Failure
		properties["platform"] = directed.Provider
		properties["rendition_id"] = directed.RenditionID
	}
	properties["error_kind"] = providerFailure.Kind
	properties["error_code"] = providerFailure.Code
	var coded interface{ FailureCode() string }
	if errors.As(processErr, &coded) {
		properties["error_code"] = coded.FailureCode()
	}
	slog.Error("job_failed", "job_type", job.Type, "job_id", job.ID, "attempt", job.Attempts, "code", properties["error_code"], "error", failure.message)
	if w.services.Telemetry == nil {
		return
	}
	if code, expected := classifyWorkerDiagnostic(processErr, job.Type); code == "" || expected {
		return
	}
	properties["error_subcode"] = providerFailure.Subcode
	properties["provider_trace_id"] = providerFailure.TraceID
	properties["http_status"] = providerFailure.HTTPStatus
	captureErr := w.services.Telemetry.CaptureException(ctx, telemetry.Exception{
		DistinctID:  "job:" + job.ID,
		WorkspaceID: w.jobErrorWorkspaceID(ctx, job),
		Title:       "OpenPost " + job.Type + " job failed",
		Description: "Durable background processing reached a terminal failure",
		Properties:  properties,
	})
	if captureErr != nil {
		slog.Warn("job_telemetry_failed", "worker", w.workerID, "error", captureErr)
	}
}

// jobErrorWorkspaceID resolves the affected workspace for a terminal job
// failure from trusted database state. Publish jobs carry the publication in
// scope_id (with a payload fallback for old rows); refresh, cleanup, and
// build jobs resolve through their owning records. Unresolvable jobs return
// "" so dashboards report unknown impact instead of inventing it.
// The existing error_kind/error_code properties remain the cause vocabulary;
// no competing taxonomy is introduced here.
func (w *BackgroundWorker) jobErrorWorkspaceID(ctx context.Context, job *models.Job) string {
	switch job.Type {
	case jobTypePublishPublication, jobregistry.TypePublishPost:
		return w.publishJobWorkspaceID(ctx, job)
	case jobTypeRefreshToken:
		return w.refreshJobWorkspaceID(ctx, job.Payload)
	case jobTypeMediaCleanup:
		return mediaCleanupJobWorkspaceID(job.Payload)
	case jobregistry.TypePublicationBuild:
		return w.publicationBuildWorkspaceID(ctx, job)
	default:
		return ""
	}
}

func (w *BackgroundWorker) publishJobWorkspaceID(ctx context.Context, job *models.Job) string {
	publicationID := strings.TrimSpace(job.ScopeID)
	if publicationID == "" {
		var subject struct {
			PublicationID string `json:"publication_id"`
		}
		if err := json.Unmarshal([]byte(job.Payload), &subject); err != nil {
			return ""
		}
		publicationID = strings.TrimSpace(subject.PublicationID)
	}
	if publicationID == "" {
		return ""
	}
	var workspaceID string
	if err := w.db.NewSelect().Model((*models.Publication)(nil)).Column("workspace_id").Where("id = ?", publicationID).Scan(ctx, &workspaceID); err != nil {
		return ""
	}
	return strings.TrimSpace(workspaceID)
}

func (w *BackgroundWorker) refreshJobWorkspaceID(ctx context.Context, payload string) string {
	target, err := tokenmanager.ParseRefreshJobPayload(payload)
	if err != nil {
		return ""
	}
	var workspaceID string
	switch {
	case target.GrantID != "":
		err = w.db.NewSelect().Model((*models.OAuthGrant)(nil)).Column("workspace_id").Where("id = ?", target.GrantID).Scan(ctx, &workspaceID)
	case target.AccountID != "":
		err = w.db.NewSelect().Model((*models.SocialAccount)(nil)).Column("workspace_id").Where("id = ?", target.AccountID).Scan(ctx, &workspaceID)
	default:
		return ""
	}
	if err != nil {
		return ""
	}
	return strings.TrimSpace(workspaceID)
}

func mediaCleanupJobWorkspaceID(payload string) string {
	decoded, err := jobregistry.DecodeMediaCleanupPayload(payload)
	if err != nil {
		return ""
	}
	return decoded.WorkspaceID
}

func (w *BackgroundWorker) publicationBuildWorkspaceID(ctx context.Context, job *models.Job) string {
	buildID := strings.TrimSpace(job.ScopeID)
	if buildID == "" {
		decoded, err := jobregistry.DecodePublicationBuildPayload(job.Payload)
		if err != nil {
			return ""
		}
		buildID = decoded.BuildID
	}
	if buildID == "" {
		return ""
	}
	var workspaceID string
	if err := w.db.NewSelect().Model((*publicationbuilder.BuildRecord)(nil)).Column("workspace_id").Where("id = ?", buildID).Scan(ctx, &workspaceID); err != nil {
		return ""
	}
	return strings.TrimSpace(workspaceID)
}

type classifiedJobFailure struct {
	retryable        bool
	retryAfter       time.Duration
	message          string
	preserveAttempts bool
}

func (w *BackgroundWorker) classifyJobFailure(ctx context.Context, job *models.Job, processErr error) classifiedJobFailure {
	if errors.Is(processErr, errWorkerStopped) {
		// Recurring jobs still need their next scheduled run.
		return classifiedJobFailure{retryable: true, message: publishrecovery.WorkerStoppedMessage}
	}
	if job.Type == jobregistry.TypeRepurposeSuggestions {
		return classifyRepurposeFailure(processErr)
	}
	if job.Type == jobregistry.TypeBillingWebhook {
		switch {
		case billingservice.IsConfigurationError(processErr):
			return classifiedJobFailure{message: "Check the Paddle configuration before replaying this event."}
		case errors.Is(processErr, billingservice.ErrSubscriptionPending):
			return classifiedJobFailure{retryable: true, retryAfter: time.Minute, message: billingservice.ErrSubscriptionPending.Error()}
		}
	}

	if continuation, ok := classifyJobContinuation(processErr); ok {
		return continuation
	}
	if job.Type == jobregistry.TypePublicationBuild {
		return classifyPublicationBuildFailure(processErr)
	}
	return w.classifyRegistryFailure(ctx, job, processErr)
}

func (w *BackgroundWorker) classifyRegistryFailure(ctx context.Context, job *models.Job, processErr error) classifiedJobFailure {
	result := classifiedJobFailure{retryable: true, message: processErr.Error()}
	definition, ok := jobregistry.Lookup(job.Type)
	if !ok {
		return result
	}
	switch definition.Failure {
	case jobregistry.FailurePublish:
		failure := deliveryfailure.Classify(processErr)
		result.retryable = failure.Retryable
		result.retryAfter = failure.RetryAfter
		result.message = failure.Message
		var directed *publisher.RetryableError
		if errors.As(processErr, &directed) {
			result.retryable = true
			result.retryAfter = directed.Failure.RetryAfter
			result.message = directed.Failure.Message
		}
	case jobregistry.FailureProviderRead:
		failure := deliveryfailure.Classify(processErr)
		result.retryable = failure.Retryable || failure.Kind == deliveryfailure.KindUnknown
		result.retryAfter = failure.RetryAfter
		result.message = definition.FailureMessage
		if definition.Recovery == jobregistry.RecoverySupersedeSweep && w.hasPendingSuccessor(ctx, job.Type, job.ID) {
			result.retryable = false
			result.message = definition.RecoveryMessage
		}
	case jobregistry.FailureProviderWrite:
		result.retryable = job.Type == jobregistry.TypeFacebookThumbnail && errors.Is(processErr, platform.ErrFacebookVideoProcessing)
		result.message = definition.FailureMessage
	case jobregistry.FailureMediaCleanup:
		result.retryable = !jobregistry.IsInvalidPayload(processErr)
	}
	return result
}

func classifyPublicationBuildFailure(processErr error) classifiedJobFailure {
	switch {
	case publicationbuilder.IsBuildOutcome(processErr):
		return classifiedJobFailure{message: "OpenPost could not finish this draft. Check the build for details."}
	case errors.Is(processErr, publicationbuilder.ErrRuntimeUnavailable):
		return classifiedJobFailure{retryable: true, retryAfter: publicationBuilderUnavailableRetry, message: "Publication Builder is temporarily unavailable. OpenPost will retry when it is configured.", preserveAttempts: true}
	case errors.Is(processErr, publicationbuilder.ErrTooManyActiveBuilds):
		return classifiedJobFailure{retryable: true, retryAfter: publicationBuilderUnavailableRetry, message: "Publication Builder is waiting for an active build slot.", preserveAttempts: true}
	case errors.Is(processErr, publicationbuilder.ErrBuildLeaseActive):
		return classifiedJobFailure{retryable: true, retryAfter: publicationBuilderUnavailableRetry, message: "Publication Builder is waiting for the active generation lease.", preserveAttempts: true}
	}
	return classifiedJobFailure{retryable: true, message: "Publication Builder could not complete this build. OpenPost will retry when possible."}
}

func classifyRepurposeFailure(err error) classifiedJobFailure {
	if errors.Is(err, repurpose.ErrLeaseActive) || errors.Is(err, repurpose.ErrUnavailable) {
		return classifiedJobFailure{retryable: true, retryAfter: time.Minute, message: "Clip analysis is waiting for an available worker.", preserveAttempts: true}
	}
	return classifiedJobFailure{retryable: !jobregistry.IsInvalidPayload(err), message: "Clip analysis was interrupted. OpenPost will retry when possible."}
}

func classifyJobContinuation(processErr error) (classifiedJobFailure, bool) {
	if retryAfter, pending := providerwrite.IsPending(processErr); pending {
		return classifiedJobFailure{retryable: true, retryAfter: retryAfter, message: "The provider write is awaiting reconciliation. OpenPost will check its outcome before sending again.", preserveAttempts: true}, true
	}
	if errors.Is(processErr, imagegeneration.ErrBillingPending) || errors.Is(processErr, imagegeneration.ErrUnavailable) {
		return classifiedJobFailure{retryable: true, retryAfter: 5 * time.Minute, message: "Image generation is waiting for configuration or billing.", preserveAttempts: true}, true
	}
	if errors.Is(processErr, imagegeneration.ErrPending) {
		return classifiedJobFailure{retryable: true, retryAfter: 15 * time.Second, message: "Image generation is waiting for the provider.", preserveAttempts: true}, true
	}
	var directed *publisher.RetryableError
	if errors.As(processErr, &directed) && directed.Failure.AwaitsProvider() {
		return classifiedJobFailure{retryable: true, retryAfter: directed.Failure.RetryAfter, message: directed.Failure.Message, preserveAttempts: true}, true
	}
	if retryAfter, continuation := repostservice.IsExecutionContinuation(processErr); continuation {
		return classifiedJobFailure{
			retryable: true, retryAfter: retryAfter,
			message:          "Repost removal will retry from its persisted stage.",
			preserveAttempts: true,
		}, true
	}
	return classifiedJobFailure{}, false
}

func (w *BackgroundWorker) hasPendingSuccessor(ctx context.Context, jobType, excludeID string) bool {
	exists, err := w.db.NewSelect().
		Model((*models.Job)(nil)).
		Where("type = ? AND status = ? AND id != ?", jobType, jobStatusPending, excludeID).
		Exists(ctx)
	if err != nil {
		slog.Warn("job_successor_lookup_failed", "worker", w.workerID, "job_type", jobType, "error", err)
		return false
	}
	return exists
}

// heartbeatJobLock renews the job's lease until ctx ends. When the fenced
// renewal finds no row, another worker owns the job, so it cancels the running
// attempt instead of letting it repeat side effects the new owner performs.
// It also cancels the attempt once the lease has gone unconfirmed long enough
// that recovery may hand the job to another worker.
func (w *BackgroundWorker) heartbeatJobLock(ctx context.Context, job *models.Job, loseLease context.CancelCauseFunc) {
	interval := w.heartbeatInterval
	if interval <= 0 {
		interval = processingHeartbeat
	}
	ticks := w.heartbeatTick
	if ticks == nil {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		ticks = ticker.C
	}
	// Enforce the unconfirmed-lease budget independently of heartbeat ticks so
	// a stalled DB call or tick alignment cannot let execution run past the
	// stale-recovery cutoff.
	budget := heartbeatFailureBudget
	if budget <= 0 || budget >= jobregistry.StaleProcessingAge {
		budget = jobregistry.StaleProcessingAge - interval
	}
	deadline := time.AfterFunc(budget, func() {
		slog.Error("job_lease_expired", "worker", w.workerID, "job_type", job.Type, "job_id", job.ID, "budget", budget)
		loseLease(errJobLeaseUnrenewed)
	})
	defer deadline.Stop()
	lastRenewed := time.Now()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticks:
			result, err := w.db.NewUpdate().
				Model((*models.Job)(nil)).
				Set("locked_at = ?", time.Now().UTC()).
				Where("id = ? AND status = ? AND locked_by = ?", job.ID, jobStatusProcessing, w.workerID).
				Where("lease_generation=?", job.LeaseGeneration).
				Exec(ctx)
			var affected int64
			if err == nil {
				affected, err = result.RowsAffected()
			}
			if ctx.Err() != nil {
				return
			}
			if err != nil {
				slog.Warn("job_heartbeat_failed", "worker", w.workerID, "job_type", job.Type, "job_id", job.ID, "error", err)
				if time.Since(lastRenewed) >= budget {
					slog.Error("job_renewal_timeout", "worker", w.workerID, "job_type", job.Type, "job_id", job.ID, "elapsed", time.Since(lastRenewed))
					loseLease(errJobLeaseUnrenewed)
					return
				}
				continue
			}
			if affected == 0 {
				loseLease(errJobLeaseLost)
				return
			}
			lastRenewed = time.Now()
			deadline.Reset(budget)
		}
	}
}

func (w *BackgroundWorker) executeJob(ctx context.Context, job *models.Job) error {
	ctx = publisher.WithJobExecution(ctx, job.ID, job.Attempts, job.LockedAt, job.LeaseGeneration)
	definition, ok := jobregistry.Lookup(job.Type)
	if !ok {
		return fmt.Errorf("unsupported job type %q", job.Type)
	}
	executor := w.executors[definition.Execution]
	if executor == nil {
		return fmt.Errorf("job type %q has no configured executor", job.Type)
	}
	return executor(ctx, job)
}

func (w *BackgroundWorker) handleStorageDelete(ctx context.Context, payload string) error {
	if w.services.Storage == nil {
		return fmt.Errorf("storage is not configured")
	}
	var cleanup jobregistry.StorageDeletePayload
	if err := json.Unmarshal([]byte(payload), &cleanup); err != nil {
		return fmt.Errorf("decode storage deletion payload: %w", err)
	}
	if len(cleanup.Keys) == 0 || len(cleanup.Keys) > StorageDeleteMaxKeys || len(cleanup.MultipartUploads) > len(cleanup.Keys) {
		return fmt.Errorf("storage deletion payload must contain 1 to 10000 keys")
	}
	validKey := func(key string) bool {
		key = filepath.Clean(key)
		return key != "." && !filepath.IsAbs(key) && key != ".." && !strings.HasPrefix(key, ".."+string(filepath.Separator))
	}
	for _, key := range cleanup.Keys {
		if !validKey(key) {
			return fmt.Errorf("storage deletion payload contains an invalid key")
		}
	}
	// One object the store refuses must not keep the others: delete what can
	// be deleted, and let the retry repeat the rest.
	abortErr := w.abortMultipartUploads(ctx, cleanup.MultipartUploads, validKey)
	failures := newBatchFailures("delete storage objects", len(cleanup.Keys))
	for _, key := range cleanup.Keys {
		if ctx.Err() != nil {
			return errors.Join(abortErr, failures.err(), ctx.Err())
		}
		key = filepath.Clean(key)
		if err := w.services.Storage.Delete(ctx, key); err != nil {
			failures.add(key, err)
		}
	}
	return errors.Join(abortErr, failures.err())
}

// abortMultipartUploads releases incomplete storage uploads before their
// object keys are deleted. Storage without multipart uploads has none.
func (w *BackgroundWorker) abortMultipartUploads(ctx context.Context, uploads []jobregistry.StorageMultipartUpload, validKey func(string) bool) error {
	for _, upload := range uploads {
		if !validKey(upload.Key) || strings.TrimSpace(upload.UploadID) == "" {
			return fmt.Errorf("storage deletion payload contains an invalid multipart upload")
		}
	}
	multipart, ok := w.services.Storage.(mediastore.MultipartUploadStorage)
	if !ok {
		return nil
	}
	failures := newBatchFailures("abort multipart uploads", len(uploads))
	for _, upload := range uploads {
		if ctx.Err() != nil {
			break
		}
		if err := multipart.AbortMultipartUpload(ctx, filepath.Clean(upload.Key), upload.UploadID); err != nil {
			failures.add(upload.Key, err)
		}
	}
	return failures.err()
}

// batchFailures counts what failed in a batch and names the first one, so an
// outage that hits thousands of objects still fits in one job error.
type batchFailures struct {
	action        string
	total, failed int
	first         error
}

func newBatchFailures(action string, total int) *batchFailures {
	return &batchFailures{action: action, total: total}
}

func (f *batchFailures) add(key string, err error) {
	f.failed++
	if f.first == nil {
		f.first = fmt.Errorf("%q: %w", key, err)
	}
}

func (f *batchFailures) err() error {
	if f.failed == 0 {
		return nil
	}
	return fmt.Errorf("%s: %d of %d failed, first %w", f.action, f.failed, f.total, f.first)
}

func (w *BackgroundWorker) handleRefreshTokenJob(ctx context.Context, payload string) error {
	if w.services.Tokens == nil {
		return fmt.Errorf("token refresh is not configured")
	}

	target, err := tokenmanager.ParseRefreshJobPayload(payload)
	if err != nil {
		return err
	}
	if target.GrantID != "" {
		_, err = w.services.Tokens.ForceRefreshGrant(ctx, target.GrantID)
	} else {
		_, err = w.services.Tokens.ForceRefreshAccessToken(ctx, target.AccountID)
	}
	if tokenmanager.IsObsoleteRefreshTarget(err) {
		return nil
	}
	return err
}

func (w *BackgroundWorker) handleMediaCleanup(ctx context.Context, payload string) error {
	cleanupJob, err := jobregistry.DecodeMediaCleanupPayload(payload)
	if err != nil {
		return err
	}
	return medialifecycle.NewService(w.db, w.services.Storage).Sweep(ctx, cleanupJob.WorkspaceID, time.Now().UTC())
}

func (w *BackgroundWorker) scheduleMediaCleanup(ctx context.Context, workspaceID string) error {
	_, _, err := jobregistry.EnqueueMediaCleanup(ctx, w.db, workspaceID, time.Time{})
	if err != nil {
		slog.Warn("media_cleanup_schedule_failed", "workspace_id", workspaceID, "error", err)
	}
	return err
}

func (w *BackgroundWorker) ensureMediaLifecycleJobs(ctx context.Context) {
	var workspaceIDs []string
	if err := w.db.NewSelect().Model((*models.Workspace)(nil)).Column("id").Scan(ctx, &workspaceIDs); err != nil {
		slog.Warn("media_lifecycle_workspaces_failed", "error", err)
		return
	}
	for _, workspaceID := range workspaceIDs {
		if err := w.scheduleMediaCleanup(ctx, workspaceID); err != nil {
			slog.Warn("media_lifecycle_schedule_failed", "workspace_id", workspaceID, "error", err)
		}
	}
}

func (w *BackgroundWorker) ensureQueueReminderSweepJob(ctx context.Context) {
	if _, _, err := jobregistry.EnqueueQueueReminderSweep(ctx, w.db, time.Time{}); err != nil {
		slog.Warn("reminder_sweep_schedule_failed", "error", err)
	}
}

// Complete the last pending poll if a service was switched off between deployments.
func (w *BackgroundWorker) pollEnabled(kind string) bool {
	switch kind {
	case jobregistry.TypeFeedbackChatSync:
		return w.feedbackChatEnabled()
	case jobregistry.TypeOwnerGitHub, jobregistry.TypeOwnerTriage:
		return w.services.OwnerIssues.Enabled(kind)
	default:
		return true
	}
}

func (w *BackgroundWorker) feedbackChatEnabled() bool {
	return w.services.Feedback != nil && w.services.Feedback.ChatEnabled()
}

func (w *BackgroundWorker) ensureFeedbackChatSync(ctx context.Context) {
	_, _, err := jobregistry.Enqueue(ctx, w.db, jobregistry.Spec{
		Type: jobregistry.TypeFeedbackChatSync, Payload: `{}`,
		Identity: jobregistry.Identity{ScopeID: "global", DedupeKey: "feedback-chat"},
		Coalesce: true,
	})
	if err != nil {
		slog.Warn("feedback_sync_schedule_failed", "worker", w.workerID, "error", err)
	}
}

var (
	errWorkerStopped     = errors.New("worker stopped")
	errJobLeaseLost      = errors.New("job lease was lost to another worker")
	errJobLeaseUnrenewed = errors.New("job lease renewal budget elapsed")
	errJobDeadline       = errors.New("job exceeded its execution deadline")
)

// SetLane dedicates this worker to the registered Job kinds of one lane.
func (w *BackgroundWorker) SetLane(lane jobregistry.Lane) {
	if lane == jobregistry.LaneGeneral {
		w.jobTypes = nil
		w.ExcludeJobTypes(jobregistry.TypesOutsideLane(lane)...)
		return
	}
	types := jobregistry.TypesByLane(lane)
	if len(types) == 0 {
		types = []string{string(lane)}
	}
	w.SetJobTypes(types...)
	w.excludedJobTypes = nil
}

// SetJobTypes dedicates this worker to a bounded latency-sensitive lane.
// The ordinary worker excludes those types; claims remain database-atomic.
func (w *BackgroundWorker) SetJobTypes(types ...string) { w.jobTypes = append([]string(nil), types...) }
func (w *BackgroundWorker) ExcludeJobTypes(types ...string) {
	w.excludedJobTypes = append([]string(nil), types...)
}
