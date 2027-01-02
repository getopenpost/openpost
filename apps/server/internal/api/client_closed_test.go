package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/handlers"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/operational/logging"
	"github.com/openpost/backend/internal/pgnotify/pgnotifytest"
	"github.com/openpost/backend/internal/services/editoragent"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type browserAuthenticator struct{}

func (browserAuthenticator) AuthenticateBearer(_ context.Context, token string) (*middleware.Principal, error) {
	return &middleware.Principal{UserID: token, Email: token + "@example.test", SessionID: "session-" + token}, nil
}

// captureLogs collects the process log as text. Tests using it cannot run in parallel.
func captureLogs(t *testing.T) *bytes.Buffer {
	t.Helper()
	logs := new(bytes.Buffer)
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(logs, nil)))
	t.Cleanup(func() { slog.SetDefault(previous) })
	return logs
}

func newEditorAgentServer(t *testing.T) (*echo.Echo, *bun.DB, *editoragent.Session) {
	t.Helper()
	InstallProblemDetails()
	db := pgnotifytest.New(t)
	for _, statement := range []string{
		"INSERT INTO users (id, email) VALUES ('editor', 'editor@example.test'), ('stranger', 'stranger@example.test')",
		"INSERT INTO workspaces (id, name) VALUES ('workspace', 'Workspace')",
		"INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('workspace', 'editor', 'editor')",
		"INSERT INTO user_sessions (id, user_id, expires_at) VALUES ('session-editor', 'editor', now() + interval '1 hour')",
	} {
		_, err := db.ExecContext(t.Context(), statement)
		require.NoError(t, err)
	}
	session, err := editoragent.NewRelay(db).Register(t.Context(), "workspace", workspaceaccess.ActorFacts{UserID: "editor", SessionID: "session-editor"}, editoragent.RegisterInput{
		ProjectID: "project", EditorKind: "video", TabID: "tab",
	})
	require.NoError(t, err)
	e := echo.New()
	e.Use(logging.RequestLogger())
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), OpenAPIConfig("1.0.0"))
	handlers.NewEditorAgentHandler(db, browserAuthenticator{}).RegisterRoutes(api)
	return e, db, session
}

func serveAs(ctx context.Context, e *echo.Echo, user, method, path string) *httptest.ResponseRecorder {
	request := httptest.NewRequestWithContext(ctx, method, path, nil)
	request.Header.Set("Authorization", "Bearer "+user)
	response := httptest.NewRecorder()
	e.ServeHTTP(response, request)
	return response
}

func TestEditorLongPollLeftByTheBrowserIsNotAServerError(t *testing.T) {
	e, db, session := newEditorAgentServer(t)
	logs := captureLogs(t)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	queueRead := testdb.AfterQuery(db, "editor_agent_requests")
	go func() {
		select {
		case <-queueRead:
		case <-t.Context().Done():
		}
		cancel()
	}()

	response := serveAs(ctx, e, "editor", http.MethodGet,
		"/api/v1/editor-agent/sessions/"+session.ID+"/next?wait_ms=25000&epoch="+session.Epoch)

	require.ErrorIs(t, ctx.Err(), context.Canceled)
	require.Equal(t, middleware.StatusClientClosedRequest, response.Code, response.Body.String())
	require.NotContains(t, logs.String(), "level=ERROR")
}

func TestEditorLongPollReportsADatabaseFailure(t *testing.T) {
	e, db, session := newEditorAgentServer(t)
	_, err := db.ExecContext(t.Context(), "ALTER TABLE editor_agent_requests RENAME TO missing_requests")
	require.NoError(t, err)
	logs := captureLogs(t)

	response := serveAs(t.Context(), e, "editor", http.MethodGet,
		"/api/v1/editor-agent/sessions/"+session.ID+"/next?wait_ms=25000&epoch="+session.Epoch)

	require.Equal(t, http.StatusInternalServerError, response.Code, response.Body.String())
	require.NotContains(t, response.Body.String(), "editor_agent_requests")
	require.Contains(t, logs.String(), "level=ERROR")
	require.Contains(t, logs.String(), "editor_agent_requests")
}

func TestClosingAnEditorSessionAgainSucceedsOnlyForItsOwner(t *testing.T) {
	e, db, session := newEditorAgentServer(t)
	remove := func(user, id, epoch string) *httptest.ResponseRecorder {
		return serveAs(t.Context(), e, user, http.MethodDelete, "/api/v1/editor-agent/sessions/"+id+"?epoch="+epoch)
	}

	require.Equal(t, http.StatusNotFound, remove("stranger", session.ID, session.Epoch).Code)
	require.Equal(t, http.StatusNotFound, remove("editor", "unknown", session.Epoch).Code)
	relay := editoragent.NewRelay(db)
	_, err := relay.ActiveSession(t.Context(), session.ID, "workspace")
	require.NoError(t, err, "a refused close leaves the session open")

	require.Equal(t, http.StatusOK, remove("editor", session.ID, session.Epoch).Code)
	require.Equal(t, http.StatusOK, remove("editor", session.ID, session.Epoch).Code)

	// The reloaded tab registers before the old page's close arrives.
	reloaded, err := relay.Register(t.Context(), "workspace", workspaceaccess.ActorFacts{UserID: "editor", SessionID: "session-editor"}, editoragent.RegisterInput{
		ProjectID: "project", EditorKind: "video", TabID: "tab",
	})
	require.NoError(t, err)
	require.Equal(t, session.ID, reloaded.ID)
	late := remove("editor", session.ID, session.Epoch)
	require.Equal(t, http.StatusOK, late.Code, late.Body.String())
	require.Equal(t, http.StatusNotFound, remove("stranger", session.ID, session.Epoch).Code)
	_, err = relay.ActiveSession(t.Context(), session.ID, "workspace")
	require.NoError(t, err, "a late close must not end the reloaded tab's session")
}

func TestOnlyWorkTheClientCanceledIsAClosedRequest(t *testing.T) {
	InstallProblemDetails()
	canceled := fmt.Errorf("read posts: %w", context.Canceled)
	for name, tc := range map[string]struct {
		left   bool
		cause  error
		status int
		logged bool
	}{
		"client left":                             {left: true, cause: canceled, status: middleware.StatusClientClosedRequest},
		"work canceled while the client waits":    {cause: canceled, status: http.StatusInternalServerError, logged: true},
		"server timeout":                          {cause: context.DeadlineExceeded, status: http.StatusInternalServerError, logged: true},
		"unrelated failure after the client left": {left: true, cause: errors.New("disk is full"), status: http.StatusInternalServerError, logged: true},
	} {
		t.Run(name, func(t *testing.T) {
			logs := captureLogs(t)
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			e := echo.New()
			e.Use(logging.RequestLogger())
			api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), OpenAPIConfig("1.0.0"))
			huma.Register(api, huma.Operation{OperationID: "work", Method: http.MethodGet, Path: "/work"},
				func(context.Context, *struct{}) (*struct{}, error) {
					if tc.left {
						cancel()
					}
					return nil, tc.cause
				})
			response := serveAs(ctx, e, "editor", http.MethodGet, "/api/v1/work")
			require.Equal(t, tc.status, response.Code, response.Body.String())
			var problem struct{ Status int }
			require.NoError(t, json.Unmarshal(response.Body.Bytes(), &problem))
			require.Equal(t, tc.status, problem.Status)
			require.Equal(t, tc.logged, bytes.Contains(logs.Bytes(), []byte("level=ERROR")), logs.String())
		})
	}
}
