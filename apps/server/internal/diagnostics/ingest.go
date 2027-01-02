package diagnostics

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/netip"
	"path"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/openpost/backend/internal/discordwebhook"
	"github.com/openpost/backend/internal/netguard"
	"github.com/openpost/backend/internal/services/ownerissues"
	"github.com/openpost/backend/internal/services/ratelimit"
	"github.com/uptrace/bun"
)

const (
	defaultIngestPerMinute              = 30
	defaultIngestPerInstallationPerHour = 60
	defaultForwardConcurrency           = 8
	maxIngestInstallations              = 10_000
	forwardTimeout                      = 8 * time.Second
	discordTitleLimit                   = 256
	discordDescriptionLimit             = 4096
	discordFieldLimit                   = 1024
)

// IngestConfig gates the public cross-instance receiver. The Discord webhook
// URL is a secret: it comes only from the environment and is never logged,
// exposed in API responses, or committed.
type IngestConfig struct {
	DB                *bun.DB
	ReceiverVersion   string
	Enabled           bool
	DiscordWebhookURL string
	// DeploymentSecret is the secret all roles of this deployment share. The
	// receiver stays off without it: it could not tell its own reports apart.
	DeploymentSecret string
	// PerMinute caps accepted first-party reports across installations.
	// PerInstallationPerHour caps them per installation ID, which the proof
	// covers. Zero values select defaults.
	PerMinute              int
	PerInstallationPerHour int
	HTTPClient             *http.Client
	Now                    func() time.Time
}

// unverifiedBudget is everything strangers may send. One network can use only
// a part of it, so it cannot silence the others. It is counted in this process,
// because refusing a flood must not cost a database write per report.
var unverifiedBudget = ratelimit.Budget{Name: "diagnostics-unverified", Total: 30, PerCaller: 6, Window: time.Minute}

// relayedBudget is what people signed in to this deployment may send through
// it. One installation uses at most half, so every web server gets a part.
var relayedBudget = ratelimit.Budget{Name: "diagnostics-relayed", Total: 60, PerCaller: 30, Window: time.Hour}

// Ingester receives reports in three lanes that share no quota. A report that
// this deployment proves it observed is first-party: it opens and reopens issues
// and reaches the maintainer Discord channel. One that it only passed on for a
// signed-in person becomes an issue of its own source and alerts nobody. Any
// other report is unverified and needs several networks. Discord delivery never
// blocks the request. The zero value is disabled.
type Ingester struct {
	mu          sync.Mutex
	config      IngestConfig
	minuteStart time.Time
	minuteCount int
	hourStart   time.Time
	perInstall  map[string]int
	sem         chan struct{}
	client      *http.Client
	now         func() time.Time
	alerts      map[alertKey]*incident
	deployment  deployment
	limiter     *ratelimit.Limiter
}

// NewIngester builds an ingester. A nil or disabled config yields an
// ingester that rejects everything.
func NewIngester(config IngestConfig) *Ingester {
	now := config.Now
	if now == nil {
		now = time.Now
	}
	client := config.HTTPClient
	if client == nil {
		client = netguard.NewFixedHostClient(forwardTimeout, netguard.WithNoRedirects())
	}
	perMinute := config.PerMinute
	if perMinute <= 0 {
		perMinute = defaultIngestPerMinute
	}
	perInstall := config.PerInstallationPerHour
	if perInstall <= 0 {
		perInstall = defaultIngestPerInstallationPerHour
	}
	deployment := newDeployment(config.DeploymentSecret)
	return &Ingester{
		deployment: deployment,
		limiter:    ratelimit.New(),
		config: IngestConfig{
			DB:                     config.DB,
			ReceiverVersion:        config.ReceiverVersion,
			Enabled:                config.Enabled && strings.TrimSpace(config.DiscordWebhookURL) != "" && deployment.known(),
			DiscordWebhookURL:      strings.TrimSpace(config.DiscordWebhookURL),
			PerMinute:              perMinute,
			PerInstallationPerHour: perInstall,
		},
		perInstall: make(map[string]int),
		alerts:     make(map[alertKey]*incident),
		sem:        make(chan struct{}, defaultForwardConcurrency),
		client:     client,
		now:        now,
	}
}

// IngestEnabled reports whether the public receiver accepts reports.
func (in *Ingester) IngestEnabled() bool {
	if in == nil {
		return false
	}
	in.mu.Lock()
	defer in.mu.Unlock()
	return in.config.Enabled
}

