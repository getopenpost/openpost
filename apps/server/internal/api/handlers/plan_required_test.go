package handlers

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/stretchr/testify/require"
)

// Not parallel: the plan rule is on for the whole process while this runs.
func TestWorkspaceWithoutAPlanAnswersPlanRequired(t *testing.T) {
	workspaceaccess.RequirePlans(true)
	t.Cleanup(func() { workspaceaccess.RequirePlans(false) })
	srv := newWorkspaceTestServer(t, entitlements.NewSelfHostedService())
	seedWorkspaceUserAndMember(t, srv.db, "user-1", "user@example.com", models.WorkspaceRoleAdmin)
	compose := func() (int, string) {
		response := srv.postJSON(t, "/api/v1/workspaces/ws-1/setup/composition", map[string]any{"signal": "text", "origin_key": "origin-signal-0001"}, "web-token")
		var problem struct {
			Code string `json:"code"`
		}
		_ = json.Unmarshal(response.Body.Bytes(), &problem)
		return response.Code, problem.Code
	}
	planRequired := func() bool {
		workspaces, err := appReadModel{db: srv.db}.workspaces(t.Context(), "user-1")
		require.NoError(t, err)
		require.Len(t, workspaces, 1)
		return workspaces[0].PlanRequired
	}

	status, code := compose()
	require.Equal(t, http.StatusPaymentRequired, status)
	require.Equal(t, "plan_required", code)
	require.True(t, planRequired())

	now := time.Now().UTC()
	_, err := srv.db.NewInsert().Model(&models.BillingSubscription{OrganizationID: "org-1", Provider: models.BillingProviderPaddle, ProviderSubscriptionID: "sub_1", Status: "trialing", PlanID: "founder", ProviderUpdatedAt: now, CreatedAt: now, UpdatedAt: now}).Exec(t.Context())
	require.NoError(t, err)
	status, _ = compose()
	require.Equal(t, http.StatusOK, status)
	require.False(t, planRequired())
}
