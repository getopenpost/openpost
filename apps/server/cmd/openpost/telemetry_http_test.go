package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/iotest"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/labstack/echo/v4/middleware"
	"github.com/openpost/backend/internal/diagnostics"
	"github.com/openpost/backend/internal/telemetry"
	"github.com/stretchr/testify/require"
)

func TestTelemetryServerDeadlineWithActiveRequestRemainsFailure(t *testing.T) {
	recorder := &telemetry.MemoryRecorder{}
	e := echo.New()
	e.Use(middleware.RequestLoggerWithConfig(middleware.RequestLoggerConfig{
		HandleError:   true,
		LogValuesFunc: func(echo.Context, middleware.RequestLoggerValues) error { return nil },
	}))
	installTelemetryErrorHandler(e, recorder, nil)
	e.GET("/media/:id", func(echo.Context) error { return context.DeadlineExceeded })
	request := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/media/fixture", nil)
	response := httptest.NewRecorder()
	e.ServeHTTP(response, request)
	require.NoError(t, request.Context().Err())
	require.Equal(t, http.StatusInternalServerError, response.Code)
	require.Len(t, recorder.Exceptions, 1)
	require.Equal(t, "OpenPost HTTP 500", recorder.Exceptions[0].Title)
	require.Equal(t, http.StatusInternalServerError, recorder.Exceptions[0].Properties["status"])
}

