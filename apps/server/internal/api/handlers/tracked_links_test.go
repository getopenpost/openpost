package handlers

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/openpost/backend/internal/services/trackedlinks"
	"github.com/stretchr/testify/require"
)

func TestTrackedLinksHTTPScopesAndLifecycle(t *testing.T) {
	t.Parallel()
	e, db, api := newThemeTestServer(t)
	RegisterTrackedLinkRoutes(api, db, themeTestAuthenticator{}, trackedlinks.Config{SharedHost: "opn.example.net", CNAME: "links.example.net", Hosted: true})
	RegisterLinkReportRoutes(api, db, themeTestAuthenticator{})
	root := "/api/v1/workspaces/workspace-1/links"
	body := map[string]any{"request_id": "r1", "links": []map[string]any{{"destination": "https://studio.example.com/launch"}}}

	require.Equal(t, http.StatusForbidden, themeRequestAs(t, e, "viewer-token", http.MethodPost, root, body).Code)
	require.Equal(t, http.StatusForbidden, themeRequest(t, e, http.MethodPost, "/api/v1/workspaces/other/links", body).Code)
	response := themeRequest(t, e, http.MethodPost, root, body)
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	var created struct {
		Links []trackedlinks.TrackedLink `json:"links"`
	}
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &created))
	require.Len(t, created.Links, 1)
	link := created.Links[0]

	update := map[string]any{"destination": link.Destination, "title": "Launch", "revision": 1, "status": "paused"}
	require.Equal(t, http.StatusForbidden, themeRequestAs(t, e, "viewer-token", http.MethodPatch, root+"/"+link.ID, update).Code)
	response = themeRequest(t, e, http.MethodPatch, root+"/"+link.ID, update)
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	require.Equal(t, http.StatusConflict, themeRequest(t, e, http.MethodPatch, root+"/"+link.ID, update).Code)
	require.Equal(t, http.StatusNotFound, themeRequest(t, e, http.MethodPatch, root+"/missing", update).Code)

	response = themeRequestAs(t, e, "viewer-token", http.MethodGet, root+"/report?link_id="+link.ID, nil)
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	var report trackedlinks.TrackedLinkReport
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &report))
	require.Len(t, report.Daily, 30)
	require.Len(t, report.Versions, 2)
	require.Equal(t, "paused", report.Versions[0].Status)
	require.Equal(t, "active", report.Versions[1].Status)
	require.Equal(t, http.StatusNotFound, themeRequest(t, e, http.MethodGet, root+"/report?link_id=missing", nil).Code)
	require.Equal(t, http.StatusForbidden, themeRequest(t, e, http.MethodGet, "/api/v1/workspaces/other/links/report", nil).Code)
	require.Equal(t, http.StatusBadRequest, themeRequest(t, e, http.MethodGet, root+"/report?days=3", nil).Code)

	claim := map[string]any{"action": "add", "hostname": "go.studio.example"}
	require.Equal(t, http.StatusForbidden, themeRequestAs(t, e, "viewer-token", http.MethodPost, root+"/domains", claim).Code)
	response = themeRequestAs(t, e, "workspace-admin-token", http.MethodPost, root+"/domains", claim)
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())

	var library trackedlinks.TrackedLinkLibrary
	response = themeRequestAs(t, e, "viewer-token", http.MethodGet, root+"?q=launch&limit=10", nil)
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &library))
	require.False(t, library.CanAdminister)
	require.Len(t, library.Links, 1)
	require.Equal(t, "paused", library.Links[0].Status)
	require.NotContains(t, response.Body.String(), "openpost-verify=")
	response = themeRequest(t, e, http.MethodGet, root, nil)
	require.Contains(t, response.Body.String(), "openpost-verify=")

	require.Equal(t, http.StatusNotFound, themeRequest(t, e, http.MethodGet, root+"/icons/studio.example.com", nil).Code)
	_, err := db.ExecContext(t.Context(), "UPDATE link_site_icons SET image = 'png', digest = 'd1' WHERE host = 'studio.example.com'")
	require.NoError(t, err)
	response = themeRequestAs(t, e, "viewer-token", http.MethodGet, root+"/icons/studio.example.com?v=d1", nil)
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	require.Equal(t, "image/png", response.Header().Get("Content-Type"))
	require.Equal(t, "private, max-age=31536000, immutable", response.Header().Get("Cache-Control"))
	require.Equal(t, http.StatusForbidden, themeRequest(t, e, http.MethodGet, "/api/v1/workspaces/other/links/icons/studio.example.com", nil).Code)
	require.Equal(t, http.StatusUnauthorized, themeRequestAs(t, e, "", http.MethodGet, root+"/icons/studio.example.com", nil).Code)

	for format, prefix := range map[string]string{"png": "data:image/png;base64,", "svg": "data:image/svg+xml;base64,"} {
		var code struct {
			DataURL string `json:"data_url"`
		}
		response = themeRequestAs(t, e, "viewer-token", http.MethodGet, root+"/"+link.ID+"/qr?format="+format, nil)
		require.Equal(t, http.StatusOK, response.Code, response.Body.String())
		require.NoError(t, json.Unmarshal(response.Body.Bytes(), &code))
		require.True(t, strings.HasPrefix(code.DataURL, prefix))
	}
}
