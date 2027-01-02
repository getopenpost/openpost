package diagnostics

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func validReport() Report {
	now := time.Now().UTC()
	return Report{
		InstallationID: "0123456789abcdef0123456789abcdef",
		Version:        "1.2.3",
		Revision:       "abc123",
		Surface:        SurfaceBackend,
		Operation:      "/api/v1/publications",
		ErrorCode:      CodeAPI5xx,
		HTTPStatus:     500,
		Frames: []Frame{
			{Module: "openpost/backend/internal/api/routes.go", Function: "api.RegisterHumaRoutes", Line: 42},
		},
		FirstSeen: now,
		LastSeen:  now,
	}
}

func TestValidateReportRejectsUnknownProvider(t *testing.T) {
	report := validReport()
	report.Provider = "geocities"
	if err := ValidateReport(report); err == nil {
		t.Fatal("expected unknown provider to be rejected")
	}
}

func TestValidateReportRejectsSensitiveFrames(t *testing.T) {
	report := validReport()
	report.Frames = []Frame{{Module: "https://selfhost.example.com/app/main.go", Function: "main", Line: 1}}
	if err := ValidateReport(report); err == nil {
		t.Fatal("expected frame with custom domain to be rejected before sanitization")
	}
	report.Frames = []Frame{{Module: "app", Function: "run authorization: Bearer secret", Line: 1}}
	if err := ValidateReport(report); err == nil {
		t.Fatal("expected frame with credential text to be rejected")
	}
}

func TestDedupeWindowSummaryCountsOccurrences(t *testing.T) {
	dedupe := NewDeduplicator()
	current := time.Now().UTC()
	dedupe.now = func() time.Time { return current }

	decision, first := dedupe.Observe(validReport())
	if decision != DedupeSend || first.OccurrenceCount != 1 {
		t.Fatalf("expected first occurrence to send, got decision=%v count=%d", decision, first.OccurrenceCount)
	}
	decision, _ = dedupe.Observe(validReport())
	if decision != DedupeAggregate {
		t.Fatalf("expected repeat to aggregate, got %v", decision)
	}
	current = current.Add(dedupeWindow + time.Second)
	decision, summary := dedupe.Observe(validReport())
	if decision != DedupeWindowSummary {
		t.Fatalf("expected window summary, got %v", decision)
	}
	if summary.OccurrenceCount != 2 {
		t.Fatalf("expected occurrence_count=2, got %d", summary.OccurrenceCount)
	}
}

func TestReporterEnvKillSwitchWins(t *testing.T) {
	reporter := NewReporter(Config{
		Enabled:            true,
		EnvDisabled:        true,
		ReceiverURL:        "http://127.0.0.1:1",
		InstallationIDFile: filepath.Join(t.TempDir(), "id"),
	})
	defer reporter.Close()
	if reporter.Enabled() {
		t.Fatal("environment kill-switch must win over the enabled flag")
	}
}

func TestReporterDoesNotSendWithoutDecision(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()

	// Empty installation file path: the decision cannot be established.
	reporter := NewReporter(Config{Enabled: true, ReceiverURL: server.URL})
	defer reporter.Close()
	if reporter.Enabled() {
		t.Fatal("reporter must not be enabled without installation ID persistence")
	}
	reporter.Report(validReport())
	reporter.ReportStartupFailureSync("db_init")
	reporter.Flush()
	if err := reporter.Close(); err != nil {
		t.Fatalf("close reporter: %v", err)
	}
	if calls.Load() != 0 {
		t.Fatalf("expected no diagnostic egress, got %d calls", calls.Load())
	}
}

func TestSenderSeparatesStatusAndProvider(t *testing.T) {
	d := NewDeduplicator()
	r := validReport()
	otherStatus := r
	otherStatus.HTTPStatus = 503
	otherProvider := otherStatus
	otherProvider.Provider = "instagram"
	for _, report := range []Report{r, otherStatus, otherProvider} {
		if decision, _ := d.Observe(report); decision != DedupeSend {
			t.Fatalf("missed distinct HTTP %d provider %q", report.HTTPStatus, report.Provider)
		}
	}
}

func TestStartupReportsOncePerCauseAndUTCDayAcrossRestarts(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()
	now := time.Date(2026, 12, 31, 23, 59, 0, 0, time.UTC)
	config := Config{Enabled: true, ReceiverURL: server.URL, InstallationIDFile: filepath.Join(t.TempDir(), "id"), Now: func() time.Time { return now }}
	start := func(operation string) {
		reporter := NewReporter(config)
		reporter.ReportStartupFailureSync(operation)
		if err := reporter.Close(); err != nil {
			t.Fatal(err)
		}
	}
	start("db_init.authentication.28P01")
	start("db_migrate.schema_0117.duplicate_value.23505")
	start("db_init.authentication.28P01")
	if calls.Load() != 2 {
		t.Fatalf("got %d reports for two causes on one day", calls.Load())
	}
	now = now.Add(time.Minute)
	start("db_init.authentication.28P01")
	if calls.Load() != 3 {
		t.Fatalf("got %d reports after midnight", calls.Load())
	}
}

func TestStartupReportAllowlistAndOwnerGrouping(t *testing.T) {
	r := validReport()
	r.ErrorCode, r.HTTPStatus = CodeStartupFailed, 0
	for _, operation := range []string{"db_init", "db_migrate", "db_migrate.sqlite_import", "db_migrate.schema_0001.duplicate_table", "db_migrate.incompatible_version", "db_migrate.schema_0117.duplicate_value.23505"} {
		r.Operation = operation
		if err := ValidateReport(r); err != nil {
			t.Fatalf("%s: %v", operation, err)
		}
	}
	duplicate := issueSample(r)
	r.Operation = "db_migrate.schema_0117.permission_denied.42501"
	denied := issueSample(r)
	if duplicate.Title == denied.Title || duplicate.DedupeKey == denied.DedupeKey {
		t.Fatal("owner issues must distinguish duplicate values from denied access")
	}
	for _, operation := range []string{"db_init.private.host", "db_migrate.schema_0001.duplicate_table.SECRE", "db_init.authentication.23505", "db_migrate.schema_name.permission_denied"} {
		r.Operation = operation
		if ValidateReport(r) == nil {
			t.Errorf("accepted startup operation %s", operation)
		}
	}
}
