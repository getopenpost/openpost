package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/diagnostics"
	"github.com/openpost/backend/internal/services/feedback"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

// recordingAPI remembers every registered operation, hidden ones included,
// which the OpenAPI document leaves out.
type recordingAPI struct {
	huma.API
	operations map[string]*huma.Operation
}

func (a *recordingAPI) Adapter() huma.Adapter {
	return recordingAdapter{Adapter: a.API.Adapter(), api: a}
}

type recordingAdapter struct {
	huma.Adapter
	api *recordingAPI
}

func (a recordingAdapter) Handle(op *huma.Operation, handler func(huma.Context)) {
	a.api.operations[op.OperationID] = op
	a.Adapter.Handle(op, handler)
}

// publicOperationRequests holds bodies that get a request past validation where
// the smallest body the schema allows does not.
var publicOperationRequests = map[string]any{
	"register": map[string]any{"email": "new@example.test", "password": "a long enough password 41", "accepted_legal": true},
	"reset-password": map[string]any{
		"token": strings.Repeat("a", 64), "new_password": "a long enough password 41",
	},
	"confirm-email-verification": map[string]any{"challenge_id": strings.Repeat("a", 32), "code": "123456"},
	"ingest-diagnostics": map[string]any{
		"installation_id": strings.Repeat("a", 32), "version": "1.0.0", "revision": "abc123",
		"surface": "backend", "operation": "/api/v1/example", "error_code": "api_5xx",
	},
	"open-review-link": map[string]any{"token": strings.Repeat("a", 64)},
	"decide-review-link": map[string]any{
		"token": strings.Repeat("a", 64), "name": "Client", "decision": "approved",
		"items": []map[string]any{{"review_id": "review-1", "epoch": 1}},
	},
}

func publicOperationRequest(t *testing.T, schemas sweepSchemas, op *huma.Operation) *http.Request {
	t.Helper()
	raw, err := json.Marshal(op)
	require.NoError(t, err)
	var document map[string]any
	require.NoError(t, json.Unmarshal(raw, &document))

	url, query := op.Path, []string{}
	for _, raw := range anySlice(document["parameters"]) {
		parameter, _ := raw.(map[string]any)
		name, _ := parameter["name"].(string)
		if parameter["in"] == "path" {
			url = strings.ReplaceAll(url, "{"+name+"}", "example")
		}
		if required, _ := parameter["required"].(bool); required && parameter["in"] == "query" {
			schema, _ := parameter["schema"].(map[string]any)
			value, _ := schemas.example(name, schema, 0).(string)
			query = append(query, name+"="+value)
		}
	}
	body := bytes.NewBuffer(nil)
	if payload, ok := publicOperationRequests[op.OperationID]; ok {
		require.NoError(t, json.NewEncoder(body).Encode(payload))
	} else if requestBody, ok := document["requestBody"].(map[string]any); ok {
		content, _ := requestBody["content"].(map[string]any)
		media, _ := content["application/json"].(map[string]any)
		schema, _ := media["schema"].(map[string]any)
		require.NoError(t, json.NewEncoder(body).Encode(schemas.example("", schema, 0)))
	}
	req := httptest.NewRequestWithContext(t.Context(), op.Method, "/api/v1"+url+"?"+strings.Join(query, "&"), body)
	req.Header.Set("Content-Type", "application/json")
	return req
}

// TestPublicOperationsLimitEveryCaller calls every registered operation without
// an account. One that does anything but ask for a sign-in must be listed in
// publicOperations. One listed there as limited must refuse a request whose
// caller the server does not know, which only a caller limit does.
func TestPublicOperationsLimitEveryCaller(t *testing.T) {
	db := testdb.New(t)
	feedbackService, err := feedback.NewConfiguredService(db,
		feedback.Config{Enabled: true, Hosted: true, Recipient: "OpenPost", AppVersion: "1.0.0"}, "https://discord.test/api/webhooks/test")
	require.NoError(t, err)

	newServer := func(withMetadata bool) (*echo.Echo, *recordingAPI) {
		e := echo.New()
		if withMetadata {
			middleware.UseTrustedProxies(e, nil)
		}
		api := &recordingAPI{
			API:        humaecho.NewV4WithGroup(e, e.Group("/api/v1"), OpenAPIConfig("1.0.0")),
			operations: map[string]*huma.Operation{},
		}
		RegisterHumaRoutes(api, RouteDeps{
			DB: db, PublicProfilesEnabled: true, StockMediaEnabled: true, PexelsAPIKey: "key",
			FeedbackService: feedbackService,
			DiagnosticsIngester: diagnostics.NewIngester(diagnostics.IngestConfig{
				DB: db, Enabled: true, DiscordWebhookURL: "https://discord.test/api/webhooks/test", DeploymentSecret: "deployment",
			}),
		})
		return e, api
	}
	serve := func(e *echo.Echo, req *http.Request) (status int) {
		defer func() {
			if recover() != nil { // a dependency this test does not wire
				status = 0
			}
		}()
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, req)
		return rec.Code
	}

	anonymous, api := newServer(false)
	known, _ := newServer(true)
	raw, err := json.Marshal(api.OpenAPI().Components.Schemas)
	require.NoError(t, err)
	var schemas sweepSchemas
	require.NoError(t, json.Unmarshal(raw, &schemas))

	require.Greater(t, len(api.operations), 300, "the walk must see the whole API")
	for id, op := range api.operations {
		t.Run(id, func(t *testing.T) {
			public, listed := publicOperations[id]
			_, optional := optionalAuthOperationIDs[id]
			if !listed {
				status := serve(known, publicOperationRequest(t, schemas, op))
				require.True(t, optional || status == http.StatusUnauthorized,
					"answers %d without an account: add it to publicOperations with a caller limit or the reason it needs none", status)
				return
			}
			if !public.callerLimited {
				require.NotEmpty(t, public.unlimited, "say why this operation needs no caller limit")
				return
			}
			require.Empty(t, public.unlimited)
			require.Equal(t, http.StatusTooManyRequests, serve(anonymous, publicOperationRequest(t, schemas, op)),
				"a caller the server cannot name must be refused")
			require.NotEqual(t, http.StatusTooManyRequests, serve(known, publicOperationRequest(t, schemas, op)),
				"a visitor's first request must pass the limit")
		})
	}
	for id := range publicOperations {
		require.Contains(t, api.operations, id, "publicOperations lists an operation that is gone")
	}
}
