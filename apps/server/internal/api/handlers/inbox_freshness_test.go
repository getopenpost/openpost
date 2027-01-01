package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	messagingservice "github.com/openpost/backend/internal/services/messaging"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestInboxChangesReturnsClientClosedWhenClientCancelsLongPoll(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	ctx := t.Context()

	_, err := db.NewInsert().Model(&models.Organization{ID: "org-1", Name: "Inbox Org"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: "ws-1", OrganizationID: "org-1", Name: "Inbox Workspace"}).Exec(ctx)
	require.NoError(t, err)
	seedHandlerUsers(t, db, "user-1")
	_, err = db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "ws-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin}).Exec(ctx)
	require.NoError(t, err)

	msgService := messagingservice.NewService(db, commentsTokenSource{}, nil)

	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("OpenPost Test", "1.0.0"))
	handler := NewEngagementMessagingHandler(testAuthenticator{}, msgService, nil)
	handler.RegisterRoutes(api)

	// Initial poll without cursor returns a valid cursor immediately.
	firstReq := httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/v1/inbox/changes?workspace_id=ws-1&wait_seconds=0", nil)
	firstReq.Header.Set("Authorization", "Bearer web-token")
	firstRec := httptest.NewRecorder()
	e.ServeHTTP(firstRec, firstReq)
	require.Equal(t, http.StatusOK, firstRec.Code, firstRec.Body.String())

	var page struct {
		Cursor string `json:"cursor"`
	}
	require.NoError(t, json.Unmarshal(firstRec.Body.Bytes(), &page))
	require.NotEmpty(t, page.Cursor)

	// Long-poll with a client-canceled context must not fail with 500.
	pollCtx, cancel := context.WithCancel(ctx)
	headRead := testdb.AfterQuery(db, "inbox_heads")
	go func() {
		select {
		case <-headRead:
		case <-ctx.Done():
		}
		cancel()
	}()
	pollReq := httptest.NewRequestWithContext(pollCtx, http.MethodGet, "/api/v1/inbox/changes?workspace_id=ws-1&cursor="+page.Cursor+"&wait_seconds=25", nil)
	pollReq.Header.Set("Authorization", "Bearer web-token")
	pollRec := httptest.NewRecorder()
	e.ServeHTTP(pollRec, pollReq)

	require.Equal(t, middleware.StatusClientClosedRequest, pollRec.Code, pollRec.Body.String())
}
