package diagnostics

import (
	"crypto/hkdf"
	"crypto/hmac"
	"crypto/sha256"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

type receivedReport struct{ path, proof, body string }

// startupReport sends one report from a deployment at publicURL to a receiver
// and returns every request the server saw.
func startupReport(t *testing.T, publicURL func(receiver string) string, respond http.HandlerFunc) []receivedReport {
	t.Helper()
	var seen []receivedReport
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		seen = append(seen, receivedReport{r.URL.Path, r.Header.Get("X-OpenPost-Diagnostics-Proof"), string(body)})
		respond(w, r)
	}))
	defer server.Close()
	reporter := NewReporter(Config{
		Enabled: true, ReceiverURL: server.URL + "/api/v1/diagnostics/ingest", PublicURL: publicURL(server.URL),
		DeploymentSecret:   "one-secret-every-role-of-a-deployment-has",
		InstallationIDFile: filepath.Join(t.TempDir(), "id"), Version: "9.1.0",
	})
	reporter.ReportStartupFailureSync("db_init", CodeStartupFailed)
	require.NoError(t, reporter.Close())
	return seen
}

func accepted(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) }

func TestReporterProvesReportsToItsOwnDeployment(t *testing.T) {
	t.Parallel()
	seen := startupReport(t, func(receiver string) string { return receiver + "/app" }, accepted)
	require.Len(t, seen, 1)
	parts := strings.Split(seen[0].proof, ".")
	require.Len(t, parts, 3)
	key, err := hkdf.Key(sha256.New, []byte("one-secret-every-role-of-a-deployment-has"), nil, "openpost diagnostics first-party v1", 32)
	require.NoError(t, err)
	mac := hmac.New(sha256.New, key)
	fmt.Fprintf(mac, "v1.%s.%s", parts[1], seen[0].body)
	require.Equal(t, fmt.Sprintf("v1.%s.%x", parts[1], mac.Sum(nil)), seen[0].proof)
}

func TestReporterGivesNoProofToAnotherDeployment(t *testing.T) {
	t.Parallel()
	for name, publicURL := range map[string]func(string) string{
		"another host":   func(string) string { return "https://post.example.com" },
		"another port":   func(receiver string) string { return receiver + "0" },
		"another scheme": func(receiver string) string { return strings.Replace(receiver, "http://", "https://", 1) },
		"no address":     func(string) string { return "" },
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			seen := startupReport(t, publicURL, accepted)
			require.Len(t, seen, 1, "the report itself is still sent")
			require.Empty(t, seen[0].proof)
		})
	}
}

func TestReporterDoesNotFollowARedirectWithAProof(t *testing.T) {
	t.Parallel()
	redirect := func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/elsewhere" {
			accepted(w, r)
			return
		}
		http.Redirect(w, r, "/elsewhere", http.StatusTemporaryRedirect)
	}
	require.Len(t, startupReport(t, func(receiver string) string { return receiver }, redirect), 1)
	require.Len(t, startupReport(t, func(string) string { return "https://post.example.com" }, redirect), 2,
		"without a proof a redirect is followed as before")
}
