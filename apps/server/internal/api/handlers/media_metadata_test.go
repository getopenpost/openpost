package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/stretchr/testify/require"
)

func TestMediaMetadataQueryBoundsValidation(t *testing.T) {
	t.Parallel()

	e := echo.New()
	h := &MediaHandler{}

	call := func(query string) *httptest.ResponseRecorder {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1/media/metadata?"+query, nil)
		rec := httptest.NewRecorder()
		c := e.NewContext(req, rec)
		c.Set(string(middleware.UserIDKey), "user-1")
		require.NoError(t, h.mediaMetadata(c))
		return rec
	}

	// Empty media_ids returns empty list without touching DB.
	empty := call("workspace_id=ws-1")
	require.Equal(t, http.StatusOK, empty.Code)
	require.JSONEq(t, `{"media":[]}`, empty.Body.String())

	// Empty entries inside comma-separated list still fail with 400.
	emptyEntry := call("workspace_id=ws-1&media_ids=m1,,m2")
	require.Equal(t, http.StatusBadRequest, emptyEntry.Code)
	require.Contains(t, emptyEntry.Body.String(), "media_ids must not contain empty values")

	// More than maxMediaMetadataIDs (201) fails with 400 before touching DB.
	tooMany := make([]string, maxMediaMetadataIDs+1)
	for i := range tooMany {
		tooMany[i] = fmt.Sprintf("m-%d", i)
	}
	overCap := call("workspace_id=ws-1&media_ids=" + strings.Join(tooMany, ","))
	require.Equal(t, http.StatusBadRequest, overCap.Code)
	require.Contains(t, overCap.Body.String(), "media_ids must not exceed 200 items")

	// Oversized raw query string fails with 400 before splitting.
	oversized := call("workspace_id=ws-1&media_ids=" + strings.Repeat("a", maxMediaMetadataIDsRaw+1))
	require.Equal(t, http.StatusBadRequest, oversized.Code)
	require.Contains(t, oversized.Body.String(), "media_ids exceeds maximum allowed size")
}

func TestMediaMetadataAllowsExactCapAndDeduplicates(t *testing.T) {
	t.Parallel()

	storage := newFakeDirectUploadStorage()
	srv := newMediaDirectUploadTestServer(t, storage, entitlements.NewSelfHostedService())

	exact := make([]string, maxMediaMetadataIDs)
	for i := range exact {
		exact[i] = fmt.Sprintf("missing-%d", i)
	}
	req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1/media/metadata?workspace_id=ws-1&media_ids="+strings.Join(exact, ","), nil)
	req.Header.Set("Authorization", "Bearer web-token")
	rec := httptest.NewRecorder()
	srv.echo.ServeHTTP(rec, req)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	var payload struct {
		Media []MediaMetadataItem `json:"media"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &payload))
	require.Empty(t, payload.Media)
}
