package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/stretchr/testify/require"
)

type problemBody struct {
	Title  string `json:"title"`
	Status int    `json:"status"`
	Detail string `json:"detail"`
	Code   string `json:"code"`
	Error  string `json:"error"`
}

func decodeProblem(t *testing.T, rec *httptest.ResponseRecorder) problemBody {
	t.Helper()
	require.Equal(t, "application/problem+json", rec.Header().Get(echo.HeaderContentType), rec.Body.String())
	var body problemBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.Equal(t, rec.Code, body.Status)
	return body
}

func TestAPIErrorsAreProblemsWithStableCodes(t *testing.T) {
	t.Parallel()
	e := echo.New()
	e.HTTPErrorHandler = ProblemHTTPErrorHandler(e.DefaultHTTPErrorHandler)
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	type createInput struct {
		Body struct {
			Name string `json:"name" minLength:"1"`
		}
	}
	huma.Register(api, huma.Operation{OperationID: "create-thing", Method: http.MethodPost, Path: "/things"},
		func(context.Context, *createInput) (*struct{}, error) {
			return nil, huma.Error404NotFound("thing not found")
		})
	e.POST("/api/v1/upload", func(echo.Context) error {
		return echo.NewHTTPError(http.StatusRequestEntityTooLarge, "upload is too large")
	})
	e.GET("/api/v1/legacy", func(c echo.Context) error {
		return writeProblem(c, http.StatusConflict, "busy", "another operation is in progress")
	})
	e.GET("/media/:id", func(echo.Context) error { return echo.NewHTTPError(http.StatusNotFound, "media not found") })

	serve := func(method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequestWithContext(t.Context(), method, path, strings.NewReader(body))
		req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, req)
		return rec
	}

	tests := []struct {
		name, method, path, body string
		status                   int
		code, detail             string
	}{
		{"huma helper", http.MethodPost, "/api/v1/things", `{"name":"launch"}`, http.StatusNotFound, "not_found", "thing not found"},
		{"request validation", http.MethodPost, "/api/v1/things", `{"name":""}`, http.StatusUnprocessableEntity, "validation_failed", "validation failed"},
		{"echo error on an API route", http.MethodPost, "/api/v1/upload", "", http.StatusRequestEntityTooLarge, "payload_too_large", "upload is too large"},
		{"unknown API route", http.MethodGet, "/api/v1/missing", "", http.StatusNotFound, "not_found", "Not Found"},
		{"Echo route with a domain code", http.MethodGet, "/api/v1/legacy", "", http.StatusConflict, "busy", "another operation is in progress"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			rec := serve(tc.method, tc.path, tc.body)
			require.Equal(t, tc.status, rec.Code, rec.Body.String())
			problem := decodeProblem(t, rec)
			require.Equal(t, tc.code, problem.Code)
			require.Equal(t, tc.detail, problem.Detail)
			require.Equal(t, http.StatusText(tc.status), problem.Title)
		})
	}

	t.Run("Echo problems keep the legacy error member", func(t *testing.T) {
		require.Equal(t, "another operation is in progress", decodeProblem(t, serve(http.MethodGet, "/api/v1/legacy", "")).Error)
	})
	t.Run("media routes keep their own errors", func(t *testing.T) {
		rec := serve(http.MethodGet, "/media/abc", "")
		require.Equal(t, http.StatusNotFound, rec.Code)
		require.JSONEq(t, `{"message":"media not found"}`, rec.Body.String())
	})
}

func TestWorkspaceAccessDenialsCarryLevelSpecificCodes(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	ctx := t.Context()
	_, err := srv.db.ExecContext(ctx, "UPDATE workspace_members SET role = 'viewer' WHERE workspace_id = 'ws-1' AND user_id = 'user-1'")
	require.NoError(t, err)

	require.NoError(t, requireWorkspaceLevel(ctx, srv.db, "ws-1", "user-1", workspaceaccess.LevelRead))
	for _, tc := range []struct {
		name, workspaceID, level string
		status                   int
		code                     string
	}{
		{"missing workspace", " ", "read", http.StatusBadRequest, problemWorkspaceIDRequired},
		{"viewer editing", "ws-1", "edit", http.StatusForbidden, problemWorkspaceRoleRequired},
		{"viewer administering", "ws-1", "administer", http.StatusForbidden, problemWorkspaceRoleRequired},
		{"non-member", "ws-other", "read", http.StatusForbidden, problemWorkspaceAccessDenied},
		{"non-member editing", "ws-other", "edit", http.StatusForbidden, problemWorkspaceAccessDenied},
	} {
		t.Run(tc.name, func(t *testing.T) {
			err := requireWorkspaceLevel(ctx, srv.db, tc.workspaceID, "user-1", workspaceaccess.Level(tc.level))
			var problem *ErrorModel
			require.ErrorAs(t, err, &problem)
			require.Equal(t, tc.status, problem.Status)
			require.Equal(t, tc.code, problem.Code)
			require.NotEmpty(t, problem.Detail)
		})
	}
}