var ErrIngestQuota = errors.New("diagnostics quota reached")

// Submission is a report as it arrived.
type Submission struct {
	Report Report
	// Body is the exact request body the report was read from.
	Body []byte
	// Proof is the value of ProofHeader, if any.
	Proof string
	// Client is the sender's address after trusted proxies.
	Client netip.Addr
}

// Accept puts a report in its lane. The proof alone decides which: nothing the
// report says about itself does.
func (in *Ingester) Accept(ctx context.Context, submission Submission) error {
	if !in.IngestEnabled() {
		return ErrIngestQuota
	}
	if err := ValidateReport(submission.Report); err != nil {
		return err
	}
	switch {
	case in.deployment.proves(observed, submission.Proof, submission.Body, in.now()):
		return in.acceptFirstParty(ctx, submission.Report)
	case in.deployment.proves(relayed, submission.Proof, submission.Body, in.now()):
		return in.acceptRelayed(ctx, submission.Report)
	default:
		return in.acceptUnverified(ctx, submission.Report, submission.Client)
	}
}

// acceptRelayed stores what a person's browser reported. One report is enough,
// because browser failures usually start with one person. It stays at normal
// priority and is never announced, because anyone with an account can write one.
func (in *Ingester) acceptRelayed(ctx context.Context, report Report) error {
	if report.Surface != SurfaceBrowser || !slices.Contains(BrowserErrorCodes, report.ErrorCode) {
		return errors.New("only browser failures are passed on")
	}
	if !in.limiter.Spend(ratelimit.Token(report.InstallationID), relayedBudget) {
		return ErrIngestQuota
	}
	if in.config.DB == nil {
		return errors.New("browser reports need a database")
	}
	sample := issueSample(report)
	sample.Source, sample.Priority = "browser", "normal"
	_, err := in.record(ctx, sample, report.InstallationID)
	return err
}

// record stores one window of a report with the proof of this deployment, and
// returns whether the issue needs attention.
func (in *Ingester) record(ctx context.Context, sample ownerissues.Input, installation string) (bool, error) {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	sample.ReceiverVersion = in.config.ReceiverVersion
	attention, err := ownerissues.RecordSample(ctx, in.config.DB, sample, installation, in.now().UTC())
	if err != nil {
		log.Print("diagnostic report storage failed")
	}
	return attention, err
}

// acceptUnverified counts the networks that report a failure. Only the report
// that completes the evidence is announced, once.
func (in *Ingester) acceptUnverified(ctx context.Context, report Report, client netip.Addr) error {
	network := reportingNetwork(client)
	if !in.limiter.Spend(ratelimit.NetworkPrefix(network), unverifiedBudget) {
		return ErrIngestQuota
	}
	if in.config.DB == nil {
		return errors.New("unverified reports need a database")
	}
	now := in.now().UTC()
	day := now.Format(time.DateOnly)
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	announce, err := ownerissues.RecordUnverified(ctx, in.config.DB, issueSample(report), ownerissues.Evidence{
		Network: in.deployment.networkTag(network, day), Day: day, Received: now,
	})
	if err != nil {
		log.Print("unverified diagnostic report storage failed")
		return err
	}
	if announce {
		in.announceUnverified(report)
	}
	return nil
}

// announceUnverified sends one message and never updates it. The daily cap on
// new unverified issues bounds how often this runs, so it takes no delivery
// slot from first-party reports.
func (in *Ingester) announceUnverified(report Report) {
	body, err := formatUnverifiedPayload(report)
	if err != nil {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), forwardTimeout)
		defer cancel()
		if _, err := discordwebhook.WriteMessage(ctx, in.client, in.config.DiscordWebhookURL, "", body); err != nil {
			log.Printf("diagnostics discord delivery failed: %v", err)
		}
	}()
}

// acceptFirstParty applies quotas before storing an anonymized report. Discord
// remains available for alerts if the receiver's database is unavailable.
func (in *Ingester) acceptFirstParty(ctx context.Context, report Report) error {
	if !in.admit(report.InstallationID, in.now().UTC()) {
		return ErrIngestQuota
	}
	if in.config.DB == nil {
		in.forwardAsync(report)
		return nil
	}
	notify, err := in.record(ctx, issueSample(report), report.InstallationID)
	if notify || err != nil {
		in.forwardAsync(report)
	}
	return err
}

// The web app sends the place that failed and up to three callers.
const maxSummaryCallers = 3

var developmentRevision = regexp.MustCompile(`^[a-fA-F0-9]{7,64}$`)

