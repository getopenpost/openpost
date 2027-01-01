package handlers

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/iotest"

	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/inflight"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/apitokens"
	"github.com/openpost/backend/internal/services/auth"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/workspaceaccess/authoritytest"
	"github.com/stretchr/testify/require"
)

func installMCPApp(t *testing.T, srv *mcpTestServer) string {
	t.Helper()
	ctx := t.Context()
	for _, row := range []any{
		&models.ExternalApplication{ID: "app", ClientID: "app-client", Name: "Studio", ClientType: "public", AllowedScopes: "mcp:full"},
		&models.ExternalAppInstallation{ID: "studio", ApplicationID: "app", SponsorUserID: "user-1", Scopes: "mcp:full", TokenFamilyID: "family"},
		&models.ExternalAppWorkspaceGrant{InstallationID: "studio", WorkspaceID: "ws-1", OrganizationID: "organization-1"},
	} {
		_, err := srv.db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}
	srv.handler.SetTokenEncryptor(crypto.NewTokenEncryptor("test-key"))
	tokens := apitokens.NewService(srv.db)
	generated, err := tokens.GenerateTokenWithOptions(ctx, "user-1", "Studio", "mcp:full", apitokens.GenerateOptions{Audience: "https://app.openpost.test/mcp", ClientID: "app", InstallationID: "studio"})
	require.NoError(t, err)
	srv.handler.auth = middleware.NewCompositeServiceWithSessions(auth.NewService("test-secret"), tokens, nil)
	return generated.Token
}

func TestMCPDelegatedUpload(t *testing.T) {
	t.Parallel()
	png, err := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
	require.NoError(t, err)
	for name, change := range map[string]string{
		"application revoked":        "UPDATE external_applications SET revoked_at=now()",
		"application scope removed":  "UPDATE external_applications SET allowed_scopes='mcp:read'",
		"old grant without SSO":      "UPDATE external_app_workspace_grants SET credential_expires_at = now() - interval '1 minute'",
		"grant expired":              "UPDATE external_app_workspace_grants SET credential_expires_at = now() - interval '1 minute'",
		"token expired":              "UPDATE api_tokens SET expires_at = now() - interval '1 minute'",
		"missing snapshot":           "DELETE FROM mcp_media_upload_authorities",
		"grant removed":              "UPDATE external_app_workspace_grants SET revoked_at=now()",
		"installation revoked":       "UPDATE external_app_installations SET revoked_at=now()",
		"installation scope removed": "UPDATE external_app_installations SET scopes='mcp:read'",
		"member removed":             "DELETE FROM workspace_members WHERE workspace_id='ws-1'",
		"sponsor demoted":            "UPDATE workspace_members SET role='editor' WHERE workspace_id='ws-1'",
		"token revoked":              "UPDATE api_tokens SET revoked_at=now()",
		"token scope removed":        "UPDATE api_tokens SET scope='mcp:read'",
		"live":                       "",
	} {
		t.Run(name, func(t *testing.T) {
			ctx := t.Context()
			srv := newMCPTestServer(t)
			token := installMCPApp(t, srv)
			if name == "grant expired" {
				authoritytest.RequireSSO(t, srv.db, "organization-1", "user-1")
				_, err := srv.db.ExecContext(ctx, "UPDATE external_app_workspace_grants SET identity_provider_id='provider',assured_at=now(),credential_expires_at=now()+interval '1 hour'")
				require.NoError(t, err)
			}
			mint := func() string { return mintUploadTicket(t, srv, token, len(png)) }
			header := mint()
			upload := func() int {
				req := httptest.NewRequestWithContext(ctx, http.MethodPut, "/mcp/media-upload", bytes.NewReader(png))
				req.Header.Set("Authorization", header)
				req.Header.Set("Content-Type", "image/png")
				rec := httptest.NewRecorder()
				srv.echo.ServeHTTP(rec, req)
				return rec.Code
			}
			if change != "" {
				res, err := srv.db.ExecContext(ctx, change)
				require.NoError(t, err)
				n, err := res.RowsAffected()
				require.NoError(t, err)
				require.Equal(t, int64(1), n)
				if name == "old grant without SSO" {
					require.Equal(t, http.StatusCreated, upload())
					return
				}
				require.Contains(t, []int{http.StatusUnauthorized, http.StatusForbidden}, upload(), "changed authority must refuse upload")
				count, err := srv.db.NewSelect().Model((*models.MediaAttachment)(nil)).Count(ctx)
				require.NoError(t, err)
				require.Zero(t, count)
				var ticket models.MCPMediaUploadTicket
				require.NoError(t, srv.db.NewSelect().Model(&ticket).Scan(ctx))
				require.True(t, ticket.ConsumedAt.IsZero(), "denial must not consume the ticket")
				return
			}
			require.Equal(t, header, mint())
			var reply string
			require.NoError(t, srv.db.NewSelect().Table("idempotency_records").Column("response_json").Where("operation_id = ?", "create-local-media-upload-ticket").Scan(ctx, &reply))
			require.NotContains(t, reply, strings.TrimPrefix(header, "Upload "))
			statuses := make(chan int, 2)
			for range 2 {
				go func() { statuses <- upload() }()
			}
			require.ElementsMatch(t, []int{http.StatusCreated, http.StatusUnauthorized}, []int{<-statuses, <-statuses})
			require.Equal(t, http.StatusUnauthorized, upload())
			count, err := srv.db.NewSelect().Model((*models.MediaAttachment)(nil)).Count(ctx)
			require.NoError(t, err)
			require.Equal(t, int64(1), count)
		})
	}
}

