package queue

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/openpost/backend/internal/deliveryfailure"
	"github.com/openpost/backend/internal/diagnostics"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/pgnotify"
	accountpreflightservice "github.com/openpost/backend/internal/services/accountpreflight"
	analyticsservice "github.com/openpost/backend/internal/services/analytics"
	billingservice "github.com/openpost/backend/internal/services/billing"
	botingressservice "github.com/openpost/backend/internal/services/botingress"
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
	"github.com/openpost/backend/internal/services/planningruns"
	postimportservice "github.com/openpost/backend/internal/services/postimport"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/services/publicationbuilder"
	"github.com/openpost/backend/internal/services/publisher"
	"github.com/openpost/backend/internal/services/publishrecovery"
	repostservice "github.com/openpost/backend/internal/services/reposts"
	"github.com/openpost/backend/internal/services/repurpose"
	"github.com/openpost/backend/internal/services/tokenmanager"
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
	jobFinalizationTimeout  = 15 * time.Second
	jobAbandonGrace         = time.Minute
	postImportSweepInterval = 15 * time.Minute
	// heartbeatFailureBudget is how long a worker keeps running without a
	// confirmed heartbeat. Past it, recovery may already treat the lease as
	// stale, so the worker stops rather than run beside a new owner.
	heartbeatFailureBudget = jobregistry.StaleProcessingAge - processingHeartbeat
)

// terminalPublishFailureMarker clears a publication's retry projection in
// the same transaction that fences the job's terminal failure.
type terminalPublishFailureMarker interface {
	MarkTerminalPublishFailure(ctx context.Context, db bun.IDB, jobID, jobType, jobPayload string) error
}

