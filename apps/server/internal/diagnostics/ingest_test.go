package diagnostics

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/stretchr/testify/require"
)

type alertRecorder struct {
	mu          sync.Mutex
	calls       []string
	statuses    []int
	retryAfter  string
	missingCode int
	last        discordDiagnosticsPayload
}

func (rec *alertRecorder) RoundTrip(req *http.Request) (*http.Response, error) {
	defer req.Body.Close()
	var payload discordDiagnosticsPayload
	if err := json.NewDecoder(req.Body).Decode(&payload); err != nil {
		return nil, err
	}
	embed := payload.Embeds[0]
	var count string
	for _, f := range embed.Fields {
		if f.Name == "Occurrences" {
			count = f.Value
		}
	}
	rec.mu.Lock()
	defer rec.mu.Unlock()
	rec.last = payload
	rec.calls = append(rec.calls, fmt.Sprintf("%s %s %s", req.Method, req.URL.RequestURI(), count))
	status := 200
	if len(rec.statuses) > 0 {
		status = rec.statuses[0]
		rec.statuses = rec.statuses[1:]
	}
	body := `{"id":"123456789012345678"}`
	if status == http.StatusNotFound {
		body = fmt.Sprintf(`{"code":%d}`, rec.missingCode)
	}
	return &http.Response{StatusCode: status, Header: http.Header{"Retry-After": []string{rec.retryAfter}}, Body: io.NopCloser(strings.NewReader(body))}, nil
}

const testDeploymentSecret = "one-secret-every-role-of-a-deployment-has"

// acceptOwn delivers a report the way another role of this deployment does.
func acceptOwn(ctx context.Context, in *Ingester, report Report) error {
	body := []byte("{}")
	return in.Accept(ctx, Submission{Report: report, Body: body, Proof: newDeployment(testDeploymentSecret).prove(observed, body, in.now())})
}

func (rec *alertRecorder) receiver() *Ingester {
	return NewIngester(IngestConfig{Enabled: true, DeploymentSecret: testDeploymentSecret, DiscordWebhookURL: "https://discord.example/hooks/1/token", HTTPClient: &http.Client{Transport: rec}})
}

func (rec *alertRecorder) requests() []string {
	rec.mu.Lock()
	defer rec.mu.Unlock()
	return append([]string(nil), rec.calls...)
}

func TestReceiverGroupsStartupLoop(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		rec := new(alertRecorder)
		in := rec.receiver()
		r := validReport()
		r.ErrorCode, r.Operation, r.HTTPStatus = CodeStartupFailed, "db_migrate", 0
		started := time.Now()
		for range 5 {
			r.FirstSeen, r.LastSeen = time.Now(), time.Now()
			require.NoError(t, acceptOwn(t.Context(), in, r))
			time.Sleep(61 * time.Second)
		}
		synctest.Wait()
		require.Len(t, rec.requests(), 1, "a restart loop must only notify once")
		time.Sleep(6 * time.Minute)
		synctest.Wait()
		require.Equal(t, []string{"POST /hooks/1/token?wait=true 1", "PATCH /hooks/1/token/messages/123456789012345678 5"}, rec.requests())
		rec.mu.Lock()
		edit := rec.last
		rec.mu.Unlock()
		require.Empty(t, edit.Username)
		require.Contains(t, edit.Embeds[0].Description, fmt.Sprintf("<t:%d:f>", started.Unix()))
		require.Contains(t, edit.Embeds[0].Description, fmt.Sprintf("<t:%d:R>", r.LastSeen.Unix()))
		time.Sleep(time.Hour)
		r.FirstSeen, r.LastSeen = time.Now(), time.Now()
		in.forwardAsync(r)
		synctest.Wait()
		require.Len(t, rec.requests(), 3)
		require.Equal(t, rec.requests()[0], rec.requests()[2], "after a quiet hour, a new incident should notify again")
	})
}