func issueSample(r Report) ownerissues.Input {
	title, _ := diagnosticAdvice(r)
	priority := "normal"
	if r.ErrorCode == CodeStartupFailed || r.ErrorCode == CodeHTTPPanic || r.ErrorCode == CodeWorkerPanic {
		priority = "high"
	}
	operation := r.Operation
	if containsSensitiveString(operation) {
		operation = ""
	}
	if (r.Version == "dev" || r.Version == "") && developmentRevision.MatchString(r.Revision) {
		r.Version = "dev+" + r.Revision[:min(12, len(r.Revision))]
	}
	if containsSensitiveString(r.Version) {
		r.Version = ""
	}
	summary := strings.Join(strings.Fields(strings.Join([]string{r.Surface, r.HTTPMethod, operation, r.Provider, r.ErrorKind}, " ")), " ")
	summary += browserContext(r)
	key := fmt.Sprintf("%x", sha256.Sum256([]byte(strings.Join([]string{r.Surface, r.HTTPMethod, r.Operation, r.ErrorCode, r.ErrorKind, r.Provider}, "|"))))
	sample := ownerissues.Input{Source: "diagnostic", DedupeKey: key, Title: title, Summary: summary,
		Category: r.ErrorCode, Priority: priority, Version: r.Version, Occurrences: r.OccurrenceCount, FirstSeen: r.FirstSeen, LastSeen: r.LastSeen}
	if r.HTTPStatus > 0 {
		sample.LegacyDedupeKey = key
		sample.DedupeKey = fmt.Sprintf("%s/%d", key, r.HTTPStatus)
		sample.Summary = fmt.Sprintf("%s · HTTP %d", summary, r.HTTPStatus)
	}
	if _, expected := ExpectedFailureCodes[r.ErrorCode]; expected || incompatibleDatabase(r) {
		sample.Priority = "low"
		sample.State = "resolved"
	}
	return sample
}

// browserContext says which page a browser failure happened on and what called
// the code that failed. Neither decides which issue a report belongs to, so
// reports without them join the same one.
func browserContext(r Report) string {
	if r.Surface != SurfaceBrowser {
		return ""
	}
	var context strings.Builder
	if r.Route != "" && !containsSensitiveString(r.Route) {
		context.WriteString(" · on " + r.Route)
	}
	callers := make([]string, 0, maxSummaryCallers)
	for _, frame := range r.Frames[min(1, len(r.Frames)):] {
		if len(callers) == maxSummaryCallers {
			break
		}
		caller := fmt.Sprintf("%s:%d", path.Base(frame.Module), frame.Line)
		if frame.Column > 0 {
			caller += fmt.Sprintf(":%d", frame.Column)
		}
		callers = append(callers, caller)
	}
	if len(callers) > 0 {
		context.WriteString(" · called from " + strings.Join(callers, ", "))
	}
	return context.String()
}

// admit applies the first-party quotas.
func (in *Ingester) admit(installation string, now time.Time) bool {
	in.mu.Lock()
	defer in.mu.Unlock()
	if !in.config.Enabled {
		return false
	}
	if now.Sub(in.minuteStart) >= time.Minute {
		in.minuteStart = now.Truncate(time.Minute)
		in.minuteCount = 0
	}
	if in.minuteCount >= in.config.PerMinute {
		return false
	}
	if now.Sub(in.hourStart) >= time.Hour {
		in.hourStart = now.Truncate(time.Hour)
		clear(in.perInstall)
	}
	if in.perInstall[installation] >= in.config.PerInstallationPerHour {
		return false
	}
	if len(in.perInstall) >= maxIngestInstallations {
		if _, known := in.perInstall[installation]; !known {
			return false
		}
	}
	in.minuteCount++
	in.perInstall[installation]++
	return true
}

// Keep the receipt on the receiver. An installation may be restarting
// before its local deduplicator or database is available.
type alertKey struct {
	DedupeKey
	installation, revision, database, storage string
	origin                                    Frame
}

type incident struct {
	report                  Report
	messageID               string
	lastReceived, nextWrite time.Time
	sampleStart             time.Time
	sampleCount             int
	dirty, sending          bool
}

const (
	incidentQuietPeriod = time.Hour
	updateInterval      = 10 * time.Minute
	// More than one hour of distinct signatures at the default global limit.
	maxIncidents = 2048
)

