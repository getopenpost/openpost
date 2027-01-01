package handlers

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
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/services/workflows"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/stretchr/testify/require"
)

func TestWorkflowPreviewAndNodeTestSizeBudgetsOverHTTP(t *testing.T) {
	t.Parallel()
	db := workflowHandlerDB(t)
	service := workflows.NewService(db, newTestWorkflowActions(NewPublicationHandler(db, workflowSession{}, nil)), nil)
	actor := workspaceaccess.ActorFacts{UserID: "user", SessionID: "session"}

	templateWf, err := service.Save(t.Context(), actor, "ws", "", workflows.SaveRequest{
		Name: "Template workflow",
		Definition: workflows.Definition{
			Schema: 1,
			Source: workflows.Source{Kind: "manual"},
			Steps: []workflows.Step{{
				ID:     "fmt",
				Kind:   workflows.KindText,
				Inputs: map[string]workflows.Value{"operation": {Literal: "trim"}, "text": {Literal: strings.Repeat("{{source.body}}", 20)}},
			}},
		},
	})
	require.NoError(t, err)

	replaceWf, err := service.Save(t.Context(), actor, "ws", "", workflows.SaveRequest{
		Name: "Replace workflow",
		Definition: workflows.Definition{
			Schema: 1,
			Source: workflows.Source{Kind: "manual"},
			Steps: []workflows.Step{{
				ID:   "replace",
				Kind: workflows.KindText,
				Inputs: map[string]workflows.Value{
					"operation":   {Literal: "replace"},
					"text":        {Reference: "source.body"},
					"find":        {Literal: "a"},
					"replacement": {Literal: strings.Repeat("x", 1000)},
				},
			}},
		},
	})
	require.NoError(t, err)

	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	NewWorkflowHandler(service, workflowSession{}).RegisterRoutes(api)

	post := func(path string, body any) *httptest.ResponseRecorder {
		raw, marshalErr := json.Marshal(body)
		require.NoError(t, marshalErr)
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1"+path, bytes.NewReader(raw))
		req.Header.Set("Authorization", "Bearer session")
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, req)
		return rec
	}

	// Oversized node test returns 400 Bad Request directly.
	rec := post("/workflows/"+templateWf.ID+"/test-node?workspace_id=ws", map[string]any{
		"expected_revision": templateWf.Revision,
		"step_id":           "fmt",
		"data":              map[string]any{"source": map[string]any{"body": strings.Repeat("a", 20*1024)}},
	})
	require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), "256 KiB")

	// Oversized preview sample (> 64 KiB) returns 400 Bad Request directly.
	rec = post("/workflows/"+templateWf.ID+"/runs?workspace_id=ws", map[string]any{
		"expected_revision": templateWf.Revision,
		"mode":              "preview",
		"source":            map[string]any{"body": strings.Repeat("a", 70*1024)},
	})
	require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), "too large")

	// Preview runs whose steps exceed input or transform budgets end as failed runs.
	for _, tc := range []struct {
		name, wfID string
		revision   int
		body       string
		wantError  string
	}{
		{"template expansion", templateWf.ID, templateWf.Revision, strings.Repeat("a", 20*1024), "resolved field exceeds the 256 KiB limit"},
		{"text replace", replaceWf.ID, replaceWf.Revision, strings.Repeat("a", 400), "step output exceeds the 256 KiB limit"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			resp := post("/workflows/"+tc.wfID+"/runs?workspace_id=ws", map[string]any{
				"expected_revision": tc.revision,
				"mode":              "preview",
				"source":            map[string]any{"body": tc.body},
			})
			require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
			var run workflows.Run
			require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &run))
			require.NoError(t, service.HandleJob(t.Context(), jobregistry.TypeWorkflowRun, `{"run_id":"`+run.ID+`"}`))
			final, err := service.GetRun(t.Context(), actor, "ws", run.ID)
			require.NoError(t, err)
			require.Equal(t, workflows.StateFailed, final.State)
			require.Equal(t, tc.wantError, final.Error)
		})
	}

	// Counter cases: legitimate preview and node test succeed with 200 OK.
	rec = post("/workflows/"+templateWf.ID+"/runs?workspace_id=ws", map[string]any{
		"expected_revision": templateWf.Revision,
		"mode":              "preview",
		"source":            map[string]any{"body": "ok"},
	})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	rec = post("/workflows/"+templateWf.ID+"/test-node?workspace_id=ws", map[string]any{
		"expected_revision": templateWf.Revision,
		"step_id":           "fmt",
		"data":              map[string]any{"source": map[string]any{"body": "ok"}},
	})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
}
