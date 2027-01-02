package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/handlers"
	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/diagnostics"
	"github.com/stretchr/testify/require"
)

func TestEveryReadDuringADatabaseOutageSaysSoAndIsOneReport(t *testing.T) {
	t.Parallel()
	// Nothing listens on this port.
	db, err := database.Open("postgres://openpost@127.0.0.1:1/openpost?sslmode=disable", "all")
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, db.Close()) })
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), OpenAPIConfig("test"))
	handlers.NewEditorAgentHandler(db, browserAuthenticator{}).RegisterRoutes(api)

	paths := []string{"/api/v1/editor-agent/sessions/one/next?wait_ms=0&epoch=1", "/api/v1/editor-agent/sessions/two/requests/one?epoch=1"}
	reports := make([]diagnostics.Report, 0, len(paths))
	for _, path := range paths {
		ctx := diagnostics.WithResponseTracking(t.Context())
		request := httptest.NewRequestWithContext(ctx, http.MethodGet, path, nil)
		request.Header.Set("Authorization", "Bearer editor")
		response := httptest.NewRecorder()
		e.ServeHTTP(response, request)
		var problem struct{ Code, Detail string }
		require.NoError(t, json.Unmarshal(response.Body.Bytes(), &problem), response.Body.String())
		require.GreaterOrEqual(t, response.Code, 500, response.Body.String())
		require.Equal(t, "database_unavailable", problem.Code)
		require.Equal(t, "OpenPost cannot reach its database right now. Try again in a moment.", problem.Detail)
		report, reported := diagnostics.RequestReport(ctx, http.MethodGet, path, response.Code, nil)
		require.True(t, reported)
		reports = append(reports, report)
	}
	// Equal reports are counted as one.
	require.Len(t, reports, 2)
	require.Equal(t, reports[0], reports[1])
}
