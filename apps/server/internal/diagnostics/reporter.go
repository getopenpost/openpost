package diagnostics

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/openpost/backend/internal/netguard"
)

// Sender limits keep diagnostic delivery independent of application health:
// bounded memory, short timeouts, backoff, and no reliance on the
// application database.
const (
	defaultQueueSize          = 256
	defaultSendsPerHour       = 120
	relayQueueSize            = 64
	relaySendsPerHour         = 30
	defaultSendTimeout        = 5 * time.Second
	defaultStartupSendTimeout = 2 * time.Second
	maxReportBodyBytes        = 64 << 10
	summaryTickInterval       = time.Minute
)

// Config is the complete diagnostics contract. Reporting is enabled by
// default and delivers to the official OpenPost receiver unless the
// operator overrides the receiver or disables reporting. The
// OPENPOST_DIAGNOSTICS_ENABLED=false environment value is a hard
// kill-switch that wins over every other setting.
type Config struct {
	// Enabled is the operator's opt-in. The OPENPOST_DIAGNOSTICS_ENABLED=false
	// environment value is a hard kill-switch that wins over every other
	// setting.
	Enabled bool
	// EnvDisabled is true when the environment explicitly disables reporting
	// (OPENPOST_DIAGNOSTICS_ENABLED=false). It wins over Enabled.
	EnvDisabled bool
	// ReceiverURL is the diagnostics receiver endpoint. It defaults to the
	// official OpenPost receiver; empty means disabled: reports are
	// validated and dropped, never sent.
	ReceiverURL string
	// PublicURL is this deployment's own address. When the receiver is at the
	// same origin, reports carry a proof made with DeploymentSecret. No other
	// receiver gets one.
	PublicURL        string
	DeploymentSecret string
	// InstallationIDFile persists the random installation ID without the
	// application database. Empty means the reporting decision is unknown
	// and nothing is sent.
	InstallationIDFile string
	Version            string
	Revision           string
	DBDriver           string
	StorageDriver      string
	// QueueSize bounds in-memory reports; SendsPerHour caps delivery. Both are
	// for what the server observes itself. Zero values select defaults.
	QueueSize    int
	SendsPerHour int
	Now          func() time.Time
}

// Status is the browser-safe surface: whether the browser may report
// through its own instance, plus the build it runs against. It carries no
// receiver URL, tokens, or installation identifiers. The type name is
// unique across the API so Huma schema registration cannot collide.
type Status struct {
	Enabled  bool   `json:"enabled"`
	Version  string `json:"version"`
	Revision string `json:"revision"`
}

// lane is a queue with an allowance of its own.
type lane struct {
	origin      origin
	dedupe      *Deduplicator
	queue       []Report
	size        int
	perHour     int
	sent        int
	windowStart time.Time
}

func newLane(origin origin, size, perHour int) *lane {
	return &lane{origin: origin, dedupe: NewDeduplicator(), size: size, perHour: perHour}
}

// push adds a report, or drops it when the lane is full.
func (l *lane) push(report Report) {
	if len(l.queue) < l.size {
		l.queue = append(l.queue, report)
	}
}

// pop takes the next report if the hour still has room for it.
func (l *lane) pop(now time.Time) (Report, bool) {
	if now.Sub(l.windowStart) >= time.Hour {
		l.windowStart, l.sent = now.Truncate(time.Hour), 0
	}
	if len(l.queue) == 0 || l.sent >= l.perHour {
		return Report{}, false
	}
	next := l.queue[0]
	l.queue = l.queue[1:]
	l.sent++
	return next, true
}

// Reporter collects, deduplicates, and delivers diagnostic reports without
// blocking application work. The zero value is a disabled no-op reporter.
type Reporter struct {
	mu             sync.Mutex
	config         Config
	installationID string
	decided        bool
	// What people report never takes room from what the server sees itself.
	observed *lane
	relayed  *lane
	stop     chan struct{}
	stopped  chan struct{}
	client   *http.Client
	now      func() time.Time
	// deployment is known only when this deployment runs the receiver.
	deployment deployment
	// refused is when each service was last reported by ServiceRefused.
	refused map[Service]time.Time
}

// NewReporter resolves the reporting decision from env-level configuration
// only, so it can be constructed before the application database exists.
// When the decision cannot be established (no installation ID persistence),
// the reporter is disabled and Report is a no-op.
func NewReporter(config Config) *Reporter {
	now := config.Now
	if now == nil {
		now = time.Now
	}
	queueSize := config.QueueSize
	if queueSize <= 0 {
		queueSize = defaultQueueSize
	}
	sendsPerHour := config.SendsPerHour
	if sendsPerHour <= 0 {
		sendsPerHour = defaultSendsPerHour
	}
	reporter := &Reporter{
		config:   config,
		observed: newLane(observed, queueSize, sendsPerHour),
		relayed:  newLane(relayed, relayQueueSize, relaySendsPerHour),
		stop:     make(chan struct{}),
		stopped:  make(chan struct{}),
		client:   newReportClient(),
		now:      now,
	}
	if sameOrigin(config.ReceiverURL, config.PublicURL) {
		reporter.deployment = newDeployment(config.DeploymentSecret)
	}
	reporter.decide()
	go reporter.run()
	return reporter
}

