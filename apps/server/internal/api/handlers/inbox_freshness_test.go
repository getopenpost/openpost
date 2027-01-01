package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/pgnotify/pgnotifytest"
	"github.com/openpost/backend/internal/services/inboxchanges"
	messagingservice "github.com/openpost/backend/internal/services/messaging"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func openInboxPoll(t *testing.T) (*bun.DB, *echo.Echo, string) {
	t.Helper()
	db := pgnotifytest.New(t)
	ctx := t.Context()

	_, err := db.NewInsert().Model(&models.Organization{ID: "org-1", Name: "Inbox Org"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: "ws-1", OrganizationID: "org-1", Name: "Inbox Workspace"}).Exec(ctx)
	require.NoError(t, err)
	seedHandlerUsers(t, db, "user-1")
	_, err = db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "ws-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin}).Exec(ctx)
	require.NoError(t, err)

	_, err = db.NewInsert().Model(&models.UserSession{ID: "browser-session", UserID: "user-1", ExpiresAt: time.Now().Add(time.Hour)}).Exec(ctx)
	require.NoError(t, err)
	msgService := messagingservice.NewService(db, commentsTokenSource{}, nil)

	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("OpenPost Test", "1.0.0"))
	handler := NewEngagementMessagingHandler(workspaceTestAuthenticator{"web-token": {UserID: "user-1", SessionID: "browser-session"}}, msgService, nil)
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

	return db, e, "/api/v1/inbox/changes?workspace_id=ws-1&cursor=" + page.Cursor + "&wait_seconds=25"
}

func TestInboxChangesStopsAfterSignOut(t *testing.T) {
	t.Parallel()
	db, e, path := openInboxPoll(t)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	req := httptest.NewRequestWithContext(ctx, http.MethodGet, path, nil)
	req.Header.Set("Authorization", "Bearer web-token")
	rec := httptest.NewRecorder()
	waiting := testdb.AfterQuery(db, "inbox_heads")
	done := make(chan struct{})
	go func() { defer close(done); e.ServeHTTP(rec, req) }()
	select {
	case <-waiting:
	case <-done:
		t.Fatalf("poll stopped before sign-out: %s", rec.Body.String())
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	_, err := db.ExecContext(ctx, "UPDATE user_sessions SET revoked_at=now() WHERE id='browser-session'")
	require.NoError(t, err)
	require.NoError(t, db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		return inboxchanges.Append(ctx, tx, "ws-1", inboxchanges.Change{Kind: "engagement", EngagementID: "private-change"})
	}))
	<-done
	require.Equal(t, http.StatusForbidden, rec.Code)
	require.NotContains(t, rec.Body.String(), "private-change")
}

func TestInboxChangesReturnsClientClosedWhenClientCancelsLongPoll(t *testing.T) {
	t.Parallel()
	db, e, path := openInboxPoll(t)
	ctx := t.Context()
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
	pollReq := httptest.NewRequestWithContext(pollCtx, http.MethodGet, path, nil)
	pollReq.Header.Set("Authorization", "Bearer web-token")
	pollRec := httptest.NewRecorder()
	e.ServeHTTP(pollRec, pollReq)

	require.Equal(t, middleware.StatusClientClosedRequest, pollRec.Code, pollRec.Body.String())
}
