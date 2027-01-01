package handlers

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/updatestatus"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestUpdateStatusAuthorization(t *testing.T) {
	t.Parallel()

	for _, test := range []struct {
		name          string
		isAdmin       bool
		authenticator func() middleware.Authenticator
		token         string
		want          string
	}{
		{
			name:          "non-admin browser session",
			isAdmin:       false,
			authenticator: browserSessionTestAuthenticator,
			token:         "web-token",
			want:          "instance admin role required",
		},
		{
			name:    "workspace-scoped credential",
			isAdmin: true,
			authenticator: func() middleware.Authenticator {
				return workspaceTestAuthenticator{
					"scoped-token": {
						UserID: "user-1", Email: "user@example.com", WorkspaceID: "ws-1", SessionID: "browser-session",
					},
				}
			},
			token: "scoped-token",
			want:  "API tokens cannot.",
		},
		{
			name:          "unscoped CLI bearer token",
			isAdmin:       true,
			authenticator: unboundCLIFullTestAuthenticator,
			token:         "web-token",
			want:          "API tokens cannot.",
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()

			e := newUpdateStatusTestServer(t, test.isAdmin, test.authenticator())
			resp := updateStatusRequest(t, e, test.token)

			require.Equal(t, http.StatusForbidden, resp.Code, resp.Body.String())
			require.Contains(t, resp.Body.String(), test.want)
		})
	}
}

func newUpdateStatusTestServer(t *testing.T, isAdmin bool, authenticator middleware.Authenticator) *echo.Echo {
	t.Helper()

	db := testdb.New(t)
	_, err := db.NewInsert().Model(&models.User{
		ID:           "user-1",
		Email:        "user@example.com",
		PasswordHash: "hash",
		IsAdmin:      isAdmin,
		CreatedAt:    time.Now().UTC(),
	}).Exec(context.Background())
	require.NoError(t, err)

	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	service := updatestatus.NewService(updatestatus.Options{
		Enabled:        false,
		RunningVersion: "v1.2.3",
		RunningBuild:   "abc123",
	})
	NewUpdateStatusHandler(db, authenticator, service, nil).RegisterRoutes(api)
	return e
}

func updateStatusRequest(t *testing.T, e *echo.Echo, token string) *httptest.ResponseRecorder {
	t.Helper()

	req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1/admin/update-status", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	return rec
}
