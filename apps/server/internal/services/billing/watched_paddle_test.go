package billing

import (
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestPaddleRefusingTheServerIsTold(t *testing.T) {
	const event = `{"event_id":"evt_1","event_type":"subscription.updated","data":{"id":"sub_1"}}`
	for name, tc := range map[string]struct {
		status  int
		code    string
		refused bool
	}{
		"invalid key": {403, "invalid_token", true},
		"permission":  {403, "forbidden", true},
		"malformed":   {401, "authentication_malformed", true},
		"missing":     {404, "not_found", false},
		"rate limit":  {429, "too_many_requests", false},
		"outage":      {503, "service_unavailable", false},
	} {
		t.Run(name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(tc.status)
				_, _ = io.WriteString(w, `{"error":{"type":"request_error","code":"`+tc.code+`","detail":"no"}}`)
			}))
			defer server.Close()
			told := false
			service := NewService(nil, "", PaddleConfig{Environment: "sandbox", APIKey: "test", APIBaseURL: server.URL, Refused: func() { told = true }})
			require.Error(t, service.HandleJob(t.Context(), JobTypeWebhook, event))
			require.Equal(t, tc.refused, told)
		})
	}
	told := false
	require.Error(t, NewService(nil, "", PaddleConfig{Refused: func() { told = true }}).HandleJob(t.Context(), JobTypeWebhook, event))
	require.True(t, told, "a job without an API key waits for the operator")
}