// forwardAsync runs after quota admission. Discord delivery is best effort,
// with one in-flight write per incident and a bounded number across all keys.
func (in *Ingester) forwardAsync(report Report) {
	if in == nil {
		return
	}
	key := alertKey{
		DedupeKey:    dedupeKeyFor(report),
		installation: report.InstallationID, revision: report.Revision,
		database: report.DBDriver, storage: report.StorageDriver,
	}
	if len(report.Frames) > 0 {
		key.origin = report.Frames[0]
	}
	in.mu.Lock()
	defer in.mu.Unlock()
	if !in.config.Enabled {
		return
	}
	now := in.now()
	a := in.alerts[key]
	if a == nil || (!a.sending && now.Sub(a.lastReceived) >= incidentQuietPeriod) {
		if a == nil && len(in.alerts) >= maxIncidents {
			return
		}
		if len(in.alerts) == 0 {
			time.AfterFunc(time.Minute, in.sweep)
		}
		a = &incident{report: report}
		a.report.OccurrenceCount = 0
		in.alerts[key] = a
	}
	a.add(report, now)
	in.writeLocked(a, now)
}

func (a *incident) add(r Report, now time.Time) {
	// Sender samples and the final summary for one window are cumulative.
	// Startup reports have no window and each represents one occurrence.
	n := max(1, r.OccurrenceCount)
	if r.OccurrenceCount > 1 && !r.FirstSeen.IsZero() && r.FirstSeen.Equal(a.sampleStart) {
		n = max(0, r.OccurrenceCount-a.sampleCount)
		a.sampleCount = max(a.sampleCount, r.OccurrenceCount)
	} else {
		a.sampleStart, a.sampleCount = r.FirstSeen, n
	}
	a.report.OccurrenceCount += min(n, maxOccurrences-a.report.OccurrenceCount)
	if !r.FirstSeen.IsZero() && (a.report.FirstSeen.IsZero() || r.FirstSeen.Before(a.report.FirstSeen)) {
		a.report.FirstSeen = r.FirstSeen
	}
	if r.LastSeen.After(a.report.LastSeen) {
		a.report.LastSeen = r.LastSeen
	}
	a.lastReceived = now
	a.dirty = a.dirty || n > 0
}

// A single timer flushes trailing updates even when a crash loop stops.
// Expire by receipt time, never by a timestamp supplied by the sender.
func (in *Ingester) sweep() {
	in.mu.Lock()
	defer in.mu.Unlock()
	now := in.now()
	for k, a := range in.alerts {
		if !a.sending && now.Sub(a.lastReceived) >= incidentQuietPeriod {
			delete(in.alerts, k)
			continue
		}
		in.writeLocked(a, now)
	}
	if len(in.alerts) > 0 {
		time.AfterFunc(time.Minute, in.sweep)
	}
}

func (in *Ingester) writeLocked(a *incident, now time.Time) {
	if !a.dirty || a.sending || now.Before(a.nextWrite) {
		return
	}
	select {
	case in.sem <- struct{}{}:
	default:
		return
	}
	a.sending, a.dirty = true, false
	a.nextWrite = now.Add(updateInterval)
	report, id := a.report, a.messageID
	go func() {
		defer func() { <-in.sem }()
		ctx, cancel := context.WithTimeout(context.Background(), forwardTimeout)
		defer cancel()
		messageID, err := postDiscordReport(ctx, in.client, in.config.DiscordWebhookURL, id, report)
		in.mu.Lock()
		defer in.mu.Unlock()
		a.sending = false
		if err != nil {
			log.Printf("diagnostics discord delivery failed: %v", err)
			a.dirty = true
			return
		}
		a.messageID = messageID
	}()
}

func postDiscordReport(ctx context.Context, client *http.Client, webhookURL, id string, report Report) (string, error) {
	body, err := formatDiscordPayload(report, id == "")
	if err != nil {
		return "", err
	}
	return discordwebhook.WriteMessage(ctx, client, webhookURL, id, body)
}

type discordDiagnosticsPayload struct {
	Username string                    `json:"username,omitempty"`
	Embeds   []discordDiagnosticsEmbed `json:"embeds"`
}

type discordDiagnosticsEmbed struct {
	Title       string                         `json:"title"`
	Description string                         `json:"description"`
	Fields      []discordDiagnosticsEmbedField `json:"fields,omitempty"`
}

type discordDiagnosticsEmbedField struct {
	Name   string `json:"name"`
	Value  string `json:"value"`
	Inline bool   `json:"inline,omitempty"`
}

