package handlers

import (
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/google/uuid"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/services/feedback"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestOwnerInboxRoutes(t *testing.T) {
	db := testdb.New(t)
	_, err := db.ExecContext(t.Context(), `INSERT INTO users (id,email,username,is_admin,email_verified_at)
 VALUES ('user-1','owner@example.test','operator',true,now()),('customer','person@example.test','customer',false,now())`)
	require.NoError(t, err)
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	chat := feedback.NewService(db, feedback.Config{Hosted: true, OwnerInbox: true}, nil)
	h := &OwnerHandler{db: db, auth: cliAuthBrowserAuthenticator{}, edition: "cloud", ownerID: "user-1", feedback: chat}
	h.registerInbox(api)
	call := func(method, path, body string, status int) string {
		t.Helper()
		r := httptest.NewRequestWithContext(t.Context(), method, "/api/v1/admin/owner/inbox"+path, strings.NewReader(body))
		r.Header.Set("Authorization", "Bearer web-token")
		r.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, r)
		require.Equal(t, status, rec.Code, rec.Body.String())
		require.Contains(t, rec.Header().Get("Cache-Control"), "no-store")
		return rec.Body.String()
	}
	require.Contains(t, call("GET", "?status=customers&q=person", "", 200), "person@example.test")
	note := fmt.Sprintf(`{"request_id":"%s","text":"Never send this"}`, uuid.NewString())
	call("POST", "/customer/notes", note, 204)
	require.Contains(t, call("GET", "/customer", "", 200), "Never send this")
	require.NotContains(t, call("GET", "", "", 200), "Never send this")
	send := fmt.Sprintf(`{"request_id":"%s","text":"Checking in"}`, uuid.NewString())
	for range 2 {
		call("POST", "/customer/messages", send, 204)
	}
	call("PATCH", "/customer", `{"priority":"urgent"}`, 204)
	require.Contains(t, call("GET", "?status=waiting&priority=urgent", "", 200), "Checking in")
	history, err := chat.Conversation(t.Context(), "customer", 0)
	require.NoError(t, err)
	require.Len(t, history.Messages, 1)
	require.Equal(t, "Checking in", history.Messages[0].Text)
	h.ownerID = "another-operator"
	call("GET", "/customer", "", 403)
	call("POST", "/customer/messages", send, 403)
	call("POST", "/customer/notes", note, 403)
	call("PATCH", "/customer", `{"priority":"low"}`, 403)
	h.ownerID = "user-1"
	h.edition = "self-hosted"
	call("GET", "", "", 403)
}