func TestReceiverGroupsConcurrentArrivalsWithoutBypassingQuotas(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		rec := new(alertRecorder)
		in := rec.receiver()
		r := validReport()
		for range 2 {
			for range 30 {
				go func() {
					_ = acceptOwn(t.Context(), in, r)
				}()
			}
			synctest.Wait()
			require.ErrorIs(t, acceptOwn(t.Context(), in, r), ErrIngestQuota)
			time.Sleep(time.Minute)
		}
		require.ErrorIs(t, acceptOwn(t.Context(), in, r), ErrIngestQuota, "repeats still consume the hourly installation quota")
		time.Sleep(9 * time.Minute)
		synctest.Wait()
		require.Equal(t, []string{"POST /hooks/1/token?wait=true 1", "PATCH /hooks/1/token/messages/123456789012345678 60"}, rec.requests())
	})
}

func TestReceiverKeepsDistinctIncidentsVisible(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		rec := new(alertRecorder)
		in := rec.receiver()
		r := validReport()
		in.forwardAsync(r)
		for _, change := range []func(*Report){
			func(r *Report) { r.InstallationID = "abcdef0123456789abcdef0123456789" },
			func(r *Report) { r.Revision = "def567" },
			func(r *Report) { r.Version = "1.2.4" },
			func(r *Report) { r.Operation = "/api/v1/billing/status" },
			func(r *Report) { r.ErrorCode = CodeHTTPPanic },
			func(r *Report) { r.HTTPStatus = 503 },
			func(r *Report) { r.Provider = "linkedin" },
			func(r *Report) { r.ErrorKind = "connection_reset" },
			func(r *Report) { r.Frames = []Frame{{Module: "app.go", Function: "start", Line: 67}} },
		} {
			other := r
			change(&other)
			in.forwardAsync(other)
			synctest.Wait()
		}
		require.Len(t, rec.requests(), 10)
	})
}

func TestReceiverRetriesFailedWritesWithCumulativeSamples(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		rec := &alertRecorder{statuses: []int{503, 200, 429, 200}}
		in := rec.receiver()
		r := validReport()
		for _, n := range []int{1, 100, 200, 216} {
			r.OccurrenceCount = n
			in.forwardAsync(r)
			synctest.Wait()
		}
		time.Sleep(11 * time.Minute)
		r.FirstSeen, r.LastSeen = time.Now(), time.Now()
		r.OccurrenceCount = 1
		in.forwardAsync(r)
		time.Sleep(21 * time.Minute)
		synctest.Wait()
		require.Equal(t, []string{
			"POST /hooks/1/token?wait=true 1",
			"POST /hooks/1/token?wait=true 216",
			"PATCH /hooks/1/token/messages/123456789012345678 217",
			"PATCH /hooks/1/token/messages/123456789012345678 217",
		}, rec.requests())
	})
}

func TestBrowserIssueSaysWhereItHappened(t *testing.T) {
	old := validReport()
	old.Surface, old.ErrorCode, old.ErrorKind = SurfaceBrowser, CodeBrowserUncaught, "type_error"
	old.HTTPMethod, old.HTTPStatus = "", 0
	old.Operation = "/_app/immutable/nodes/46.CzdDP4-Z.js:2:11579"
	old.Frames = nil

	full := old
	full.Route = "/publications/:param"
	full.Frames = []Frame{
		{Module: "_app/immutable/nodes/46.CzdDP4-Z.js", Function: "browser", Line: 2, Column: 11579},
		{Module: "_app/immutable/chunks/CJxa5Bvj.js", Function: "browser", Line: 3, Column: 42},
		{Module: "_app/immutable/entry/app.DzH3.js", Function: "browser", Line: 9},
	}
	require.Equal(t, issueSample(old).DedupeKey, issueSample(full).DedupeKey, "both tell of one failure")
	require.Equal(t, "browser /_app/immutable/nodes/46.CzdDP4-Z.js:2:11579 type_error", issueSample(old).Summary)
	require.Equal(t, "browser /_app/immutable/nodes/46.CzdDP4-Z.js:2:11579 type_error"+
		" · on /publications/:param · called from CJxa5Bvj.js:3:42, app.DzH3.js:9", issueSample(full).Summary)
}

