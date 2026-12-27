package telemetry

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/openpost/backend/internal/capabilities"
	posthog "github.com/posthog/posthog-go/v2"
	"github.com/stretchr/testify/require"
)

func TestPostHogDeliveryPreservesSessionAndRequestPrivacy(t *testing.T) {
	type event struct {
		Name       string         `json:"event"`
		DistinctID string         `json:"distinct_id"`
		SessionID  string         `json:"session_id"`
		Properties map[string]any `json:"properties"`
		Options    map[string]any `json:"options"`
	}
	var mu sync.Mutex
	var received []event
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload struct{ Batch []event }
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Error(err)
		}
		mu.Lock()
		received = append(received, payload.Batch...)
		mu.Unlock()
		_, _ = w.Write([]byte(`{"results":{}}`))
	}))
	defer server.Close()
	recorder, err := New(Config{Enabled: true, ProjectToken: "phc_test", Endpoint: server.URL, BrowserEndpoint: server.URL})
	require.NoError(t, err)
	req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/private-path", nil)
	req.Header.Set("X-PostHog-Distinct-Id", "0198a123-4567-7abc-8def-0123456789ab")
	req.Header.Set("X-PostHog-Session-Id", "0198a123-4567-7abc-8def-0123456789ac")
	req.Header.Set("User-Agent", "private-agent")
	recorder.WrapHTTP(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		require.NoError(t, recorder.Alias(ctx, "user-1", BrowserDistinctID(ctx)))
		require.NoError(t, recorder.Capture(ctx, Event{Name: EventTrialStarted, DistinctID: "user-1"}))
		require.NoError(t, recorder.CaptureException(ctx, Exception{Title: "Test", DistinctID: "user-1"}))
	})).ServeHTTP(httptest.NewRecorder(), req)
	require.NoError(t, recorder.Close())
	mu.Lock()
	defer mu.Unlock()
	names := make([]string, 0, len(received))
	for _, item := range received {
		names = append(names, item.Name)
		require.Equal(t, "user-1", item.DistinctID)
		require.Equal(t, req.Header.Get("X-PostHog-Session-Id"), item.SessionID)
		require.Equal(t, "backend", item.Properties["surface"])
		require.Equal(t, true, item.Properties["$geoip_disable"])
		for _, key := range []string{"$ip", "$current_url", "$request_path", "$user_agent"} {
			require.NotContains(t, item.Properties, key)
		}
		if item.Name == "$create_alias" {
			require.Equal(t, req.Header.Get("X-PostHog-Distinct-Id"), item.Properties["alias"])
			require.NotEqual(t, false, item.Options["process_person_profile"])
		} else {
			require.Equal(t, false, item.Options["process_person_profile"])
		}
	}
	require.ElementsMatch(t, []string{"$create_alias", EventTrialStarted, "$exception"}, names)
}

func TestTelemetryAcceptsEveryCatalogueNetwork(t *testing.T) {
	require.NotEmpty(t, capabilities.All())
	for _, capability := range capabilities.All() {
		require.NoError(t, ValidateEvent(Event{
			Name:       EventDestinationConnected,
			Properties: map[string]any{"platform": capability.Provider, "account_count": 1, "first_connection": true},
		}), capability.Provider)
	}
}

func TestTelemetryRejectsUnknownProvidersAndSensitiveValues(t *testing.T) {
	recorder := &MemoryRecorder{}
	for _, provider := range []string{
		"reddit", "https://instance.example/users/alice", "person@example.com",
	} {
		require.Error(t, recorder.Capture(context.Background(), Event{
			Name: EventDestinationConnected,
			Properties: map[string]any{
				"platform": provider, "account_count": 1,
			},
		}))
	}
	require.Error(t, recorder.Capture(context.Background(), Event{
		Name: EventDestinationConnected,
		Properties: map[string]any{
			"platform": 7, "account_count": 1,
		},
	}))
	require.Error(t, recorder.Capture(context.Background(), Event{
		Name: EventDestinationConnected,
		Properties: map[string]any{
			"platform": "mastodon", "account_count": 1,
			"access_token": "provider-token",
		},
	}))
	require.Empty(t, recorder.Events)
}

