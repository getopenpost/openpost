package diagnostics

import (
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
	mu       sync.Mutex
	calls    []string
	statuses []int
	last     discordDiagnosticsPayload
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
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(`{"id":"123456789012345678"}`))}, nil
}

func (rec *alertRecorder) receiver() *Ingester {
	return NewIngester(IngestConfig{Enabled: true, DiscordWebhookURL: "https://discord.example/hooks/1/token", HTTPClient: &http.Client{Transport: rec}})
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
			require.NoError(t, in.Accept(t.Context(), r))
			in.ForwardAsync(r)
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
		in.ForwardAsync(r)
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
					if in.Accept(t.Context(), r) == nil {
						in.ForwardAsync(r)
					}
				}()
			}
			synctest.Wait()
			require.ErrorIs(t, in.Accept(t.Context(), r), ErrIngestQuota)
			time.Sleep(time.Minute)
		}
		require.ErrorIs(t, in.Accept(t.Context(), r), ErrIngestQuota, "repeats still consume the hourly installation quota")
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
		in.ForwardAsync(r)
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
			in.ForwardAsync(other)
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
			in.ForwardAsync(r)
			synctest.Wait()
		}
		time.Sleep(11 * time.Minute)
		r.FirstSeen, r.LastSeen = time.Now(), time.Now()
		r.OccurrenceCount = 1
		in.ForwardAsync(r)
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
