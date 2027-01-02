package diagnostics

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestARefusedServiceReachesOnlyItsOwnOperator(t *testing.T) {
	var log bytes.Buffer
	standard := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&log, nil)))
	defer slog.SetDefault(standard)

	refuse := func(t *testing.T, own, enabled bool) []Report {
		log.Reset()
		var seen []Report
		server := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
			var report Report
			require.NoError(t, json.NewDecoder(r.Body).Decode(&report))
			seen = append(seen, report)
		}))
		defer server.Close()
		publicURL := "https://post.example.com"
		if own {
			publicURL = server.URL
		}
		now := time.Now()
		reporter := NewReporter(Config{
			Enabled: enabled, ReceiverURL: server.URL + "/ingest", PublicURL: publicURL, DeploymentSecret: testDeploymentSecret,
			InstallationIDFile: filepath.Join(t.TempDir(), "id"), Version: "9.1.0", Now: func() time.Time { return now },
		})
		defer reporter.Close()
		for range 3 {
			reporter.ServiceRefused(ServiceAI)
		}
		reporter.Flush()
		require.Equal(t, 1, bytes.Count(log.Bytes(), []byte("level=ERROR")))
		now = now.Add(time.Hour)
		reporter.ServiceRefused(ServiceAI)
		require.Equal(t, 2, bytes.Count(log.Bytes(), []byte("level=ERROR")), "a refusal that lasts is repeated")
		return seen
	}

	seen := refuse(t, true, true)
	require.Len(t, seen, 1)
	require.Equal(t, "service_refused", seen[0].ErrorCode)
	require.Equal(t, "ai", seen[0].Operation)
	require.Empty(t, refuse(t, false, true), "another installation")
	require.Empty(t, refuse(t, true, false), "reports are switched off")
	DisabledReporter().ServiceRefused(ServiceMail)
}

func TestTheReceiverAlertsAboutItsOwnAccountsOnly(t *testing.T) {
	report := validReport()
	report.Operation, report.ErrorCode, report.HTTPStatus, report.Frames = "mail", CodeServiceRefused, 0, nil
	sample := issueSample(report)
	require.Equal(t, "high", sample.Priority)
	require.NotEqual(t, "resolved", sample.State)
	require.Contains(t, sample.Title, "mail service")

	in := (&alertRecorder{}).receiver()
	require.NoError(t, acceptOwn(t.Context(), in, report))
	require.ErrorContains(t, in.Accept(t.Context(), Submission{Report: report, Body: []byte("{}")}), "only this deployment")
	report.Operation = "post.example.com"
	require.Error(t, acceptOwn(t.Context(), in, report))
}