func TestIssueSampleBuildIdentityAndCompatibility(t *testing.T) {
	r := validReport()
	r.Version, r.Revision = "dev", "abcdef0123456789"
	require.Equal(t, "dev+abcdef012345", issueSample(r).Version)
	r.Revision = "unknown"
	require.Equal(t, "dev", issueSample(r).Version)
	r.ErrorCode, r.HTTPStatus = CodeStartupFailed, 0
	for _, operation := range []string{"db_migrate.incompatible_version", "db_migrate.legacy_version"} {
		r.Operation = operation
		require.Equal(t, "resolved", issueSample(r).State)
	}
	r.Operation = "db_migrate.schema_0123.permission_denied"
	require.Equal(t, "high", issueSample(r).Priority)
	require.NotEqual(t, "resolved", issueSample(r).State)
}

func TestReceiverReplacesMissingMessage(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		rec := &alertRecorder{statuses: []int{200, 404, 200}, missingCode: 10008}
		in := rec.receiver()
		in.forwardAsync(validReport())
		synctest.Wait()
		in.forwardAsync(validReport())
		time.Sleep(11 * time.Minute)
		synctest.Wait()
		require.Equal(t, []string{"POST /hooks/1/token?wait=true 1", "PATCH /hooks/1/token/messages/123456789012345678 2", "POST /hooks/1/token?wait=true 2"}, rec.requests())
		require.NotEmpty(t, rec.last.Username)
	})
}

func TestReceiverStopsRejectedWebhook(t *testing.T) {
	for _, status := range []int{401, 403, 404} {
		t.Run(fmt.Sprint(status), func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				rec := &alertRecorder{statuses: []int{status}}
				in := rec.receiver()
				in.forwardAsync(validReport())
				synctest.Wait()
				other := validReport()
				other.Operation = "/api/v1/billing/status"
				in.forwardAsync(other)
				time.Sleep(31 * time.Minute)
				synctest.Wait()
				require.Len(t, rec.requests(), 1)
				require.Equal(t, "rejected", in.AlertStatus())
			})
		})
	}
}

func TestReceiverSendsNothingWithoutWebhook(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		rec := new(alertRecorder)
		in := NewIngester(IngestConfig{Enabled: true, DeploymentSecret: testDeploymentSecret, HTTPClient: &http.Client{Transport: rec}})
		require.NoError(t, acceptOwn(t.Context(), in, validReport()))
		in.announceUnverified(validReport())
		synctest.Wait()
		require.Empty(t, rec.requests())
		require.Empty(t, in.AlertStatus())
	})
}

func TestReceiverBacksOffAcrossIncidentsAndRecovers(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		rec := &alertRecorder{statuses: []int{500, 429, 200, 200}, retryAfter: "185"}
		in := rec.receiver()
		in.forwardAsync(validReport())
		synctest.Wait()
		require.Equal(t, "retrying", in.AlertStatus())
		other := validReport()
		other.Operation = "/api/v1/billing/status"
		in.forwardAsync(other)
		time.Sleep(270 * time.Second)
		synctest.Wait()
		require.Len(t, rec.requests(), 2)
		time.Sleep(45 * time.Second)
		synctest.Wait()
		require.Len(t, rec.requests(), 4)
		require.Empty(t, in.AlertStatus())
	})
}

func TestReceiverRecognizesDeletedWebhookOnEdit(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		rec := &alertRecorder{statuses: []int{200, 404}, missingCode: 10015}
		in := rec.receiver()
		in.forwardAsync(validReport())
		synctest.Wait()
		in.forwardAsync(validReport())
		time.Sleep(22 * time.Minute)
		synctest.Wait()
		require.Len(t, rec.requests(), 2)
		require.Equal(t, "rejected", in.AlertStatus())
	})
}