// formatDiscordPayload renders one accepted report as a Discord webhook
// payload. It is pure and bounded: every string is truncated to Discord's
// limits, and only allowlisted report fields are rendered.
func formatDiscordPayload(report Report, create bool) ([]byte, error) {
	title, advice := diagnosticAdvice(report)
	description := "One installation reported this failure. " + advice
	if !report.FirstSeen.IsZero() && !report.LastSeen.IsZero() {
		description += fmt.Sprintf("\nFirst seen <t:%d:f> · Last seen <t:%d:R>", report.FirstSeen.Unix(), report.LastSeen.Unix())
	}
	payload := discordDiagnosticsPayload{
		Embeds: []discordDiagnosticsEmbed{{
			Title:       clip(title, discordTitleLimit),
			Description: clip(description, discordDescriptionLimit),
			Fields: slices.Concat(
				[]discordDiagnosticsEmbedField{{Name: "Occurrences", Value: fmt.Sprint(max(report.OccurrenceCount, 1)), Inline: true}},
				diagnosticFields(report),
				[]discordDiagnosticsEmbedField{{Name: "Installation", Value: clip(report.InstallationID, discordFieldLimit), Inline: true}},
			),
		}},
	}
	if create {
		payload.Username = "OpenPost diagnostics"
	}
	return json.Marshal(payload)
}

// formatUnverifiedPayload leaves out what an unknown sender claims about
// itself: its installation, its count and its times.
func formatUnverifiedPayload(report Report) ([]byte, error) {
	title, advice := diagnosticAdvice(report)
	return json.Marshal(discordDiagnosticsPayload{
		Username: "OpenPost diagnostics",
		Embeds: []discordDiagnosticsEmbed{{
			Title: clip("Unverified: "+title, discordTitleLimit),
			Description: clip(fmt.Sprintf("%d separate networks reported this failure. OpenPost can't confirm who sent the reports. ",
				ownerissues.UnverifiedNetworks)+advice, discordDescriptionLimit),
			Fields: diagnosticFields(report),
		}},
	})
}

func diagnosticFields(report Report) []discordDiagnosticsEmbedField {
	fields := []discordDiagnosticsEmbedField{
		{Name: "Operation", Value: clip(report.Operation, discordFieldLimit), Inline: true},
		{Name: "Error code", Value: report.ErrorCode, Inline: true},
		{Name: "Surface", Value: report.Surface, Inline: true},
	}
	if report.ErrorKind != "" {
		fields = append(fields, discordDiagnosticsEmbedField{Name: "Error kind", Value: clip(report.ErrorKind, discordFieldLimit), Inline: true})
	}
	if report.HTTPMethod != "" {
		fields = append(fields, discordDiagnosticsEmbedField{Name: "HTTP method", Value: clip(report.HTTPMethod, discordFieldLimit), Inline: true})
	}
	build := strings.TrimSpace(strings.TrimSpace(report.Version) + " " + strings.TrimSpace(report.Revision))
	if build == "" {
		build = "unknown build"
	}
	fields = append(fields, discordDiagnosticsEmbedField{Name: "Build", Value: clip(build, discordFieldLimit), Inline: true})
	if report.Provider != "" {
		fields = append(fields, discordDiagnosticsEmbedField{Name: "Provider", Value: clip(report.Provider, discordFieldLimit), Inline: true})
	}
	if report.HTTPStatus != 0 {
		fields = append(fields, discordDiagnosticsEmbedField{Name: "HTTP status", Value: fmt.Sprintf("%d", report.HTTPStatus), Inline: true})
	}
	if report.RetryCount != 0 || report.AttemptCount != 0 {
		fields = append(fields, discordDiagnosticsEmbedField{
			Name: "Retries", Value: fmt.Sprintf("retry %d / attempt %d", report.RetryCount, report.AttemptCount), Inline: true,
		})
	}
	if report.DBDriver != "" || report.StorageDriver != "" {
		fields = append(fields, discordDiagnosticsEmbedField{
			Name: "Drivers", Value: clip("db "+report.DBDriver+" / storage "+report.StorageDriver, discordFieldLimit), Inline: true,
		})
	}
	if len(report.Frames) > 0 {
		var frames strings.Builder
		for i, frame := range report.Frames {
			if i > 0 {
				frames.WriteString("\n")
			}
			fmt.Fprintf(&frames, "%s %s:%d", frame.Function, frame.Module, frame.Line)
			if frame.Column > 0 {
				fmt.Fprintf(&frames, ":%d", frame.Column)
			}
			if frames.Len() > discordFieldLimit-32 {
				frames.WriteString("\n…")
				break
			}
		}
		const codeFenceCharacters = len("```\n\n```")
		fields = append(fields, discordDiagnosticsEmbedField{
			Name: "Frames", Value: "```\n" + clip(frames.String(), discordFieldLimit-codeFenceCharacters) + "\n```",
		})
	}
	return fields
}