// newReportClient never follows a redirect: a report may carry the proof of its
// own deployment, which is meant for the receiver's address only.
func newReportClient() *http.Client {
	return netguard.NewFixedHostClient(defaultSendTimeout, netguard.WithNoRedirects())
}

// DisabledReporter returns a reporter that never sends. Use it when the
// diagnostics subsystem itself cannot be constructed.
func DisabledReporter() *Reporter {
	reporter := &Reporter{
		stop:    make(chan struct{}),
		stopped: make(chan struct{}),
		now:     time.Now,
		client:  newReportClient(),
	}
	close(reporter.stopped)
	return reporter
}

// decide turns reporting on when configuration allows it and an installation
// ID is persisted. Without one (for example, before storage is available) the
// decision cannot be established and the reporter stays off.
func (r *Reporter) decide() {
	if r.config.EnvDisabled || !r.config.Enabled || strings.TrimSpace(r.config.ReceiverURL) == "" {
		return
	}
	id, err := LoadOrCreateInstallationID(r.config.InstallationIDFile)
	if err != nil {
		return
	}
	r.decided = true
	r.installationID = id
}

// Enabled reports whether collection currently results in delivery.
func (r *Reporter) Enabled() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.decided
}

// PublicConfig exposes the browser-safe reporting switch.
func (r *Reporter) PublicConfig() Status {
	r.mu.Lock()
	defer r.mu.Unlock()
	return Status{
		Enabled:  r.decided,
		Version:  r.config.Version,
		Revision: r.config.Revision,
	}
}

// Report collects one failure this server observed. It sanitizes, validates, deduplicates and
// enqueues without blocking; a full queue drops the incoming report. It is
// safe to call when disabled.
func (r *Reporter) Report(report Report) { r.collect(r.observed, report) }

// Relay passes on what a signed-in person's browser reported. It works like
// Report with a queue and an hourly allowance of its own, and the receiver
// learns that the server did not observe the failure itself.
func (r *Reporter) Relay(report Report) { r.collect(r.relayed, report) }

func (r *Reporter) collect(lane *lane, report Report) {
	now := r.now().UTC()
	r.mu.Lock()
	if !r.decided {
		r.mu.Unlock()
		return
	}
	report.InstallationID = r.installationID
	report.Version = r.config.Version
	report.Revision = r.config.Revision
	if report.DBDriver == "" {
		report.DBDriver = r.config.DBDriver
	}
	if report.StorageDriver == "" {
		report.StorageDriver = r.config.StorageDriver
	}
	if report.FirstSeen.IsZero() {
		report.FirstSeen = now
	}
	if report.LastSeen.IsZero() || report.LastSeen.Before(report.FirstSeen) {
		report.LastSeen = now
	}
	SanitizeReport(&report)
	if err := ValidateReport(report); err != nil {
		r.mu.Unlock()
		log.Printf("diagnostics report rejected: %v", err)
		return
	}
	if decision, deliverable := lane.dedupe.Observe(report); decision != DedupeAggregate {
		lane.push(deliverable)
	}
	r.mu.Unlock()
}

// ReportStartupFailureSync is the early reporting boundary for failures that
// happen before the application database exists (database initialization,
// migrations). It performs one best-effort synchronous POST with a short
// timeout and never panics, logs credentials, or blocks shutdown for long.
// SIGKILL and abrupt shutdowns cannot be caught, so delivery is best-effort.
func (r *Reporter) ReportStartupFailureSync(operation string) {
	r.mu.Lock()
	decided := r.decided
	installationID := r.installationID
	config := r.config
	r.mu.Unlock()
	if !decided {
		return
	}
	report := Report{
		InstallationID: installationID,
		Version:        config.Version,
		Revision:       config.Revision,
		Surface:        SurfaceBackend,
		Operation:      operation,
		ErrorCode:      CodeStartupFailed,
		DBDriver:       config.DBDriver,
		StorageDriver:  config.StorageDriver,
		FirstSeen:      r.now().UTC(),
		LastSeen:       r.now().UTC(),
	}
	SanitizeReport(&report)
	if err := ValidateReport(report); err != nil {
		return
	}
	if !claimStartupReport(config.InstallationIDFile, report.Operation, report.FirstSeen) {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), defaultStartupSendTimeout)
	defer cancel()
	_ = r.postReport(ctx, strings.TrimRight(config.ReceiverURL, "/"), observed, report)
}