func TestDisabledTelemetryExposesNoBrowserCredentials(t *testing.T) {
	recorder, err := New(Config{
		Enabled:         false,
		ProjectToken:    "phc_should_not_leak",
		BrowserEndpoint: "https://example.test/ingest",
		Environment:     "selfhost",
		Edition:         "selfhost",
	})
	require.NoError(t, err)
	require.False(t, recorder.Enabled())
	require.Equal(t, BrowserConfig{
		Enabled:     false,
		Environment: "selfhost",
		Edition:     "selfhost",
	}, recorder.PublicConfig())
}

func TestTelemetryContractRejectsUnknownEventsAndProperties(t *testing.T) {
	recorder := &MemoryRecorder{}
	require.Error(t, recorder.Capture(context.Background(), Event{Name: "unknown event"}))
	for name, properties := range map[string]map[string]any{
		"authored content":        {"content": "private draft"},
		"identity":                {"email": "person@example.com"},
		"token":                   {"access_token": "provider-token"},
		"secret URL":              {"return_url": "https://example.test/callback?code=secret"},
		"raw provider identifier": {"provider_account_id": "provider-user-123"},
	} {
		t.Run(name, func(t *testing.T) {
			require.Error(t, recorder.Capture(context.Background(), Event{
				Name: EventWorkspaceActivated, Properties: properties,
			}))
		})
	}
	require.Empty(t, recorder.Events)
}

func TestTelemetryContractRejectsSensitiveAllowedValues(t *testing.T) {
	recorder := &MemoryRecorder{}
	require.Error(t, recorder.Capture(context.Background(), Event{
		Name: EventSignupCompleted, DistinctID: "person@example.com",
	}))
	require.Error(t, recorder.Capture(context.Background(), Event{
		Name: EventBillingCheckoutCreated,
		Properties: map[string]any{
			"checkout_id":     "https://billing.example/return?token=secret",
			"organization_id": "organization-1",
			"plan_id":         "founder",
			"billing_period":  "monthly",
			"provider":        "paddle",
		},
	}))
	for name, event := range map[string]Event{
		"authored content":        {Name: EventTrialStarted, Properties: map[string]any{"plan_id": "private draft", "billing_period": "monthly"}},
		"identity":                {Name: EventDestinationConnected, Properties: map[string]any{"platform": "person@example.com", "account_count": 1}},
		"token":                   {Name: EventTrialStarted, Properties: map[string]any{"plan_id": "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature", "billing_period": "monthly"}},
		"raw provider identifier": {Name: EventDestinationConnected, Properties: map[string]any{"platform": "provider-user-123", "account_count": 1}},
	} {
		t.Run(name, func(t *testing.T) {
			require.Error(t, recorder.Capture(context.Background(), event))
		})
	}
	require.Empty(t, recorder.Events)
}

func TestBrowserIdentityCanBeAliasedToTheAuthoritativeUser(t *testing.T) {
	anonymousID := "0198a123-4567-7abc-8def-0123456789ab"
	ctx := posthog.WithFreshRequestContext(t.Context(), posthog.RequestContext{DistinctId: anonymousID})
	require.Equal(t, anonymousID, BrowserDistinctID(ctx))
	recorder := &MemoryRecorder{}
	require.NoError(t, recorder.Alias(ctx, "user-1", BrowserDistinctID(ctx)))
	require.Equal(t, []IdentityAlias{{DistinctID: "user-1", Alias: anonymousID}}, recorder.Aliases)
	for _, unsafe := range []string{"provider-user-123", "private draft", "opaqueTokenValue123456789", "person@example.com"} {
		require.Error(t, recorder.Alias(ctx, "user-1", unsafe))
	}
}
