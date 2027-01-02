package ai

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/stretchr/testify/require"
)

// till notes what a call cost in the end.
type till struct{ settled, corrected []int64 }

func (m *till) Hold(context.Context, int64) (func(int64), error) {
	return func(amount int64) { m.settled = append(m.settled, amount) }, nil
}
func (m *till) ReconcileImage(_ context.Context, amount int64) error {
	m.corrected = append(m.corrected, amount)
	return nil
}

// ask lets the client ask address for a text, at most twice, and returns what
// that cost.
func ask(t *testing.T, address string, request GenerateRequest) (int64, error) {
	t.Helper()
	meter := &till{}
	client, err := Account{Meter: meter}.Client(NewOpenRouter(OpenRouterConfig{APIKey: "test-key", BaseURL: address, MaxRetries: 1}))
	require.NoError(t, err)
	_, err = client.Generate(t.Context(), request)
	require.Len(t, meter.settled, 1)
	return meter.settled[0], err
}

func TestAFailedCallCostsNothingUnlessItMayHaveRun(t *testing.T) {
	request := GenerateRequest{Model: "gpt-6-luna", UserPrompt: "hello", MaxOutputTokens: 1000}
	free, twice := int64(0), 2*request.estimate()
	require.Positive(t, twice)
	for status, cost := range map[int]int64{
		http.StatusUnauthorized: free, http.StatusTooManyRequests: free, http.StatusInternalServerError: free,
		http.StatusBadGateway: free, http.StatusServiceUnavailable: free,
		http.StatusRequestTimeout: twice, http.StatusGatewayTimeout: twice, 524: twice,
	} {
		t.Run(fmt.Sprint(status), func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Retry-After-Ms", "1")
				http.Error(w, `{"error":{"message":"no"}}`, status)
			}))
			defer server.Close()
			spent, err := ask(t, server.URL, request)
			require.Error(t, err)
			require.Equal(t, cost, spent)
		})
	}
	t.Run("nobody listens", func(t *testing.T) {
		server := httptest.NewServer(http.NotFoundHandler())
		server.Close()
		spent, err := ask(t, server.URL, request)
		require.Error(t, err)
		require.Equal(t, free, spent)
	})
	t.Run("the answer got lost", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
			panic(http.ErrAbortHandler)
		}))
		defer server.Close()
		spent, err := ask(t, server.URL, request)
		require.Error(t, err)
		require.Equal(t, twice, spent)
	})
	t.Run("the request was never sent", func(t *testing.T) {
		server := httptest.NewServer(http.NotFoundHandler())
		defer server.Close()
		spent, err := ask(t, server.URL, GenerateRequest{Model: "gpt-6-luna"})
		require.Error(t, err)
		require.Equal(t, free, spent)
	})
}

// written answers a text request for the given price in dollars.
func written(w http.ResponseWriter, price string) {
	w.Header().Set("Content-Type", "application/json")
	_, _ = io.WriteString(w, `{"id":"one","model":"gpt-6-luna","choices":[{"message":{"role":"assistant","content":"Draft"},"finish_reason":"stop"}],"usage":{"prompt_tokens":21,"completion_tokens":9,"total_tokens":30,"cost":`+price+`}}`)
}

func TestARepeatedRequestCountsWithTheLostOneBeforeIt(t *testing.T) {
	request := GenerateRequest{Model: "gpt-6-luna", UserPrompt: "hello", MaxOutputTokens: 1000}
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if requests.Add(1) == 1 {
			panic(http.ErrAbortHandler)
		}
		written(w, "0.001")
	}))
	defer server.Close()
	spent, err := ask(t, server.URL, request)
	require.NoError(t, err)
	require.EqualValues(t, 2, requests.Load())
	require.Equal(t, 1000+request.estimate(), spent)
}

func TestAnImpossiblePriceDoesNotEmptyTheAllowance(t *testing.T) {
	request := GenerateRequest{Model: "gpt-6-luna", UserPrompt: "hello", MaxOutputTokens: 1000}
	for price, cost := range map[string]int64{"0.4": 400_000, "12.5": 500_000, "-3": request.estimate()} {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { written(w, price) }))
		spent, err := ask(t, server.URL, request)
		server.Close()
		require.NoError(t, err)
		require.Equal(t, cost, spent, price)
	}
	// A call that really may cost more is not cut at half a dollar.
	require.EqualValues(t, 900_000, BelievablePrice(t.Context(), "max", 900_000, 480_000))
}

func TestPicturesCostWhatTheProviderMayCharge(t *testing.T) {
	request := ImageRequest{Model: DefaultImageModel, Endpoint: ImageEndpoint(DefaultImageModel, false), UserID: "user", Prompt: "A boat", Quality: "low", Size: "square_hd"}
	estimate := request.estimate()
	lost := imageTransport(func(*http.Request) (*http.Response, error) { return nil, io.ErrUnexpectedEOF })
	answer := func(status int, body string) http.RoundTripper {
		return imageTransport(func(req *http.Request) (*http.Response, error) {
			return &http.Response{Request: req, StatusCode: status, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body))}, nil
		})
	}
	t.Run("directly", func(t *testing.T) {
		for name, test := range map[string]struct {
			transport http.RoundTripper
			cost      int64
		}{
			"lost":    {lost, estimate},
			"late":    {answer(http.StatusGatewayTimeout, ""), estimate},
			"refused": {answer(http.StatusBadRequest, "{}"), 0},
			"failed":  {answer(http.StatusInternalServerError, ""), 0},
			"broken":  {answer(http.StatusOK, `{"data":[],"usage":{"input_tokens":10,"output_tokens":100,"total_tokens":110,"input_tokens_details":{"text_tokens":10,"image_tokens":0}}}`), imagePrice(10, 0, 100)},
		} {
			provider, meter := NewOpenAIImages("key"), &till{}
			provider.http.Transport = test.transport
			_, err := Account{Meter: meter}.DirectImages(provider).GenerateImage(t.Context(), request)
			require.Error(t, err, name)
			require.Equal(t, []int64{test.cost}, meter.settled, name)
		}
		_, err := Account{Meter: &till{}}.DirectImages(NewOpenAIImages("key")).GenerateImage(t.Context(), ImageRequest{UserID: "user"})
		require.ErrorIs(t, err, ErrImageRejected)
	})
	t.Run("through a queue", func(t *testing.T) {
		for name, test := range map[string]struct {
			transport http.RoundTripper
			settled   []int64
		}{
			"lost":     {lost, []int64{estimate}},
			"refused":  {answer(http.StatusUnprocessableEntity, "{}"), []int64{0}},
			"accepted": {answer(http.StatusOK, `{"request_id":"one"}`), nil},
		} {
			provider, meter := NewFalImages("key"), &till{}
			provider.http.Transport = test.transport
			_, err := Account{Meter: meter}.QueuedImages(provider).SubmitImage(t.Context(), request)
			require.Equal(t, test.settled == nil, err == nil, name)
			require.Equal(t, test.settled, meter.settled, name)
		}
	})
	t.Run("not made", func(t *testing.T) {
		meter := &till{}
		queue := Account{Meter: meter}.QueuedImages(failingQueue{})
		status, err := queue.ImageStatus(t.Context(), request.Endpoint, "one")
		require.NoError(t, err)
		require.True(t, status.Failed)
		require.Equal(t, []int64{0}, meter.corrected)
	})
}

type failingQueue struct{ ImageProvider }

func (failingQueue) ImageStatus(context.Context, string, string) (ImageStatus, error) {
	return ImageStatus{State: "completed", Failed: true}, nil
}