func TestTelemetryIndependentStreamFailureSurvivesCancelledRequestWithRealSDK(t *testing.T) {
	batches := make(chan []map[string]any, 1)
	sink := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Batch []map[string]any `json:"batch"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Errorf("decode telemetry batch: %v", err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		batches <- body.Batch
		_, _ = w.Write([]byte(`{"results":{}}`))
	}))
	defer sink.Close()
	recorder, err := telemetry.New(telemetry.Config{
		Enabled:         true,
		ProjectToken:    "test-public-project-token",
		Endpoint:        sink.URL,
		BrowserEndpoint: sink.URL,
		Environment:     "test",
	})
	require.NoError(t, err)
	t.Cleanup(func() { _ = recorder.Close() })
	e := echo.New()
	e.Use(echo.WrapMiddleware(recorder.WrapHTTP))
	e.Use(middleware.RequestLoggerWithConfig(middleware.RequestLoggerConfig{
		HandleError:   true,
		LogValuesFunc: func(echo.Context, middleware.RequestLoggerValues) error { return nil },
	}))
	installTelemetryErrorHandler(e, recorder, nil)
	e.GET("/media/:id", func(c echo.Context) error {
		ctx, cancel := context.WithCancel(c.Request().Context())
		cancel()
		c.SetRequest(c.Request().WithContext(ctx))
		return c.Stream(http.StatusOK, "video/mp4", iotest.ErrReader(errors.New("storage unavailable")))
	})
	request := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/media/private-id?token=secret", nil)
	const sessionID = "0198a123-4567-7abc-8def-0123456789ab"
	request.Header.Set("X-PostHog-Session-Id", sessionID)
	response := httptest.NewRecorder()
	e.ServeHTTP(response, request)
	require.Equal(t, http.StatusOK, response.Code)
	require.NoError(t, recorder.Close())
	select {
	case batch := <-batches:
		require.Len(t, batch, 1)
		require.Equal(t, "$exception", batch[0]["event"])
		properties, ok := batch[0]["properties"].(map[string]any)
		require.True(t, ok)
		require.Equal(t, sessionID, batch[0]["session_id"])
		require.Equal(t, "/media/:id", properties["route"])
		require.Equal(t, float64(http.StatusOK), properties["status"])
		require.Equal(t, true, properties["response_committed"])
		require.Equal(t, true, properties["request_context_done"])
		for _, privateKey := range []string{"url", "query", "$current_url", "$ip", "$user_agent"} {
			require.NotContains(t, properties, privateKey)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("queued stream failure did not reach the local telemetry receiver")
	}
}

func TestTelemetryObserverCapturesHuma500(t *testing.T) {
	harness, reporter := newDiagnosticsHTTPHarness(t)
	recorder := &telemetry.MemoryRecorder{}
	e := echo.New()
	e.Use(middleware.RequestLoggerWithConfig(middleware.RequestLoggerConfig{
		HandleError:   true,
		LogValuesFunc: func(echo.Context, middleware.RequestLoggerValues) error { return nil },
	}))
	e.Use(observeHTTPFailures(recorder, reporter))
	installTelemetryErrorHandler(e, recorder, reporter)
	api := humaecho.NewV4(e, huma.DefaultConfig("Analytics audit", "1"))
	huma.Register(api, huma.Operation{OperationID: "audit-failure", Method: http.MethodGet, Path: "/audit/failure"},
		func(context.Context, *struct{}) (*struct{ Body string }, error) {
			return nil, huma.Error500InternalServerError("fixture failure")
		})
	response := httptest.NewRecorder()
	e.ServeHTTP(response, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/audit/failure", nil))
	require.Equal(t, http.StatusInternalServerError, response.Code)
	reporter.Flush()
	reports := harness.all()
	require.Len(t, reports, 1, "maintainer diagnostics receives the API failure")
	require.Equal(t, diagnostics.CodeAPI5xx, reports[0].ErrorCode)
	require.Equal(t, diagnostics.SurfaceBackend, reports[0].Surface)
	require.Equal(t, http.StatusInternalServerError, reports[0].HTTPStatus)
	require.Equal(t, "/audit/failure", reports[0].Operation)
	payload, err := json.Marshal(reports[0])
	require.NoError(t, err)
	require.Contains(t, string(payload), `"http_method":"GET"`)
	require.Len(t, recorder.Exceptions, 1, "PostHog must also observe unexpected API 500 responses")
}

func TestRequestsAProgramRepeatsAreNotCountedAsWrites(t *testing.T) {
	recorder := &telemetry.MemoryRecorder{}
	e := echo.New()
	for _, route := range []string{"/api/v1/diagnostics/ingest", "/api/v1/cli/auth/poll", "/api/v1/publications"} {
		e.POST(route, func(c echo.Context) error {
			err := c.NoContent(http.StatusOK)
			captureAPIMutation(recorder, c)
			return err
		})
		e.ServeHTTP(httptest.NewRecorder(), httptest.NewRequestWithContext(t.Context(), http.MethodPost, route, nil))
	}
	require.Len(t, recorder.Events, 1)
	require.Equal(t, "/api/v1/publications", recorder.Events[0].Properties["route"])
}

func TestAbandonedRequestIsNotReportedAsAServerFailure(t *testing.T) {
	for name, left := range map[string]bool{"browser left": true, "browser waited": false} {
		t.Run(name, func(t *testing.T) {
			_, reporter := newDiagnosticsHTTPHarness(t)
			recorder := &telemetry.MemoryRecorder{}
			e := echo.New()
			e.Use(observeHTTPFailures(recorder, reporter))
			e.GET("/inbox/changes", func(c echo.Context) error {
				return c.NoContent(http.StatusInternalServerError)
			})
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			if left {
				cancel()
			}
			e.ServeHTTP(httptest.NewRecorder(), httptest.NewRequestWithContext(ctx, http.MethodGet, "/inbox/changes", nil))
			if left {
				require.Empty(t, recorder.Exceptions)
			} else {
				require.Len(t, recorder.Exceptions, 1)
			}
		})
	}
}

func TestExpectedServiceStatusIsSpecificToOneRequestAndResponse(t *testing.T) {
	harness, reporter := newDiagnosticsHTTPHarness(t)
	recorder := &telemetry.MemoryRecorder{}
	e := echo.New()
	e.Use(observeHTTPFailures(recorder, reporter))
	installTelemetryErrorHandler(e, recorder, reporter)
	api := humaecho.NewV4(e, huma.DefaultConfig("Expected status", "1"))
	expected := true
	huma.Register(api, huma.Operation{OperationID: "optional", Method: http.MethodGet, Path: "/optional"},
		func(ctx context.Context, _ *struct{}) (*struct{ Body string }, error) {
			if expected {
				diagnostics.ExpectStatus(ctx, http.StatusServiceUnavailable)
			}
			return nil, huma.Error503ServiceUnavailable("service unavailable")
		})
	e.GET("/different", func(c echo.Context) error {
		diagnostics.ExpectStatus(c.Request().Context(), http.StatusServiceUnavailable)
		return echo.NewHTTPError(http.StatusInternalServerError)
	})
	for _, step := range []struct {
		path             string
		status, failures int
	}{
		{"/optional", 503, 0}, {"/optional", 503, 1}, {"/different", 500, 2},
	} {
		response := httptest.NewRecorder()
		e.ServeHTTP(response, httptest.NewRequestWithContext(t.Context(), http.MethodGet, step.path, nil))
		reporter.Flush()
		require.Equal(t, step.status, response.Code)
		require.Len(t, recorder.Exceptions, step.failures)
		require.Len(t, harness.all(), step.failures)
		expected = false
	}
}