// BackgroundWorker claims pending jobs of its lane. It wakes on the jobs
// notification, at its earliest scheduled job, and at least every interval.
type BackgroundWorker struct {
	jobTypes              []string
	excludedJobTypes      []string
	db                    *bun.DB
	workerID              string
	interval              time.Duration
	publisher             *publisher.Service
	terminalPublishMarker terminalPublishFailureMarker
	onIdle                func()
	tokens                *tokenmanager.TokenManager
	storage               mediastore.BlobStorage
	feedback              *feedback.Service
	analytics             *analyticsservice.Service
	billing               *billingservice.Service
	botIngress            *botingressservice.Service
	engagement            *engagementservice.Service
	messaging             *messagingservice.Service
	notifications         *notifications.Service
	organizationOwnership *organizationownership.Service
	reposts               *repostservice.Service
	video                 *videoprocessing.Service
	growth                *growthservice.Service
	publicationBuilder    *publicationbuilder.Application
	repurposeSuggestions  *repurpose.Service
	planningRuns          *planningruns.Service
	imageGeneration       *imagegeneration.Service
	postImports           *postimportservice.Service
	accountPreflight      *accountpreflightservice.Service
	externalWebhooks      *externalwebhooks.Service
	telemetry             telemetry.Recorder
	diagnostics           *diagnostics.Reporter
	executors             map[jobregistry.ExecutionKind]jobExecutor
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

func (w *BackgroundWorker) SetFeedbackService(service *feedback.Service) {
	w.feedback = service
	if service == nil {
		delete(w.executors, jobregistry.ExecuteFeedback)
		return
	}
	w.executors[jobregistry.ExecuteFeedback] = func(ctx context.Context, job *models.Job) error {
		return w.feedback.HandleDeliveryJob(ctx, job.Payload)
	}
}

func (w *BackgroundWorker) SetYouTubeProfileService(service *youtubeprofile.Service) {
	if service == nil {
		delete(w.executors, jobregistry.ExecuteYouTubeProfile)
		return
	}
	w.executors[jobregistry.ExecuteYouTubeProfile] = func(ctx context.Context, job *models.Job) error { return service.HandleJob(ctx, job.Type, job.Payload) }
}

func (w *BackgroundWorker) SetAnalyticsService(service *analyticsservice.Service) {
	w.analytics = service
	if service == nil {
		delete(w.executors, jobregistry.ExecuteAnalytics)
		return
	}
	w.executors[jobregistry.ExecuteAnalytics] = func(ctx context.Context, job *models.Job) error {
		return w.analytics.HandleJob(ctx, job.Type, job.Payload)
	}
}

func (w *BackgroundWorker) SetWaitlistService(service *waitlist.Service) {
	if service == nil {
		delete(w.executors, jobregistry.ExecuteWaitlist)
		return
	}
	w.executors[jobregistry.ExecuteWaitlist] = func(ctx context.Context, job *models.Job) error {
		return service.HandleNotification(ctx, job.Payload)
	}
}

func (w *BackgroundWorker) SetBillingService(service *billingservice.Service) {
	w.billing = service
	if service == nil {
		delete(w.executors, jobregistry.ExecuteBilling)
		return
	}
	w.executors[jobregistry.ExecuteBilling] = func(ctx context.Context, job *models.Job) error {
		return w.billing.HandleJob(ctx, job.Type, job.Payload)
	}
}

func (w *BackgroundWorker) SetBotIngressService(service *botingressservice.Service) {
	w.botIngress = service
	if service == nil {
		delete(w.executors, jobregistry.ExecuteBotIngress)
		return
	}
	w.executors[jobregistry.ExecuteBotIngress] = func(ctx context.Context, job *models.Job) error {
		return w.botIngress.HandleJob(ctx, job.Type, job.Payload)
	}
}

func (w *BackgroundWorker) SetEngagementService(service *engagementservice.Service) {
	w.engagement = service
	if service == nil {
		delete(w.executors, jobregistry.ExecuteEngagement)
		return
	}
	w.executors[jobregistry.ExecuteEngagement] = func(ctx context.Context, job *models.Job) error {
		return w.engagement.HandleJob(ctx, job.Type, job.Payload)
	}
}

func (w *BackgroundWorker) SetMessagingService(service *messagingservice.Service) {
	w.messaging = service
	if service == nil {
		delete(w.executors, jobregistry.ExecuteMessaging)
		return
	}
	w.executors[jobregistry.ExecuteMessaging] = func(ctx context.Context, job *models.Job) error {
		return w.messaging.HandleJob(ctx, job.Type, job.Payload)
	}
}

func (w *BackgroundWorker) SetNotificationService(service *notifications.Service) {
	w.notifications = service
	if service == nil {
		delete(w.executors, jobregistry.ExecuteNotification)
		return
	}
	w.executors[jobregistry.ExecuteNotification] = func(ctx context.Context, job *models.Job) error {
		return w.notifications.HandleJob(ctx, job.Type, job.Payload)
	}
}

func (w *BackgroundWorker) SetOrganizationOwnershipService(service *organizationownership.Service) {
	w.organizationOwnership = service
	if service == nil {
		delete(w.executors, jobregistry.ExecuteOrganizationOwnership)
		return
	}
	w.executors[jobregistry.ExecuteOrganizationOwnership] = func(ctx context.Context, job *models.Job) error {
		return w.organizationOwnership.HandleJob(ctx, job.Type, job.Payload)
	}
}

func (w *BackgroundWorker) SetRepostService(service *repostservice.Service) {
	w.reposts = service
	if service == nil {
		delete(w.executors, jobregistry.ExecuteRepost)
		return
	}
	w.executors[jobregistry.ExecuteRepost] = func(ctx context.Context, job *models.Job) error {
		return w.reposts.HandleJob(ctx, job.Type, job.Payload)
	}
}

func (w *BackgroundWorker) SetVideoProcessingService(service *videoprocessing.Service) {
	w.video = service
	if service == nil {
		delete(w.executors, jobregistry.ExecuteVideo)
		return
	}
	w.executors[jobregistry.ExecuteVideo] = func(ctx context.Context, job *models.Job) error {
		return w.video.HandleJob(ctx, job.Type, job.Payload)
	}
}

func (w *BackgroundWorker) SetGrowthService(service *growthservice.Service) {
	w.growth = service
	if service == nil {
		delete(w.executors, jobregistry.ExecuteGrowth)
		return
	}
	w.executors[jobregistry.ExecuteGrowth] = func(ctx context.Context, job *models.Job) error {
		return w.growth.HandleJob(ctx, job.Type, job.Payload)
	}
}

func (w *BackgroundWorker) SetPublicationBuilderService(service *publicationbuilder.Application) {
	w.publicationBuilder = service
	w.executors[jobregistry.ExecutePublicationBuild] = func(ctx context.Context, job *models.Job) error {
		if w.publicationBuilder == nil {
			return publicationbuilder.ErrRuntimeUnavailable
		}
		return w.publicationBuilder.HandleJob(ctx, job.Type, job.Payload)
	}
}

func (w *BackgroundWorker) SetImageGenerationService(service *imagegeneration.Service) {
	w.imageGeneration = service
	if service == nil {
		delete(w.executors, jobregistry.ExecuteImageGeneration)
		return
	}
	w.executors[jobregistry.ExecuteImageGeneration] = func(ctx context.Context, job *models.Job) error { return service.HandleJob(ctx, job.Payload) }
}

func (w *BackgroundWorker) SetRepurposeSuggestionsService(service *repurpose.Service) {
	w.repurposeSuggestions = service
	w.executors[jobregistry.ExecuteRepurposeSuggestions] = func(ctx context.Context, job *models.Job) error {
		if service == nil {
			return repurpose.ErrUnavailable
		}
		return service.HandleJob(ctx, job.Payload)
	}
}

func (w *BackgroundWorker) SetPlanningRunsService(service *planningruns.Service) {
	w.planningRuns = service
	if service == nil {
		delete(w.executors, jobregistry.ExecutePlanningRun)
		return
	}
	w.executors[jobregistry.ExecutePlanningRun] = func(ctx context.Context, job *models.Job) error {
		return service.HandleJob(ctx, job.Payload)
	}
}

func (w *BackgroundWorker) SetPostImportService(service *postimportservice.Service) {
	w.postImports = service
	if service == nil {
		delete(w.executors, jobregistry.ExecutePostImport)
		return
	}
	w.executors[jobregistry.ExecutePostImport] = func(ctx context.Context, job *models.Job) error {
		return w.postImports.HandleJob(ctx, job.Type, job.Payload)
	}
}

func (w *BackgroundWorker) SetTelemetry(recorder telemetry.Recorder) {
	w.telemetry = recorder
}

// SetDiagnosticsReporter attaches the maintainer diagnostics channel. Worker
// failures are reported at the operation boundary independently of whether
// the job's terminal state persisted.
func (w *BackgroundWorker) SetDiagnosticsReporter(reporter *diagnostics.Reporter) {
	w.diagnostics = reporter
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
// of whether the job's final state persisted. Expected conditions (expired
// credentials, rate limits, temporary provider outages) use structured
// codes and aggregate as counts; validation errors, 404s, and intentional
// cancellations are ignored.
func (w *BackgroundWorker) reportWorkerDiagnostic(job *models.Job, processErr error) {
	if w.diagnostics == nil || processErr == nil {
		return
	}
	if errors.Is(processErr, context.Canceled) {
		return
	}
	code, expected := classifyWorkerDiagnostic(processErr, job.Type)
	if code == "" {
		return
	}
	provider := ""
	if directed := (*publisher.RetryableError)(nil); errors.As(processErr, &directed) {
		provider = directed.Provider
	}
	report := diagnostics.Report{
		Surface:      diagnostics.SurfaceWorker,
		Operation:    normalizeWorkerOperation(job.Type),
		ErrorCode:    code,
		ErrorKind:    diagnostics.ErrorKind(processErr),
		Provider:     provider,
		AttemptCount: job.Attempts,
		FirstSeen:    time.Now().UTC(),
		LastSeen:     time.Now().UTC(),
	}
	if panicErr := (*diagnostics.PanicError)(nil); errors.As(processErr, &panicErr) {
		report.Frames = panicErr.Frames
	} else if !expected {
		report.Frames = diagnostics.CaptureFrames(2)
	}
	w.diagnostics.Report(report)
}

// classifyWorkerDiagnostic maps a job failure to a normalized diagnostics
// code. The second return reports whether the failure is an expected
// condition (counted, not alerted). Empty code means "do not report".
func classifyWorkerDiagnostic(processErr error, jobType string) (string, bool) {
	if panicErr := (*diagnostics.PanicError)(nil); errors.As(processErr, &panicErr) {
		return diagnostics.CodeWorkerPanic, false
	}
	if directed := (*publisher.RetryableError)(nil); errors.As(processErr, &directed) {
		if code, expected, handled := diagnosticForFailure(directed.Failure); handled {
			return code, expected
		}
	}
	if code, expected, handled := diagnosticForFailure(deliveryfailure.Classify(processErr)); handled {
		return code, expected
	}
	lower := strings.ToLower(processErr.Error())
	if strings.Contains(lower, "not found") || strings.Contains(lower, "404") ||
		strings.Contains(lower, "validation") || strings.Contains(lower, "invalid") ||
		strings.Contains(lower, "cancel") {
		return "", false
	}
	return workerCodeForJobType(jobType), false
}

func diagnosticForFailure(failure deliveryfailure.Failure) (string, bool, bool) {
	switch failure.Kind {
	case deliveryfailure.KindAuthExpired, deliveryfailure.KindReconnectRequired:
		return diagnostics.CodeProviderAuthExpired, true, true
	case deliveryfailure.KindRateLimited:
		return diagnostics.CodeProviderRateLimited, true, true
	case deliveryfailure.KindNetwork, deliveryfailure.KindProviderServer:
		return diagnostics.CodeProviderOutage, true, true
	case deliveryfailure.KindValidation, deliveryfailure.KindPermission,
		deliveryfailure.KindBillingRequired, deliveryfailure.KindDuplicateContent:
		return "", false, true
	case deliveryfailure.KindProviderProcessing:
		if failure.Retryable {
			return "", false, true
		}
		return diagnostics.CodePublishFailed, false, true
	default:
		return "", false, false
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

func (w *BackgroundWorker) SetAccountPreflightService(service *accountpreflightservice.Service) {
	w.accountPreflight = service
	if service == nil {
		delete(w.executors, jobregistry.ExecuteScheduledAccountCheck)
		return
	}
	w.executors[jobregistry.ExecuteScheduledAccountCheck] = func(ctx context.Context, job *models.Job) error {
		return w.accountPreflight.HandleJob(ctx, job.Type)
	}
}

func (w *BackgroundWorker) SetExternalWebhookService(service *externalwebhooks.Service) {
	w.externalWebhooks = service
	if service == nil {
		delete(w.executors, jobregistry.ExecuteExternalWebhook)
		return
	}
	w.executors[jobregistry.ExecuteExternalWebhook] = func(ctx context.Context, job *models.Job) error {
		return w.externalWebhooks.HandleJob(ctx, job.Payload)
	}
}

func NewWorker(db *bun.DB, id string, interval time.Duration, pub *publisher.Service, tokens *tokenmanager.TokenManager, storage mediastore.BlobStorage) *BackgroundWorker {
	w := &BackgroundWorker{
		db:           db,
		workerID:     id,
		interval:     interval,
		publisher:    pub,
		tokens:       tokens,
		storage:      storage,
		executors:    map[jobregistry.ExecutionKind]jobExecutor{},
		jobTimeout:   jobregistry.Timeout,
		abandonGrace: jobAbandonGrace,
		done:         make(chan struct{}),
		quiesce:      make(chan struct{}),
	}
	if pub != nil {
		w.terminalPublishMarker = pub
		w.executors[jobregistry.ExecutePublishPublication] = func(ctx context.Context, job *models.Job) error {
			return pub.HandlePublishPublicationJob(ctx, job.Payload)
		}
	}
	if tokens != nil {
		w.executors[jobregistry.ExecuteRefreshToken] = func(ctx context.Context, job *models.Job) error {
			return w.handleRefreshTokenJob(ctx, job.Payload)
		}
	}
	if storage != nil {
		w.executors[jobregistry.ExecuteMediaCleanup] = func(ctx context.Context, job *models.Job) error {
			return w.handleMediaCleanup(ctx, job.Payload)
		}
		w.executors[jobregistry.ExecuteMediaUploadVerify] = func(ctx context.Context, job *models.Job) error {
			return mediauploadverify.HandleJob(ctx, w.db, w.storage, job)
		}
		w.executors[jobregistry.ExecuteStorageDelete] = func(ctx context.Context, job *models.Job) error {
			return w.handleStorageDelete(ctx, job.Payload)
		}
	}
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
		log.Printf("Cannot start worker: %v", err)
		return
	}
	importTicker := time.NewTicker(postImportSweepInterval)
	defer importTicker.Stop()
	// Subscribe before the first claim so a job committed in between wakes us.
	jobs := pgnotify.Of(w.db).Subscribe(pgnotify.ChannelJobs, w.inLane)
	defer jobs.Close()

	log.Printf("Worker %s started; idle safety poll every %v\n", w.workerID, w.interval)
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
		w.enqueueDuePostImports(ctx)
	}
	w.processDueJobs(ctx)

	for {
		idle := time.NewTimer(w.idleWait(ctx))
		if w.onIdle != nil {
			w.onIdle()
		}
		select {
		case <-ctx.Done():
			idle.Stop()
			log.Printf("Worker %s shutting down\n", w.workerID)
			return
		case <-w.quiesce:
			idle.Stop()
			log.Printf("Worker %s drained\n", w.workerID)
			return
		case <-jobs.C:
		case <-idle.C:
		case <-importTicker.C:
			w.enqueueDuePostImports(ctx)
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

func (w *BackgroundWorker) enqueueDuePostImports(ctx context.Context) {
	if w.postImports == nil {
		return
	}
	if _, err := w.postImports.EnqueueDue(ctx); err != nil {
		log.Printf("[Worker %s] failed to enqueue due post imports: %v", w.workerID, err)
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
// retention of finished jobs.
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
		}
	}
}

func (w *BackgroundWorker) pruneFinishedJobs(ctx context.Context) {
	pruned, err := jobregistry.PruneFinishedJobs(ctx, w.db, time.Now().UTC())
	if err != nil && ctx.Err() == nil {
		log.Printf("[Worker %s] failed to prune finished jobs: %v\n", w.workerID, err)
	}
	if pruned > 0 {
		log.Printf("[Worker %s] pruned %d finished job(s) past retention\n", w.workerID, pruned)
	}
	runs, err := planningruns.PruneFinished(ctx, w.db, time.Now().UTC())
	if err != nil && ctx.Err() == nil {
		log.Printf("[Worker %s] failed to prune finished planning runs: %v\n", w.workerID, err)
	}
	if runs > 0 {
		log.Printf("[Worker %s] pruned %d finished planning run(s) past retention\n", w.workerID, runs)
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
		log.Printf("[Worker %s] failed to recover stale publication jobs: %v\n", w.workerID, err)
	}
}

// requeueStaleProcessingJobs fences and requeues stale jobs and returns the
// stale publication jobs, which recover through their owner.
func (w *BackgroundWorker) requeueStaleProcessingJobs(ctx context.Context) []string {
	cutoff := time.Now().UTC().Add(-jobregistry.StaleProcessingAge)
	protected, err := providerwrite.New(w.db).MarkStaleJobAttempts(ctx, cutoff)
	if err != nil {
		log.Printf("[Worker %s] failed to fence stale provider writes: %v\n", w.workerID, err)
		return nil
	}
	if protected > 0 {
		log.Printf("[Worker %s] marked %d stale provider write attempt(s) ambiguous before recovery\n", w.workerID, protected)
	}
	if err := w.failAmbiguousStaleJobs(ctx, cutoff); err != nil {
		log.Printf("[Worker %s] failed to fence ambiguous stale jobs: %v\n", w.workerID, err)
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
			log.Printf("[Worker %s] failed to supersede stale %s job: %v\n", w.workerID, jobType, supersedeErr)
			return nil
		}
		if rows, rowsErr := result.RowsAffected(); rowsErr == nil && rows > 0 {
			log.Printf("[Worker %s] superseded %d stale %s job(s)\n", w.workerID, rows, jobType)
		}
	}

	var requeuedPublicationJobIDs []string
	if len(w.laneTypes(jobregistry.TypesByRecovery(jobregistry.RecoveryReconcilePublication))) > 0 {
		requeuedPublicationJobIDs, err = publishrecovery.StaleJobIDs(ctx, w.db, cutoff)
		if err != nil {
			log.Printf("[Worker %s] failed to identify stale publication jobs: %v\n", w.workerID, err)
			return nil
		}
	}

	result, err := scopeToLane(w, w.db.NewUpdate().
		Model((*models.Job)(nil))).
		Set("status = ?", jobStatusPending).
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
		log.Printf("[Worker %s] failed to requeue stale processing jobs: %v\n", w.workerID, err)
		return nil
	}
	rows, err := result.RowsAffected()
	if err == nil && rows > 0 {
		log.Printf("[Worker %s] requeued %d stale processing job(s)\n", w.workerID, rows)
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
			if affected > 0 && definition.Execution == jobregistry.ExecuteRepost && w.reposts != nil {
				w.reposts.MarkAmbiguousWrite(ctx, job.Payload)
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
		RETURNING jobs.*
	`, jobStatusPending, len(w.jobTypes) == 0, bun.List(w.jobTypes), len(w.excludedJobTypes) == 0, bun.List(w.excludedJobTypes), jobStatusProcessing, w.workerID, jobStatusPending).Scan(ctx, job)

	if err != nil {
		if !errors.Is(err, sql.ErrNoRows) {
			log.Printf("[Worker %s] database error polling for jobs: %v\n", w.workerID, err)
		}
		return false
	}

	w.handleLockedJob(ctx, job)
	return true
}

func (w *BackgroundWorker) handleLockedJob(ctx context.Context, job *models.Job) {
	log.Printf("[Worker %s] processing job: %s (Type: %s)\n", w.workerID, job.ID, job.Type)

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
	if definition, ok := jobregistry.Lookup(job.Type); ok && definition.Recurrence > 0 {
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
			log.Printf("[Worker %s] failed to reschedule recurring job %s: %v\n", w.workerID, job.ID, dbErr)
			return
		}
		if rows, rowsErr := result.RowsAffected(); rowsErr != nil {
			log.Printf("[Worker %s] failed to inspect reschedule of recurring job %s: %v\n", w.workerID, job.ID, rowsErr)
		} else if rows == 1 {
			log.Printf("[Worker %s] recurring job %s scheduled for %s\n", w.workerID, job.ID, nextRun.Format(time.RFC3339))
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
		log.Printf("[Worker %s] failed to mark job %s as completed: %v\n", w.workerID, job.ID, dbErr)
		return
	}
	if rows, rowsErr := result.RowsAffected(); rowsErr != nil {
		log.Printf("[Worker %s] failed to inspect completion of job %s: %v\n", w.workerID, job.ID, rowsErr)
	} else if rows == 1 {
		log.Printf("[Worker %s] job %s completed successfully\n", w.workerID, job.ID)
	}
}

// runLeasedJob executes one claimed job under its registered deadline while a
// heartbeat renews its lease. The heartbeat stops at the deadline, so a job
// that outlives it lets its lease expire for recovery. owned is false when the
// attempt must not be finalized: its lease moved to another worker, or it
// ignored cancellation and the lane stopped waiting for it.
func (w *BackgroundWorker) runLeasedJob(ctx context.Context, job *models.Job) (owned bool, processErr error) {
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
			log.Printf("[Worker %s] job %s did not stop within %s of %v; leaving its lease to expire\n",
				w.workerID, job.ID, w.abandonGrace, context.Cause(jobCtx))
			return false, nil
		}
	}
	stopHeartbeat()
	<-heartbeatDone

	switch cause := context.Cause(jobCtx); {
	case errors.Is(cause, errJobLeaseLost):
		log.Printf("[Worker %s] job %s lost its lease; the new owner finalizes it\n", w.workerID, job.ID)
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
	log.Printf("[Worker %s] job %s failed\n", w.workerID, job.ID)
	// Report unexpected failures at the operation boundary, independently
	// of whether the terminal state below persists. Database failures must
	// not silence their own diagnosis.
	w.reportWorkerDiagnostic(job, processErr)
	failure := w.classifyJobFailure(ctx, job, processErr)
	if !failure.preserveAttempts {
		job.Attempts++
	}
	definition, registered := jobregistry.Lookup(job.Type)
	switch {
	case failure.preserveAttempts:
		job.Status = jobStatusPending
		job.RunAt = time.Now().UTC().Add(failure.retryAfter)
	case registered && definition.Recurrence > 0 && failure.retryable && job.Attempts >= job.MaxAttempts:
		job.Status = jobStatusPending
		job.Attempts = 0
		job.RunAt = time.Now().UTC().Add(definition.Recurrence)
	case !failure.retryable || job.Attempts >= job.MaxAttempts:
		job.Status = jobStatusFailed
	default:
		job.Status = jobStatusPending
		jitter := float64((time.Now().UnixNano()%401)-200) / 1000
		backoff := deliveryfailure.RetryDelay(job.Attempts, failure.retryAfter, jitter)
		job.RunAt = time.Now().Add(backoff).UTC()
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
	var projectFailure func(context.Context, bun.IDB) error
	switch {
	case job.Status == jobStatusFailed && job.Type == jobregistry.TypePublicationBuild && w.publicationBuilder != nil:
		projectFailure = func(txCtx context.Context, tx bun.IDB) error {
			return w.publicationBuilder.MarkTerminalJobFailure(txCtx, tx, job.Payload)
		}
	case job.Status == jobStatusFailed && job.Type == jobregistry.TypeRepurposeSuggestions && w.repurposeSuggestions != nil:
		projectFailure = func(txCtx context.Context, tx bun.IDB) error {
			return w.repurposeSuggestions.MarkTerminalJobFailure(txCtx, tx, job.Payload)
		}
	case job.Status == jobStatusFailed && job.Type == jobregistry.TypePlanningRun && w.planningRuns != nil:
		projectFailure = func(txCtx context.Context, tx bun.IDB) error {
			return w.planningRuns.MarkTerminalJobFailure(txCtx, tx, job.Payload)
		}
	case job.Status == jobStatusFailed && job.Type == jobregistry.TypeImageGeneration && w.imageGeneration != nil:
		projectFailure = func(txCtx context.Context, tx bun.IDB) error {
			return w.imageGeneration.MarkTerminalJobFailure(txCtx, tx, job.Payload)
		}
	case job.Status == jobStatusFailed && job.Type == jobregistry.TypePublishPublication && w.terminalPublishMarker != nil:
		projectFailure = func(txCtx context.Context, tx bun.IDB) error {
			return w.terminalPublishMarker.MarkTerminalPublishFailure(txCtx, tx, job.ID, job.Type, job.Payload)
		}
	case job.Status == jobStatusPending && !failure.preserveAttempts && registered && definition.Failure == jobregistry.FailurePublish && w.publisher != nil:
		projectFailure = func(txCtx context.Context, tx bun.IDB) error {
			return w.publisher.UpdateJobRetryAt(txCtx, tx, job.ID, job.Type, job.Payload, job.RunAt)
		}
	}
	if projectFailure != nil {
		dbErr = w.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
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
		log.Printf("[Worker %s] failed to update job %s status: %v\n", w.workerID, job.ID, dbErr)
		return
	}
	if rows == 0 {
		// Another worker owns this job now; its outcome is not ours to report.
		log.Printf("[Worker %s] job %s lease was lost before its failure was recorded\n", w.workerID, job.ID)
		return
	}
	if job.Status == jobStatusFailed {
		w.recordTerminalFailure(ctx, job, processErr, failure)
	}
	w.observeCommittedJobFailure(ctx, job)
}

func (w *BackgroundWorker) observeCommittedJobFailure(ctx context.Context, job *models.Job) {
	if job.Status == jobStatusFailed && job.Type == jobregistry.TypePublicationBuild && w.publicationBuilder != nil {
		w.publicationBuilder.ObserveTerminalJobFailure(ctx, job.Payload)
	}
}

func (w *BackgroundWorker) recordTerminalFailure(ctx context.Context, job *models.Job, processErr error, failure classifiedJobFailure) {
	log.Printf("[Worker %s] job %s failed: %s\n", w.workerID, job.ID, failure.message)
	if w.telemetry == nil {
		return
	}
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
	properties["error_subcode"] = providerFailure.Subcode
	properties["provider_trace_id"] = providerFailure.TraceID
	properties["http_status"] = providerFailure.HTTPStatus
	captureErr := w.telemetry.CaptureException(ctx, telemetry.Exception{
		DistinctID:  "job:" + job.ID,
		WorkspaceID: w.jobErrorWorkspaceID(ctx, job),
		Title:       "OpenPost " + job.Type + " job failed",
		Description: "Durable background processing reached a terminal failure",
		Properties:  properties,
	})
	if captureErr != nil {
		log.Printf("[Worker %s] failed to enqueue terminal job telemetry: %v\n", w.workerID, captureErr)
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
	if job.Type == jobregistry.TypeRepurposeSuggestions {
		return classifyRepurposeFailure(processErr)
	}

	if continuation, ok := classifyJobContinuation(processErr); ok {
		return continuation
	}
	if job.Type == jobregistry.TypePublicationBuild {
		return classifyPublicationBuildFailure(processErr)
	}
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
		result.retryable = false
		result.message = definition.FailureMessage
	case jobregistry.FailureMediaCleanup:
		result.retryable = !jobregistry.IsInvalidPayload(processErr)
	}
	return result
}

func classifyPublicationBuildFailure(processErr error) classifiedJobFailure {
	switch {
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
	if errors.As(processErr, &directed) && (directed.Failure.Code == "provider_submission_pending" || directed.Failure.Code == "tiktok_inbox_delivered") {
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
		log.Printf("[Worker %s] failed to inspect queued %s successor: %v\n", w.workerID, jobType, err)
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
		log.Printf("[Worker %s] stopping job %s: lease renewal budget (%s) elapsed\n", w.workerID, job.ID, budget)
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
				log.Printf("[Worker %s] failed to heartbeat job %s: %v\n", w.workerID, job.ID, err)
				if time.Since(lastRenewed) >= budget {
					log.Printf("[Worker %s] stopping job %s: its lease has not been renewed for %s\n", w.workerID, job.ID, time.Since(lastRenewed).Round(time.Second))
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
	if w.storage == nil {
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
	if err := w.abortMultipartUploads(ctx, cleanup.MultipartUploads, validKey); err != nil {
		return err
	}
	for _, key := range cleanup.Keys {
		if !validKey(key) {
			return fmt.Errorf("storage deletion payload contains an invalid key")
		}
		key = filepath.Clean(key)
		if err := w.storage.Delete(ctx, key); err != nil {
			return fmt.Errorf("delete storage object %q: %w", key, err)
		}
	}
	return nil
}

// abortMultipartUploads releases incomplete storage uploads before their
// object keys are deleted. Storage without multipart uploads has none.
func (w *BackgroundWorker) abortMultipartUploads(ctx context.Context, uploads []jobregistry.StorageMultipartUpload, validKey func(string) bool) error {
	multipart, ok := w.storage.(mediastore.MultipartUploadStorage)
	for _, upload := range uploads {
		if !validKey(upload.Key) || strings.TrimSpace(upload.UploadID) == "" {
			return fmt.Errorf("storage deletion payload contains an invalid multipart upload")
		}
		if !ok {
			continue
		}
		if err := multipart.AbortMultipartUpload(ctx, filepath.Clean(upload.Key), upload.UploadID); err != nil {
			return fmt.Errorf("abort multipart upload for %q: %w", upload.Key, err)
		}
	}
	return nil
}

func (w *BackgroundWorker) handleRefreshTokenJob(ctx context.Context, payload string) error {
	if w.tokens == nil {
		return fmt.Errorf("token refresh is not configured")
	}

	target, err := tokenmanager.ParseRefreshJobPayload(payload)
	if err != nil {
		return err
	}
	if target.GrantID != "" {
		_, err = w.tokens.ForceRefreshGrant(ctx, target.GrantID)
	} else {
		_, err = w.tokens.ForceRefreshAccessToken(ctx, target.AccountID)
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
	return medialifecycle.NewService(w.db, w.storage).Sweep(ctx, cleanupJob.WorkspaceID, time.Now().UTC())
}

func (w *BackgroundWorker) scheduleMediaCleanup(ctx context.Context, workspaceID string) error {
	_, _, err := jobregistry.EnqueueMediaCleanup(ctx, w.db, workspaceID, time.Time{})
	if err != nil {
		log.Printf("Failed to schedule media cleanup for workspace %s: %v", workspaceID, err)
	}
	return err
}

func (w *BackgroundWorker) ensureMediaLifecycleJobs(ctx context.Context) {
	var workspaceIDs []string
	if err := w.db.NewSelect().Model((*models.Workspace)(nil)).Column("id").Scan(ctx, &workspaceIDs); err != nil {
		log.Printf("Failed to list workspaces for media lifecycle scheduling: %v", err)
		return
	}
	for _, workspaceID := range workspaceIDs {
		if err := w.scheduleMediaCleanup(ctx, workspaceID); err != nil {
			log.Printf("Failed to schedule media lifecycle for workspace %s: %v", workspaceID, err)
		}
	}
}

func (w *BackgroundWorker) ensureQueueReminderSweepJob(ctx context.Context) {
	if _, _, err := jobregistry.EnqueueQueueReminderSweep(ctx, w.db, time.Time{}); err != nil {
		log.Printf("Failed to schedule queue reminder sweep: %v", err)
	}
}

func (w *BackgroundWorker) SetWorkflowService(service *workflows.Service) {
	if service == nil {
		delete(w.executors, jobregistry.ExecuteWorkflow)
		return
	}
	w.executors[jobregistry.ExecuteWorkflow] = func(ctx context.Context, job *models.Job) error {
		return service.HandleJob(ctx, job.Type, job.Payload)
	}
}

var (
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
