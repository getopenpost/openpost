package handlers

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/editoragent"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/mediasigner"
	"github.com/stretchr/testify/require"
)

// exportReply is what the relay returns for an export the browser reports as finished.
func exportReply(t *testing.T, result map[string]any) map[string]any {
	t.Helper()
	encoded, err := json.Marshal(map[string]any{"status": "completed", "export_id": "export", "result": result})
	require.NoError(t, err)
	return editorAgentRequestResult(&editoragent.Request{ID: "request", Status: "completed", Result: encoded})
}

func TestExportLinksSaveTheFileOfTheirWorkspaceOnly(t *testing.T) {
	t.Parallel()
	srv := newMediaDirectUploadTestServer(t, newFakeDirectUploadStorage(), entitlements.NewSelfHostedService())
	_, err := srv.db.NewRaw("INSERT INTO workspaces (id, organization_id, name) SELECT 'ws-2', organization_id, 'Other' FROM workspaces WHERE id = 'ws-1'").Exec(t.Context())
	require.NoError(t, err)
	for _, media := range []models.MediaAttachment{
		{ID: "mine", WorkspaceID: "ws-1", MimeType: "image/png", FilePath: "mine.png", Size: 3},
		{ID: "theirs", WorkspaceID: "ws-2", MimeType: "image/png", FilePath: "theirs.png", Size: 3},
	} {
		_, err := srv.db.NewInsert().Model(&media).Exec(t.Context())
		require.NoError(t, err)
	}
	signer := mediasigner.New("a test key that is long enough to sign with")
	srv.handler.signer = signer
	handler := &MCPHandler{db: srv.db, mediaHandler: srv.handler, publicURL: "https://openpost.test"}

	reply, rpcErr := handler.withExportLinks(t.Context(), "ws-1", exportReply(t, map[string]any{"files": []any{
		map[string]any{"page_id": "one", "media_id": "mine"},
		map[string]any{"page_id": "two", "media_id": "theirs"},
	}}), nil)
	require.Nil(t, rpcErr)
	files := editorReplyResult(reply.(map[string]any))["result"].(map[string]any)["files"].([]any)
	require.NotContains(t, files[1].(map[string]any), "download_url")

	link, err := url.Parse(files[0].(map[string]any)["download_url"].(string))
	require.NoError(t, err)
	require.Equal(t, "openpost.test", link.Host)
	require.Equal(t, "/media/mine.png", link.Path)
	expires, err := strconv.ParseInt(link.Query().Get("exp"), 10, 64)
	require.NoError(t, err)
	require.WithinDuration(t, time.Now().Add(time.Hour), time.Unix(expires, 0), time.Minute)

	// The signature opens this file and no other.
	open := func(path string) int {
		recorder := httptest.NewRecorder()
		srv.echo.ServeHTTP(recorder, httptest.NewRequestWithContext(t.Context(), http.MethodGet, path+"?"+link.RawQuery, nil))
		return recorder.Code
	}
	require.NotEqual(t, http.StatusUnauthorized, open(link.Path))
	require.Equal(t, http.StatusUnauthorized, open(strings.Replace(link.Path, "mine", "theirs", 1)))
}

func TestExportLinksLeaveAnUnfinishedExportAlone(t *testing.T) {
	t.Parallel()
	encoded := json.RawMessage(`{"status":"running","export_id":"export","progress":0.5}`)
	running := editorAgentRequestResult(&editoragent.Request{ID: "request", Status: "completed", Result: encoded})
	reply, rpcErr := (&MCPHandler{publicURL: "https://openpost.test"}).withExportLinks(t.Context(), "ws-1", running, nil)
	require.Nil(t, rpcErr)
	require.JSONEq(t, string(encoded), string(reply.(map[string]any)["structuredContent"].(map[string]any)["request"].(editorAgentReply).Result))
}
