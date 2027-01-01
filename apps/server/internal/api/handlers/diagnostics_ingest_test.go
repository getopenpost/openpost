package handlers

import (
	"bytes"
	"crypto/hkdf"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/diagnostics"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

const ingestTestSecret = "one-secret-every-role-of-a-deployment-has"

// maintainerChannel stands in for the maintainer's Discord webhook.
type maintainerChannel struct {
	mu       sync.Mutex
	messages []string
}

func (c *maintainerChannel) RoundTrip(req *http.Request) (*http.Response, error) {
	body, err := io.ReadAll(req.Body)
	if err != nil {
		return nil, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.messages = append(c.messages, string(body))
	return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(`{"id":"123456789012345678"}`))}, nil
}

func (c *maintainerChannel) received() []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]string(nil), c.messages...)
}

type ingestTestServer struct {
	t       *testing.T
	echo    *echo.Echo
	db      *bun.DB
	discord *maintainerChannel
	now     time.Time
}

func newIngestTestServer(t *testing.T) *ingestTestServer {
	t.Helper()
	s := &ingestTestServer{
		t: t, echo: echo.New(), db: testdb.New(t), discord: new(maintainerChannel),
		now: time.Date(2026, time.September, 1, 12, 0, 0, 0, time.UTC),
	}
	middleware.UseTrustedProxies(s.echo, nil)
	api := humaecho.NewV4WithGroup(s.echo, s.echo.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	NewIngestHandler(diagnostics.NewIngester(diagnostics.IngestConfig{
		Enabled: true, DB: s.db, DiscordWebhookURL: "https://discord.example/hooks/1/token",
		DeploymentSecret: ingestTestSecret,
		HTTPClient:       &http.Client{Transport: s.discord},
		Now:              func() time.Time { return s.now },
	})).RegisterRoutes(api)
	return s
}

// body is a report as a sender writes it. Each installation is invented.
func (s *ingestTestServer) body(installation int, operation string) []byte {
	s.t.Helper()
	body, err := json.Marshal(diagnostics.Report{
		InstallationID: fmt.Sprintf("%032x", installation),
		Version:        "9.1.0",
		Revision:       "abc123",
		Surface:        diagnostics.SurfaceBackend,
		Operation:      operation,
		ErrorCode:      diagnostics.CodeHTTPPanic,
		DBDriver:       "postgres",
		StorageDriver:  "local",
		FirstSeen:      s.now,
		LastSeen:       s.now,
	})
	require.NoError(s.t, err)
	return body
}

func (s *ingestTestServer) send(client string, body []byte, proof string) int {
	s.t.Helper()
	request := httptest.NewRequestWithContext(s.t.Context(), http.MethodPost, "/api/v1/diagnostics/ingest", bytes.NewReader(body))
	request.RemoteAddr = client
	request.Header.Set("Content-Type", "application/json")
	if proof != "" {
		request.Header.Set("X-OpenPost-Diagnostics-Proof", proof)
	}
	recorder := httptest.NewRecorder()
	s.echo.ServeHTTP(recorder, request)
	return recorder.Code
}

// ingestTestProof follows the documented format and shares no code with it.
func ingestTestProof(t *testing.T, secret string, at time.Time, body []byte) string {
	t.Helper()
	return ingestTestProofOf(t, "v1", "openpost diagnostics first-party v1", secret, at, body)
}

func ingestTestProofOf(t *testing.T, version, label, secret string, at time.Time, body []byte) string {
	t.Helper()
	key, err := hkdf.Key(sha256.New, []byte(secret), nil, label, 32)
	require.NoError(t, err)
	mac := hmac.New(sha256.New, key)
	fmt.Fprintf(mac, "%s.%d.%s", version, at.Unix(), body)
	return fmt.Sprintf("%s.%d.%x", version, at.Unix(), mac.Sum(nil))
}

func (s *ingestTestServer) sendFirstParty() {
	s.t.Helper()
	body := s.body(1, "/api/v1/publications")
	require.Equal(s.t, http.StatusOK, s.send("198.51.100.7:443", body, ingestTestProof(s.t, ingestTestSecret, s.now, body)))
}

func (s *ingestTestServer) issues(source string) int {
	s.t.Helper()
	var count int
	require.NoError(s.t, s.db.NewRaw("SELECT count(*) FROM owner_issues WHERE source=?", source).Scan(s.t.Context(), &count))
	return count
}

// requireMessages waits for delivery, which happens after the response.
func (s *ingestTestServer) requireMessages(count int) []string {
	s.t.Helper()
	require.Eventually(s.t, func() bool { return len(s.discord.received()) >= count }, 5*time.Second, 5*time.Millisecond)
	messages := s.discord.received()
	require.Len(s.t, messages, count)
	return messages
}

func TestIngestFloodFromOneNetworkNeitherReachesTheOwnerNorHidesOurOwnReports(t *testing.T) {
	t.Parallel()
	s := newIngestTestServer(t)
	refused := 0
	flood := func(from, to int) {
		for i := from; i < to; i++ {
			// A new installation each time, and every address of one network.
			client := fmt.Sprintf("203.0.113.%d:4000", i%256)
			if s.send(client, s.body(1000+i, fmt.Sprintf("/api/v1/invented/%d", i%7)), "") == http.StatusTooManyRequests {
				refused++
			}
		}
	}
	flood(0, 150)
	s.sendFirstParty()
	flood(150, 300)

	require.Equal(t, 1, s.issues("diagnostic"), "our own report is stored")
	require.Zero(t, s.issues("unverified"))
	require.Contains(t, s.requireMessages(1)[0], "/api/v1/publications", "only our own report is announced")
	require.Greater(t, refused, 250, "one network runs out of its own allowance")
	require.Equal(t, http.StatusOK, s.send("192.0.2.9:4000", s.body(5, "/api/v1/media"), ""), "another network still has room")
}

func TestIngestTreatsReportsWithoutACurrentProofAsUnverified(t *testing.T) {
	t.Parallel()
	s := newIngestTestServer(t)
	body := s.body(1, "/api/v1/publications")
	proof := func(secret string, at time.Time) string { return ingestTestProof(t, secret, at, body) }
	valid := proof(ingestTestSecret, s.now)
	for i, test := range []struct{ name, proof string }{
		{"none", ""},
		{"another deployment", proof("one-secret-that-belongs-to-someone-else", s.now)},
		{"too old", proof(ingestTestSecret, s.now.Add(-6*time.Minute))},
		{"too far ahead", proof(ingestTestSecret, s.now.Add(6*time.Minute))},
		{"another body", ingestTestProof(t, ingestTestSecret, s.now, s.body(1, "/api/v1/media"))},
		{"another time", strings.Replace(valid, fmt.Sprint(s.now.Unix()), fmt.Sprint(s.now.Unix()+1), 1)},
		{"cut short", valid[:len(valid)-2]},
		{"not a proof", "v1.now.zz"},
	} {
		require.Equal(t, http.StatusOK, s.send(fmt.Sprintf("10.%d.0.1:4000", i/2), body, test.proof), test.name)
		require.Zero(t, s.issues("diagnostic"), test.name)
	}
	require.Equal(t, http.StatusOK, s.send("10.0.0.1:4000", body, proof(ingestTestSecret, s.now.Add(-4*time.Minute))))
	require.Equal(t, 1, s.issues("diagnostic"))
}

func TestUnverifiedReportsLeaveVerifiedIssuesAlone(t *testing.T) {
	t.Parallel()
	for _, state := range []string{"open", "resolved"} {
		t.Run(state, func(t *testing.T) {
			t.Parallel()
			s := newIngestTestServer(t)
			s.sendFirstParty()
			s.requireMessages(1)
			_, err := s.db.ExecContext(t.Context(), "UPDATE owner_issues SET state=?, state_override=true", state)
			require.NoError(t, err)
			stored := func() (row string) {
				require.NoError(t, s.db.NewRaw(`SELECT row_to_json(i)::text || (SELECT json_agg(s)::text FROM owner_issue_samples s)
                    FROM owner_issues i WHERE source='diagnostic'`).Scan(t.Context(), &row))
				return row
			}
			before := stored()
			s.now = s.now.Add(time.Hour)
			for network := range 4 {
				body := bytes.ReplaceAll(s.body(50+network, "/api/v1/publications"), []byte("9.1.0"), []byte("9.9.0"))
				require.Equal(t, http.StatusOK, s.send(fmt.Sprintf("10.0.%d.1:4000", network), body, ""))
			}
			require.Equal(t, before, stored())
			require.Equal(t, 1, s.issues("unverified"), "the same failure gets its own labelled issue")
		})
	}
}

func TestThreeNetworksMakeOneLabelledUnverifiedIssue(t *testing.T) {
	t.Parallel()
	s := newIngestTestServer(t)
	report := func(client string, installation int) {
		t.Helper()
		require.Equal(t, http.StatusOK, s.send(client, s.body(installation, "/api/v1/media"), ""))
	}
	report("203.0.113.4:4000", 10)
	report("203.0.113.200:4000", 11)
	report("[2001:db8:7:1::1]:4000", 12)
	report("[2001:db8:7:ffff::9]:4000", 13)
	require.Zero(t, s.issues("unverified"), "two networks are not enough, however many addresses they use")

	report("198.51.100.4:4000", 14)
	require.Equal(t, 1, s.issues("unverified"))
	message := s.requireMessages(1)[0]
	require.Contains(t, message, "Unverified")
	require.NotContains(t, message, fmt.Sprintf("%032x", 14), "a claimed installation means nothing")

	var priority, state, evidence string
	var networks int
	require.NoError(t, s.db.NewRaw("SELECT priority,state,impact FROM owner_issues").Scan(t.Context(), &priority, &state, &networks))
	require.Equal(t, "normal", priority, "a panic nobody can confirm is not high priority")
	require.Equal(t, "open", state)
	require.Equal(t, 3, networks)
	require.NoError(t, s.db.NewRaw("SELECT json_agg(r)::text FROM unverified_reports r").Scan(t.Context(), &evidence))
	for _, address := range []string{"203.0.113", "198.51.100", "2001:db8"} {
		require.NotContains(t, evidence, address)
	}

	_, err := s.db.ExecContext(t.Context(), "UPDATE owner_issues SET state='resolved'")
	require.NoError(t, err)
	for network := range 5 {
		report(fmt.Sprintf("10.0.%d.1:4000", network), 20+network)
	}
	require.Equal(t, 1, s.issues("unverified"))
	require.NoError(t, s.db.NewRaw("SELECT state FROM owner_issues").Scan(t.Context(), &state))
	require.Equal(t, "resolved", state, "only the owner reopens it")
	s.sendFirstParty()
	require.Contains(t, s.requireMessages(2)[1], "/api/v1/publications", "the unverified issue is announced once")
}

func TestUnverifiedNetworksCountWithinOneDayAndPromotionsAreCapped(t *testing.T) {
	t.Parallel()
	s := newIngestTestServer(t)
	s.now = time.Date(2026, time.September, 1, 23, 50, 0, 0, time.UTC)
	report := func(failure int, networks ...int) {
		t.Helper()
		for _, network := range networks {
			body := s.body(network, fmt.Sprintf("/api/v1/failure/%d", failure))
			require.Equal(t, http.StatusOK, s.send(fmt.Sprintf("10.%d.0.1:4000", network), body, ""))
		}
	}
	report(0, 1, 2)
	s.now = s.now.Add(20 * time.Minute)
	report(0, 1, 2)
	require.Zero(t, s.issues("unverified"), "two networks stay two after midnight, although their keys changed")

	for failure := 1; failure <= 6; failure++ {
		// New networks each time, so no network reaches its own limit.
		report(failure, failure*10, failure*10+1, failure*10+2)
	}
	require.Equal(t, 5, s.issues("unverified"), "a day has a fixed number of new unverified issues")
	s.requireMessages(5)
}

func TestIngestHandlerStorageFailureIsNotAQuota(t *testing.T) {
	t.Parallel()
	s := newIngestTestServer(t)
	_, err := s.db.ExecContext(t.Context(), "ALTER TABLE owner_issue_samples RENAME TO unavailable_samples; ALTER TABLE unverified_reports RENAME TO unavailable_reports")
	require.NoError(t, err)
	body := s.body(1, "/api/v1/publications")
	require.Equal(t, http.StatusServiceUnavailable, s.send("10.0.0.1:4000", body, ingestTestProof(t, ingestTestSecret, s.now, body)))
	require.Equal(t, http.StatusServiceUnavailable, s.send("10.0.0.1:4000", body, ""))
}