// Reports do not identify their operator or prove an outage on Hosted.
// Titles use known operations only. Never echo an untrusted route into an alert.
var requestNames = map[string]string{
	"/api/v1/webhooks/telegram":                     "Telegram webhook",
	"/api/v1/accounts/zernio/connect":               "Zernio sign-in",
	"/api/v1/accounts/zernio/complete":              "Zernio sign-in confirmation",
	"/api/v1/accounts/:account_id/refresh-metadata": "Account profile refresh",
	"/api/v1/media/:id/alt-text/generate":           "Alt text generation",
	"/api/v1/ready":                                 "Readiness check",
	"/api/v1/inbox/changes":                         "Inbox updates",
	"/api/v1/capabilities/resolve":                  "Destination checks",
}

func incompatibleDatabase(report Report) bool {
	return report.ErrorCode == CodeStartupFailed && (report.Operation == "db_migrate.incompatible_version" || report.Operation == "db_migrate.legacy_version")
}

func diagnosticAdvice(report Report) (string, string) {
	if incompatibleDatabase(report) {
		if report.Operation == "db_migrate.legacy_version" {
			return "The database needs a v7 upgrade first", "Back up the database and follow the v7 upgrade steps before importing."
		}
		return "The database needs a matching OpenPost build", "Use the build that last migrated this database or a compatible newer release."
	}
	if name := requestNames[report.Operation]; name != "" && report.ErrorCode == CodeAPI5xx && report.HTTPStatus >= 500 {
		_, advice := adviceForCode(report.ErrorCode)
		return fmt.Sprintf("%s returned HTTP %d", name, report.HTTPStatus), advice
	}
	if report.ErrorCode == CodeWorkerFailed && report.Operation == "publication_build.review_rejected" {
		return "A draft failed its final review", "Check the build details before retrying."
	}
	if report.ErrorCode == CodeStartupFailed && (report.Operation == "db_migrate" || strings.HasPrefix(report.Operation, "db_migrate.")) {
		return "A database upgrade blocked startup", "Check the reported version for migration or import bugs. The exact error is in the installation’s startup logs."
	}
	if report.ErrorCode == CodeStartupFailed && report.Operation == "db_init" {
		return "OpenPost couldn’t initialize its database", "The operator should check the database connection and startup logs."
	}
	if report.ErrorCode == CodePublishFailed && strings.Contains(report.Operation, "webhook") {
		return "A webhook job failed", "Check the event outcome before replaying it."
	}
	return adviceForCode(report.ErrorCode)
}

func adviceForCode(code string) (string, string) {
	switch code {
	case CodeStartupFailed:
		return "OpenPost couldn’t start", "Check startup logs for the reported build."
	case CodeAPI5xx, CodeHTTPStreamFailed:
		return "A server request failed", "Check the route and status. Look for the same failure on the current release."
	case CodeHTTPPanic, CodeWorkerPanic:
		return "OpenPost hit an unexpected error", "Use the stack frames below to find the failing code in this build."
	case CodePublishFailed:
		return "A delivery job failed", "Check the destination before retrying to avoid duplicate delivery."
	case CodeMediaFailed, CodeExportFailed:
		return "Media processing failed", "Check the operation and file format on the reported build."
	case CodeBrowserUncaught, CodeBrowserUnhandledRejection:
		return "The web app hit an unexpected error", "Check the browser stack and try the same action on the current release."
	case CodeProviderAuthExpired:
		return "An account needs to reconnect", "The account owner can reconnect it. Investigate if many installations report this for the same provider."
	case CodeProviderRateLimited:
		return "A provider limited requests", "Check the provider’s limits if this keeps happening."
	case CodeProviderOutage:
		return "A provider request failed", "Check the provider’s status and network connectivity if it persists."
	default:
		return "A background job failed", "Check the operation and worker logs on the reported build."
	}
}

func clip(value string, limit int) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return "—"
	}
	runes := []rune(value)
	if len(runes) > limit {
		return string(runes[:limit-1]) + "…"
	}
	return value
}
