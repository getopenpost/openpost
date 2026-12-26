package handlers

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestInstanceAISpend(t *testing.T) {
	t.Parallel()
	const path = "/api/v1/admin/ai-spend"
	srv := newInstanceAdminTestServer(t, true, browserSessionTestAuthenticator())
	for _, sql := range []string{
		`INSERT INTO editor_ai_calls (id, organization_id, workspace_id, user_id, project_id, run_id, step, requested_model, operation, state, cost_microusd, created_at) VALUES
 ('1','organization-1','workspace-1','user-2','project','image:1',1,'image','generate','completed',400000,'2026-07-28 00:00'),
 ('2','organization-1','workspace-2','user-2','','text:1',1,'luna','post_rewrite','failed',NULL,'2026-07-27 23:59'),
 ('3','organization-1','workspace-2','user-3','','text:2',1,'luna','post_rewrite','completed',900000,'2026-06-01')`,
		`INSERT INTO decision_ai_calls (id, organization_id, workspace_id, user_id, feature, operation, attempt_key, requested_model, question_count, state, cost_microusd, created_at) VALUES
 ('4','organization-1','workspace-1','user-3','workflows','ai_router','run:step','jev',1,'completed',500,'2026-07-28 08:00+00'),
 ('5','organization-1','workspace-1',NULL,'inbox_comment_triage','assess','5','jev',1,'completed',0,'2026-07-28 09:00+00')`,
		`INSERT INTO workflow_ai_usage (id,workspace_id,user_id,workflow_id,run_id,step_id,kind,model,cost_usd,state,created_at) VALUES
 ('run:step','workspace-1','user-3','workflow','run','step','ai_router','jev',0.0005,'succeeded','2026-07-28 08:00'),
 ('run:text','workspace-1','user-3','workflow','run','text','ai_text','luna',0.003001,'succeeded','2026-07-28 09:00')`,
	} {
		_, err := srv.db.ExecContext(t.Context(), sql)
		require.NoError(t, err)
	}
	read := func(query string) map[string]any {
		resp := srv.get(t, path+query, "web-token")
		require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
		require.Equal(t, "no-store", resp.Header().Get("Cache-Control"))
		var data map[string]any
		require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &data))
		return data
	}
	users := read("?group=user")
	require.Equal(t, 5., users["calls"])
	require.Equal(t, 403501., users["cost_microusd"])
	require.Equal(t, 1., users["unpriced"])
	rows := users["rows"].([]any)
	require.Len(t, rows, 3)
	require.Equal(t, "newest@example.com", rows[0].(map[string]any)["label"])
	require.Equal(t, 2., rows[1].(map[string]any)["calls"])
	require.Equal(t, 0., rows[2].(map[string]any)["unpriced"])
	features := read("?user_id=user-2&days=1")
	require.Equal(t, 1., features["calls"])
	require.Equal(t, "image_generate", features["rows"].([]any)[0].(map[string]any)["label"])
	require.Equal(t, 2., read("?group=day")["groups"])
	require.Equal(t, 3., read("?group=model")["groups"])
	require.Empty(t, read("?user_id=missing")["rows"])
	require.Equal(t, http.StatusUnprocessableEntity, srv.get(t, path+"?days=999", "web-token").Code)
}

func TestInstanceAISpendPermissions(t *testing.T) {
	t.Parallel()
	for _, srv := range []*instanceAdminTestServer{
		newInstanceAdminTestServer(t, false, browserSessionTestAuthenticator()),
		newInstanceAdminTestServer(t, true, unboundCLIFullTestAuthenticator()),
	} {
		require.Equal(t, http.StatusForbidden, srv.get(t, "/api/v1/admin/ai-spend", "web-token").Code)
	}
}
