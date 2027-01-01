package handlers

import (
	"bytes"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestAvatarUploadBoundsWholeMultipartRequest(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	seedHandlerUsers(t, db, "user-1")
	server := echo.New()
	NewProfileHandler(db, testAuthenticator{}, &accountLifecycleStorage{}).RegisterLegacyRoutes(server)
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	part, err := writer.CreateFormFile("file", "avatar.png")
	require.NoError(t, err)
	_, err = part.Write([]byte("\x89PNG\r\n\x1a\n"))
	require.NoError(t, err)
	require.NoError(t, writer.WriteField("extra", strings.Repeat("x", 5<<20)))
	require.NoError(t, writer.Close())
	request := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/auth/profile/avatar", &body)
	request.Header.Set("Authorization", "Bearer web-token")
	request.Header.Set("Content-Type", writer.FormDataContentType())
	request.ContentLength = -1
	response := httptest.NewRecorder()
	server.ServeHTTP(response, request)
	require.Equal(t, http.StatusRequestEntityTooLarge, response.Code, response.Body.String())
	require.Positive(t, body.Len(), "the parser should stop before buffering the whole form")
}

func TestAvatarUploadStoresSniffedPrefixAndRemainingBytes(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	seedHandlerUsers(t, db, "user-1")
	dir := t.TempDir()
	server := echo.New()
	NewProfileHandler(db, testAuthenticator{}, mediastore.NewLocalStorage(dir, "/avatars")).RegisterLegacyRoutes(server)
	for _, data := range [][]byte{importPNG(t), bytes.Repeat(importPNG(t), 20)} {
		var body bytes.Buffer
		writer := multipart.NewWriter(&body)
		part, err := writer.CreateFormFile("file", "avatar.png")
		require.NoError(t, err)
		_, err = part.Write(data)
		require.NoError(t, err)
		require.NoError(t, writer.Close())
		request := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/auth/profile/avatar", &body)
		request.Header.Set("Authorization", "Bearer web-token")
		request.Header.Set("Content-Type", writer.FormDataContentType())
		response := httptest.NewRecorder()
		server.ServeHTTP(response, request)
		require.Equal(t, http.StatusOK, response.Code, response.Body.String())
		files, err := os.ReadDir(dir)
		require.NoError(t, err)
		require.Len(t, files, 1)
		stored, err := os.ReadFile(filepath.Join(dir, files[0].Name()))
		require.NoError(t, err)
		require.Equal(t, data, stored)
	}
}
