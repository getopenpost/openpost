package handlers

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/stretchr/testify/require"
)

func TestNextSlotSuggestsATimeBeforeAnyScheduleExists(t *testing.T) {
	t.Parallel()
	srv := newWorkspaceTestServer(t, entitlements.NewSelfHostedService())
	seedWorkspaceUserAndMember(t, srv.db, "user-1", "user@example.com", models.WorkspaceRoleAdmin)
	for _, model := range []any{(*models.PostingSchedule)(nil), (*models.Publication)(nil)} {
		_, err := srv.db.NewCreateTable().Model(model).IfNotExists().Exec(t.Context())
		require.NoError(t, err)
	}
	handler := NewPostingScheduleHandler(srv.db, testAuthenticator{})
	handler.GetNextAvailableSlot(srv.api)

	response := srv.getJSON(t, "/api/v1/posting-schedules/next-slot?workspace_id=ws-1", "web-token")
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	var body struct {
		SlotTime string `json:"slot_time"`
	}
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &body))
	require.NotEmpty(t, body.SlotTime, "a new workspace can queue its first post")
	slot, err := time.Parse(time.RFC3339, body.SlotTime)
	require.NoError(t, err)
	require.True(t, slot.After(time.Now()), "the suggested slot is in the future")
	require.Contains(t, []int{8, 12, 18}, slot.Hour(), "the slot is one of the suggested daily times")
}