// Claim before sending so concurrent containers and even failed deliveries
// get one attempt per UTC day. The installation ID already needs persistent
// storage. An unwritable directory must not turn a restart loop into a flood.
func claimStartupReport(identity, operation string, now time.Time) bool {
	dir := strings.TrimSpace(identity) + ".startup"
	if err := os.MkdirAll(dir, 0700); err != nil {
		return false
	}
	day := now.Format(time.DateOnly)
	marker, err := os.OpenFile(filepath.Join(dir, day+"."+operation), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return false
	}
	_ = marker.Close()
	entries, _ := os.ReadDir(dir)
	for _, entry := range entries {
		date, cause, _ := strings.Cut(entry.Name(), ".")
		if _, err := time.Parse(time.DateOnly, date); err != nil || date >= day || !entry.Type().IsRegular() {
			continue
		}
		if _, _, ok := StartupAdvice(cause); ok {
			_ = os.Remove(filepath.Join(dir, entry.Name()))
		}
	}
	return true
}

// Flush delivers pending reports synchronously with the normal per-report
// timeouts, stopping at the hourly cap or a ten-second budget. It exists so
// tests can assert delivery deterministically and shutdown can make a
// best-effort attempt; leftovers are dropped rather than retried.
func (r *Reporter) Flush() {
	r.sendPending(r.now().Add(10*time.Second), false)
}

// Close stops the background sender and drops pending reports.
func (r *Reporter) Close() error {
	r.mu.Lock()
	select {
	case <-r.stop:
		r.mu.Unlock()
		return nil
	default:
		close(r.stop)
	}
	r.mu.Unlock()
	<-r.stopped
	return nil
}

func (r *Reporter) run() {
	defer close(r.stopped)
	ticker := time.NewTicker(summaryTickInterval)
	defer ticker.Stop()
	for {
		select {
		case <-r.stop:
			return
		case <-ticker.C:
			r.enqueueSummaries()
			r.flush()
		}
	}
}

func (r *Reporter) enqueueSummaries() {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.decided {
		return
	}
	for _, lane := range []*lane{r.observed, r.relayed} {
		for _, summary := range lane.dedupe.PendingSummaries() {
			summary.InstallationID = r.installationID
			summary.Version = r.config.Version
			summary.Revision = r.config.Revision
			if err := ValidateReport(summary); err == nil {
				lane.push(summary)
			}
		}
	}
}

func (r *Reporter) flush() {
	r.sendPending(time.Time{}, true)
}

func (r *Reporter) sendPending(deadline time.Time, backoff bool) {
	for {
		next, origin, ok := r.dequeueForSend(deadline)
		if !ok {
			return
		}
		ctx, cancel := context.WithTimeout(context.Background(), defaultSendTimeout)
		err := r.postReport(ctx, strings.TrimRight(r.config.ReceiverURL, "/"), origin, next)
		cancel()
		if err == nil {
			continue
		}
		log.Printf("diagnostics delivery failed: %v", err)
		if backoff && !r.waitForRetryBackoff() {
			return
		}
	}
}

// dequeueForSend takes what the server observed first.
func (r *Reporter) dequeueForSend(deadline time.Time) (Report, origin, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	now := r.now().UTC()
	if !r.decided || (!deadline.IsZero() && now.After(deadline)) {
		return Report{}, origin{}, false
	}
	for _, lane := range []*lane{r.observed, r.relayed} {
		if next, ok := lane.pop(now); ok {
			return next, lane.origin, true
		}
	}
	return Report{}, origin{}, false
}

func (r *Reporter) waitForRetryBackoff() bool {
	timer := time.NewTimer(time.Second)
	defer timer.Stop()
	select {
	case <-r.stop:
		return false
	case <-timer.C:
		return true
	}
}

// postReport delivers one envelope to the OpenPost-owned diagnostics
// receiver. Only the diagnostic envelope crosses the boundary: never the
// browser's cookies, authorization headers, referrer, or client IP.
//
// A receiver treats every report as untrusted unless it carries the proof of
// its own deployment; the installation ID is a counting aid, never identity.
func (r *Reporter) postReport(ctx context.Context, receiver string, origin origin, report Report) error {
	body, err := json.Marshal(report)
	if err != nil {
		return fmt.Errorf("encode diagnostics report: %w", err)
	}
	if len(body) > maxReportBodyBytes {
		return fmt.Errorf("diagnostics report exceeds %d bytes", maxReportBodyBytes)
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, receiver, bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("build diagnostics request: %w", netguard.SanitizeError(err))
	}
	request.Header.Set("Content-Type", "application/json")
	if r.deployment.known() {
		request.Header.Set(ProofHeader, r.deployment.prove(origin, body, r.now()))
	}
	response, err := r.client.Do(request)
	if err != nil {
		return fmt.Errorf("deliver diagnostics report: %w", netguard.SanitizeError(err))
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return fmt.Errorf("diagnostics receiver returned %d", response.StatusCode)
	}
	return nil
}

// DefaultInstallationIDFile returns the default state-file path for the
// installation ID, honoring OPENPOST_DIAGNOSTICS_STATE_FILE first.
func DefaultInstallationIDFile() string {
	if override := strings.TrimSpace(os.Getenv("OPENPOST_DIAGNOSTICS_STATE_FILE")); override != "" {
		return override
	}
	if dir, err := os.UserCacheDir(); err == nil && dir != "" {
		return dir + "/openpost/diagnostics-installation-id"
	}
	return "/var/lib/openpost/diagnostics-installation-id"
}
