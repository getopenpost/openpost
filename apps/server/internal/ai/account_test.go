package ai

import (
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// The bodies follow the providers' public error references.
func TestARefusedAccountIsToldAndOneBadRequestIsNot(t *testing.T) {
	const budget = `{"error":{"code":403,"message":"spent","metadata":{"limit_source":"openrouter_key_limit"}}}`
	const moderated = `{"error":{"code":403,"message":"flagged","metadata":{"reasons":["violence"],"flagged_input":"private words","provider_name":"OpenAI","model_slug":"m"}}}`
	const quota = `{"error":{"code":"credit_balance_exhausted","type":"insufficient_quota","message":"private balance"}}`
	const plain = `{"error":{"message":"no"}}`
	for name, tc := range map[string]struct {
		gateway bool
		status  int
		body    string
		told    int
	}{
		"revoked key":            {status: 401, body: plain, told: 1},
		"no credit":              {status: 402, body: plain, told: 1},
		"withdrawn model":        {status: 404, body: plain, told: 1},
		"spent limit":            {status: 403, body: budget, told: 1},
		"used-up quota":          {status: 429, body: quota, told: 1},
		"gateway denies the key": {gateway: true, status: 403, body: plain, told: 1},
		"moderated prompt":       {status: 403, body: moderated},
		"busy budget":            {status: 402, body: `{"error":{"code":402,"message":"wait","metadata":{"limit_source":"openrouter_in_flight_budget"}}}`},
		"rate limit":             {status: 429, body: `{"error":{"code":"rate_limit_exceeded","type":"requests","message":"slow down"}}`},
		"bad request":            {status: 400, body: plain},
		"outage":                 {status: 503, body: plain},
	} {
		t.Run(name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.Header().Set("Retry-After-Ms", "1")
				w.WriteHeader(tc.status)
				_, _ = io.WriteString(w, tc.body)
			}))
			defer server.Close()
			told := 0
			client, err := Account{Refused: func() { told++ }}.Client(NewOpenRouter(OpenRouterConfig{
				APIKey: "key", BaseURL: server.URL, MaxRetries: 1, CompatibleEndpoint: tc.gateway,
			}))
			require.NoError(t, err)
			_, err = client.Generate(t.Context(), GenerateRequest{Model: "m", UserPrompt: "hello"})
			require.Error(t, err)
			require.NotContains(t, err.Error(), "private")
			require.Equal(t, tc.told, told)
			told = 0
			_, err = client.Chat(t.Context(), ChatRequest{Model: "m", Messages: []ChatMessage{{Role: "user", Text: "hello"}}}, nil)
			require.Error(t, err)
			require.Equal(t, tc.told, told, "chat")
		})
	}
}

func TestImageRefusalsKeepApartTheAccountAndThePicture(t *testing.T) {
	answer := func(status int, body string) http.RoundTripper {
		return imageTransport(func(*http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: status, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body))}, nil
		})
	}
	for name, tc := range map[string]struct {
		status int
		body   string
		told   int
	}{
		"key":     {401, `{}`, 1},
		"quota":   {429, `{"error":{"code":"insufficient_quota"}}`, 1},
		"limit":   {429, `{"error":{"code":"rate_limit_exceeded"}}`, 0},
		"content": {400, `{"error":{"code":"moderation_blocked"}}`, 0},
		"outage":  {500, `{}`, 0},
	} {
		t.Run(name, func(t *testing.T) {
			told := 0
			account := Account{Refused: func() { told++ }}
			direct := NewOpenAIImages("key")
			direct.http.Transport = answer(tc.status, tc.body)
			_, err := account.DirectImages(direct).GenerateImage(t.Context(), ImageRequest{UserID: "author", Model: DefaultImageModel, Size: "auto", Prompt: "a cat"})
			require.Error(t, err)
			require.Equal(t, tc.status < 500, errors.Is(err, ErrImageRejected))
			require.Equal(t, tc.told, told)
		})
	}
	told := 0
	queued := NewFalImages("key")
	queued.http.Transport = answer(http.StatusForbidden, `{"detail":"private"}`)
	_, err := Account{Refused: func() { told++ }}.QueuedImages(queued).SubmitImage(t.Context(), ImageRequest{Endpoint: "openai/x", Prompt: "a cat"})
	require.ErrorIs(t, err, ErrImageRejected)
	require.Equal(t, 1, told)
}