func mintUploadTicket(t *testing.T, srv *mcpTestServer, token string, size int) string {
	t.Helper()
	response := srv.request(t, token, map[string]any{"jsonrpc": "2.0", "id": "issue", "method": "tools/call", "params": map[string]any{"name": mcpToolCreateTicket, "arguments": map[string]any{"workspace_id": "ws-1", "filename": "profile.png", "mime_type": "image/png", "size": size, "idempotency_key": "studio-upload-1"}}})
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	var body struct {
		Result struct {
			Meta struct {
				Upload struct{ Headers map[string]string }
			} `json:"_meta"`
		}
	}
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &body))
	header := body.Result.Meta.Upload.Headers["Authorization"]
	require.True(t, strings.HasPrefix(header, "Upload "), response.Body.String())
	return header
}

func TestMCPUploadTicketRetriesTemporaryFailure(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
	}{
		{"capacity", http.StatusTooManyRequests},
		{"timeout", http.StatusServiceUnavailable},
		{"invalid image", http.StatusBadRequest},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv := newMCPTestServer(t)
			data := importPNG(t)
			header := mintUploadTicket(t, srv, installMCPApp(t, srv), len(data))
			upload := func(body io.Reader) *httptest.ResponseRecorder {
				req := httptest.NewRequestWithContext(t.Context(), http.MethodPut, "/mcp/media-upload", body)
				req.ContentLength = int64(len(data))
				req.Header.Set("Authorization", header)
				req.Header.Set("Content-Type", "image/png")
				rec := httptest.NewRecorder()
				srv.echo.ServeHTTP(rec, req)
				return rec
			}
			var first *httptest.ResponseRecorder
			switch tc.name {
			case "capacity":
				_, release, err := inflight.WithUploadBuffer(t.Context(), "user-1", 100<<20)
				require.NoError(t, err)
				first = upload(bytes.NewReader(data))
				release()
				require.Contains(t, first.Body.String(), "Too many uploads")
			case "timeout":
				first = upload(iotest.ErrReader(context.DeadlineExceeded))
			case "invalid image":
				first = upload(bytes.NewReader(make([]byte, len(data))))
			}
			require.Equal(t, tc.status, first.Code, first.Body.String())
			n, err := srv.db.NewSelect().Model((*models.MediaAttachment)(nil)).Count(t.Context())
			require.NoError(t, err)
			require.Zero(t, n)
			if tc.status != http.StatusBadRequest {
				rec := upload(bytes.NewReader(data))
				require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
			}
			require.Equal(t, http.StatusUnauthorized, upload(bytes.NewReader(data)).Code)
		})
	}
}
