package handlers

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/services/appbranding"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/stretchr/testify/require"
)

func newBrandingTestServer(t *testing.T) *echo.Echo {
	t.Helper()
	e, db, api := newThemeTestServer(t)
	NewAppBrandingHandler(db, themeTestAuthenticator{}, mediastore.NewLocalStorage(t.TempDir(), "/unused")).RegisterRoutes(api)
	return e
}

func brandingResponse(t *testing.T, e *echo.Echo, token, method, path string, body any) appbranding.Settings {
	t.Helper()
	response := themeRequestAs(t, e, token, method, path, body)
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	var settings appbranding.Settings
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &settings))
	return settings
}

func TestAppBrandingHTTPOrganizationBrandingReplacesOpenPostOnlyWhenEnabled(t *testing.T) {
	t.Parallel()
	e := newBrandingTestServer(t)
	root := "/api/v1/app-branding/workspace-1"
	initial := brandingResponse(t, e, "viewer-token", http.MethodGet, root, nil)
	require.Equal(t, "OpenPost", initial.Effective.DisplayName)
	require.Equal(t, "Themes", initial.Organization.DisplayName, "the organization name is the starting brand name")
	require.False(t, initial.Enabled)
	require.False(t, initial.CanManage)
	require.True(t, brandingResponse(t, e, "web-token", http.MethodGet, root, nil).CanManage)

	body := map[string]any{"expected_revision": 0, "enabled": true, "profile": map[string]any{"display_name": "Studio Social"}}
	for _, token := range []string{"viewer-token", "workspace-admin-token"} {
		denied := themeRequestAs(t, e, token, http.MethodPut, root, body)
		require.Equal(t, http.StatusForbidden, denied.Code, "only organization owners and admins change branding")
	}
	saved := brandingResponse(t, e, "web-token", http.MethodPut, root, body)
	require.Equal(t, "Studio Social", saved.Effective.DisplayName)
	require.Equal(t, 1, saved.Revision)
	require.Equal(t, "Studio Social", brandingResponse(t, e, "workspace-admin-token", http.MethodGet, root, nil).Effective.DisplayName)

	stale := themeRequest(t, e, http.MethodPut, root, body)
	require.Equal(t, http.StatusConflict, stale.Code)

	off := brandingResponse(t, e, "web-token", http.MethodPut, root, map[string]any{"expected_revision": 1, "enabled": false, "profile": map[string]any{"display_name": "Studio Social"}})
	require.Equal(t, "OpenPost", off.Effective.DisplayName)
	require.Equal(t, "Studio Social", off.Organization.DisplayName, "turning branding off keeps it for later")

	denied := themeRequest(t, e, http.MethodGet, "/api/v1/app-branding/other-workspace", nil)
	require.Equal(t, http.StatusForbidden, denied.Code)
}

func TestAppBrandingHTTPLogoIsValidatedAndPrivateWhileOff(t *testing.T) {
	t.Parallel()
	e, db, api := newThemeTestServer(t)
	NewAppBrandingHandler(db, themeTestAuthenticator{}, mediastore.NewLocalStorage(t.TempDir(), "/unused")).RegisterRoutes(api)
	root := "/api/v1/app-branding/workspace-1"
	logo := map[string]any{"content_base64": base64.StdEncoding.EncodeToString(handlerPNG(t, 32, 32))}
	on := brandingResponse(t, e, "web-token", http.MethodPut, root, map[string]any{"expected_revision": 0, "enabled": true, "profile": map[string]any{"display_name": "Studio", "logo": logo}})
	require.NotNil(t, on.Effective.Logo)
	response := themeRequestAs(t, e, "viewer-token", http.MethodGet, on.Effective.Logo.URL, nil)
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	require.Equal(t, "image/png", response.Header().Get("Content-Type"))
	require.Equal(t, "private, no-store", response.Header().Get("Cache-Control"))

	off := brandingResponse(t, e, "web-token", http.MethodPut, root, map[string]any{"expected_revision": 1, "enabled": false, "profile": map[string]any{"display_name": "Studio", "logo": map[string]any{"id": on.Effective.Logo.ID}}})
	require.Equal(t, on.Effective.Logo.ID, off.Organization.Logo.ID, "keeping the logo retains the same image")
	require.Nil(t, brandingResponse(t, e, "viewer-token", http.MethodGet, root, nil).Organization.Logo)
	denied := themeRequestAs(t, e, "viewer-token", http.MethodGet, on.Effective.Logo.URL, nil)
	require.Equal(t, http.StatusForbidden, denied.Code, "a switched-off logo is private to administrators")
	response = themeRequest(t, e, http.MethodGet, off.Organization.Logo.URL, nil)
	require.Equal(t, http.StatusOK, response.Code, "administrators preview the logo before turning it on")

	for _, profile := range []map[string]any{
		{"display_name": "Invalid", "logo": map[string]any{"content_base64": base64.StdEncoding.EncodeToString([]byte("<svg onload='alert(1)'/>"))}},
		{"display_name": "Invalid", "logo": map[string]any{"content_base64": base64.StdEncoding.EncodeToString(handlerPNG(t, 64, 32))}},
		{"display_name": "Bad\nName"},
	} {
		invalid := themeRequest(t, e, http.MethodPut, root, map[string]any{"expected_revision": 2, "enabled": true, "profile": profile})
		require.Equal(t, http.StatusBadRequest, invalid.Code, invalid.Body.String())
	}
	foreign := themeRequest(t, e, http.MethodPut, root, map[string]any{"expected_revision": 2, "enabled": true, "profile": map[string]any{"display_name": "Studio", "logo": map[string]any{"id": "7d9f2c1e-0000-4000-8000-000000000000"}}})
	require.Equal(t, http.StatusForbidden, foreign.Code, "only the current logo can be kept by id")

	removed := brandingResponse(t, e, "web-token", http.MethodPut, root, map[string]any{"expected_revision": 2, "enabled": true, "profile": map[string]any{"display_name": "Studio"}})
	require.Nil(t, removed.Effective.Logo)
	var payloads []string
	require.NoError(t, db.NewSelect().Table("jobs").Column("payload").Scan(t.Context(), &payloads))
	require.Contains(t, strings.Join(payloads, "\n"), "app-branding/org-1/"+on.Effective.Logo.ID+".png", "removing the logo queues cleanup of its exact image")
}
