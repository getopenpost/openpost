package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/diagnostics"
	"github.com/stretchr/testify/require"
)

// everyoneAuthenticator signs in whoever the bearer token names.
type everyoneAuthenticator struct{}

func (everyoneAuthenticator) AuthenticateBearer(_ context.Context, token string) (*middleware.Principal, error) {
	return &middleware.Principal{UserID: token, Email: token + "@example.test"}, nil
}

// relayTestServer is one deployment that runs the receiver: people report to it
// and it reports to itself.
type relayTestServer struct {
	*ingestTestServer
	reporter *diagnostics.Reporter
}

func newRelayTestServer(t *testing.T) *relayTestServer {
	t.Helper()
	s := newIngestTestServer(t)
	s.now = time.Now().UTC()
	server := httptest.NewServer(s.echo)
	t.Cleanup(server.Close)
	reporter := diagnostics.NewReporter(diagnostics.Config{
		Enabled: true, ReceiverURL: server.URL + "/api/v1/diagnostics/ingest", PublicURL: server.URL,
		DeploymentSecret: ingestTestSecret, InstallationIDFile: filepath.Join(t.TempDir(), "id"), Version: "9.1.0",
	})
	t.Cleanup(func() { _ = reporter.Close() })
	config := huma.DefaultConfig("Test", "1.0.0")
	config.OpenAPIPath, config.DocsPath = "", ""
	NewDiagnosticsHandler(reporter, everyoneAuthenticator{}).RegisterRoutes(humaecho.NewV4WithGroup(s.echo, s.echo.Group("/api/v1"), config))
	return &relayTestServer{s, reporter}
}

// fromBrowser is what a signed-in person's browser, or anything else with their
// session, sends to the deployment.
func (s *relayTestServer) fromBrowser(person, code, operation string) int {
	s.t.Helper()
	return s.fromBrowserWith(person, code, operation, nil)
}

func (s *relayTestServer) fromBrowserWith(person, code, operation string, more map[string]any) int {
	s.t.Helper()
	fields := map[string]any{"surface": "browser", "error_code": code, "operation": operation, "error_kind": "type_error"}
	maps.Copy(fields, more)
	body, err := json.Marshal(fields)
	require.NoError(s.t, err)
	request := httptest.NewRequestWithContext(s.t.Context(), http.MethodPost, "/api/v1/diagnostics/report", strings.NewReader(string(body)))
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Authorization", "Bearer "+person)
	recorder := httptest.NewRecorder()
	s.echo.ServeHTTP(recorder, request)
	return recorder.Code
}

// serverFailure is a failure this deployment saw itself.
func (s *relayTestServer) serverFailure(operation string) {
	s.reporter.Report(diagnostics.Report{Surface: diagnostics.SurfaceBackend, Operation: operation, ErrorCode: diagnostics.CodeHTTPPanic})
	s.reporter.Flush()
}

func TestPeopleReportOnlyWhatABrowserCanSee(t *testing.T) {
	t.Parallel()
	s := newRelayTestServer(t)
	for _, code := range []string{
		"api_5xx", "http_stream_failed", "http_panic", "worker_panic", "worker_failed", "publish_failed", "media_failed",
		"export_failed", "startup_failed", "provider_auth_expired", "provider_rate_limited", "provider_outage", "invented",
	} {
		require.Equal(t, http.StatusUnprocessableEntity, s.fromBrowser("person-"+code, code, "/media"), code)
	}
	for _, code := range []string{"browser_uncaught", "browser_unhandled_rejection"} {
		require.Equal(t, http.StatusOK, s.fromBrowser("person", code, "/media"), code)
	}
}

func TestAPersonsReportNeverCountsAsSeenByTheServer(t *testing.T) {
	t.Parallel()
	s := newRelayTestServer(t)
	require.Equal(t, http.StatusOK, s.fromBrowser("person", "browser_uncaught", "/media"))
	s.reporter.Flush()
	require.Zero(t, s.issues("diagnostic"))
	require.Zero(t, s.issues("unverified"))
	require.Equal(t, 1, s.issues("browser"), "one person is enough, because browser errors start that way")
	var priority, state string
	require.NoError(t, s.db.NewRaw("SELECT priority,state FROM owner_issues").Scan(t.Context(), &priority, &state))
	require.Equal(t, "normal", priority)
	require.Equal(t, "open", state)

	s.serverFailure("/api/v1/publications")
	require.Equal(t, 1, s.issues("diagnostic"))
	require.Contains(t, s.requireMessages(1)[0], "/api/v1/publications", "only the server's own failure is announced")
}

