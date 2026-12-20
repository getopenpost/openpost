package handlers

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/models"
	servicecrypto "github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/workflows"
	"github.com/stretchr/testify/require"
)

func TestWorkspaceCreateRetries(t *testing.T) {
	t.Parallel()
	db := workflowHandlerDB(t)
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	NewWorkflowHandler(workflows.NewService(db, nil, servicecrypto.NewTokenEncryptor("sample")), workflowSummaryScopeSession{}).RegisterRoutes(api)
	NewSocialSetHandler(db, workflowSummaryScopeSession{}).RegisterRoutes(api)
	post := func(scope, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/"+path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+scope)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Idempotency-Key", "retry-after-timeout")
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, req)
		return rec
	}
	cases := []struct{ table, path, body, change string }{
		{"workflows", "workflows?workspace_id=ws", `{"name":"Launch","description":"","expected_revision":0,"definition":{"schema":1,"source":{"kind":"manual"},"steps":[{"id":"draft","kind":"create_draft","name":"Draft","inputs":{"text":{"reference":"source.body"}}}]}}`, "Launch"},
		{"workflow_connections", "workflow-connections?workspace_id=ws", `{"name":"GitHub","token":"sample-secret-value"}`, "sample-secret-value"},
		{"social_sets", "social-sets", `{"workspace_id":"ws","name":"Launch","is_default":true,"accounts":[{"social_account_id":"account"}]}`, "Launch"},
	}
	for _, tc := range cases {
		t.Run(tc.table, func(t *testing.T) {
			// A client may retry before the original response arrives.
			pending := make(chan *httptest.ResponseRecorder, 1)
			go func() { pending <- post("api:write", tc.path, tc.body) }()
			second := post("api:write", tc.path, tc.body)
			first := <-pending
			require.Equal(t, http.StatusOK, first.Code, first.Body.String())
			require.Equal(t, http.StatusOK, second.Code, second.Body.String())
			require.NotContains(t, first.Body.String(), "sample-secret-value")
			var created struct {
				ID string `json:"id"`
			}
			require.NoError(t, json.Unmarshal(first.Body.Bytes(), &created))
			require.NotEmpty(t, created.ID)
			require.JSONEq(t, first.Body.String(), second.Body.String())
			denied := post("api:read", tc.path, tc.body)
			require.Equal(t, http.StatusForbidden, denied.Code, denied.Body.String())
			changed := post("api:write", tc.path, strings.Replace(tc.body, tc.change, "Different", 1))
			require.Equal(t, http.StatusConflict, changed.Code, changed.Body.String())
			count, err := db.NewSelect().Table(tc.table).Count(t.Context())
			require.NoError(t, err)
			require.Equal(t, int64(1), count)
			var receipt string
			require.NoError(t, db.NewSelect().Table("idempotency_records").Column("response_json").Where("resource_id = ?", created.ID).Scan(t.Context(), &receipt))
			require.NotContains(t, receipt, "sample-secret-value")
		})
	}
	_, err := db.NewDelete().Model((*models.WorkspaceMember)(nil)).Where("workspace_id = ?", "ws").Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewDelete().Model((*models.OrganizationMember)(nil)).Where("organization_id = ?", "org").Exec(t.Context())
	require.NoError(t, err)
	for _, tc := range cases {
		response := post("api:write", tc.path, tc.body)
		require.Equal(t, http.StatusForbidden, response.Code, response.Body.String())
	}
}