func TestManyBrowserReportsLeaveRoomForAServerFailure(t *testing.T) {
	t.Parallel()
	s := newRelayTestServer(t)
	sent := 0
	for person := range 60 {
		for i := range 5 {
			if s.fromBrowser(fmt.Sprintf("person-%d", person), "browser_uncaught", fmt.Sprintf("/screen/%d/%d", person, i)) == http.StatusOK {
				sent++
			}
		}
		if person%10 == 0 {
			s.reporter.Flush()
		}
	}
	require.Equal(t, 300, sent, "the sender takes them without bothering the person")
	s.serverFailure("/api/v1/publications")
	require.Equal(t, 1, s.issues("diagnostic"))
	require.Contains(t, s.requireMessages(1)[0], "/api/v1/publications")
	require.Positive(t, s.issues("browser"))
	require.LessOrEqual(t, s.issues("browser"), 60)
}

func TestOnePersonCannotUseUpTheBrowserReports(t *testing.T) {
	t.Parallel()
	s := newRelayTestServer(t)
	status := http.StatusOK
	for i := range 40 {
		if status = s.fromBrowser("busy", "browser_uncaught", fmt.Sprintf("/screen/%d", i)); status != http.StatusOK {
			break
		}
	}
	require.Equal(t, http.StatusTooManyRequests, status)
	require.Equal(t, http.StatusOK, s.fromBrowser("other", "browser_uncaught", "/other"))
	s.reporter.Flush()
	var stored int
	require.NoError(t, s.db.NewRaw("SELECT count(*) FROM owner_issues WHERE summary LIKE '%/other%'").Scan(t.Context(), &stored))
	require.Equal(t, 1, stored)
}

// relayedBody is a browser report as a web server of this deployment sends it.
func (s *ingestTestServer) relayedBody(installation int, operation string) (body []byte, proof string) {
	s.t.Helper()
	body = bytes.ReplaceAll(s.body(installation, operation), []byte(`"backend"`), []byte(`"browser"`))
	body = bytes.ReplaceAll(body, []byte(`"http_panic"`), []byte(`"browser_uncaught"`))
	return body, ingestTestProofOf(s.t, "relayed-v1", "openpost diagnostics relayed v1", ingestTestSecret, s.now, body)
}

func TestReceiverKeepsServerReportsApartFromRelayedOnes(t *testing.T) {
	t.Parallel()
	s := newIngestTestServer(t)
	fill := func(installation int) (stored int) {
		for i := range 80 {
			body, proof := s.relayedBody(installation, fmt.Sprintf("/screen/%d/%d", installation, i))
			if s.send("198.51.100.7:443", body, proof) != http.StatusOK {
				break
			}
			stored++
		}
		return stored
	}
	first := fill(1)
	require.Positive(t, first)
	require.Less(t, first, 80)
	require.Positive(t, fill(2), "another web server still has room")
	require.Zero(t, fill(3), "all of them together have one allowance")

	s.sendFirstParty()
	require.Equal(t, 1, s.issues("diagnostic"))
	require.Contains(t, s.requireMessages(1)[0], "/api/v1/publications")
}

// Browsers of an earlier release name no route. Both kinds tell of one failure.
func TestAPageMayNameTheRouteItFailedOn(t *testing.T) {
	t.Parallel()
	s := newRelayTestServer(t)
	location := "/_app/immutable/nodes/46.CzdDP4-Z.js:2:11579"
	require.Equal(t, http.StatusOK, s.fromBrowser("ana", diagnostics.CodeBrowserUncaught, location))
	report := func(route string) int {
		return s.fromBrowserWith("ben", diagnostics.CodeBrowserUnhandledRejection, location, map[string]any{"route": route})
	}
	require.Equal(t, http.StatusOK, report("/publications/:param"))
	require.Equal(t, http.StatusOK, report("/publications/my first post"), "a route that is not a pattern is left out")
	s.reporter.Flush()
	require.Equal(t, 2, s.issues("browser"))
	var summaries []string
	require.NoError(t, s.db.NewRaw("SELECT summary FROM owner_issues ORDER BY summary").Scan(t.Context(), &summaries))
	require.Equal(t, []string{
		"browser " + location + " type_error",
		"browser " + location + " type_error · on /publications/:param",
	}, summaries)
}

func TestARelayedProofIsNotAProofOfObservation(t *testing.T) {
	t.Parallel()
	s := newIngestTestServer(t)
	body, proof := s.relayedBody(1, "/media")
	require.Equal(t, http.StatusOK, s.send("10.0.0.1:4000", body, strings.TrimPrefix(proof, "relayed-")))
	require.Zero(t, s.issues("diagnostic"))
	require.Zero(t, s.issues("browser"))

	require.Equal(t, http.StatusOK, s.send("10.0.0.1:4000", body, proof))
	require.Equal(t, http.StatusOK, s.send("10.0.0.1:4000", body, proof))
	require.Equal(t, 1, s.issues("browser"))
	var occurrences int
	require.NoError(t, s.db.NewRaw("SELECT occurrences FROM owner_issues").Scan(t.Context(), &occurrences))
	require.Equal(t, 1, occurrences, "sending a report again adds nothing")
}
