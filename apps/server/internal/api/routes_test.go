package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/diagnostics"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func newSystemTestServer(db *bun.DB, storage mediastore.BlobStorage) (*echo.Echo, *Readiness) {
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	readiness := NewReadiness()
	RegisterHealth(api, db, readiness, storage, nil)
	RegisterVersion(api, BuildInfo{Version: "v1.2.3", Revision: "abcdef", Edition: "cloud"})
	return e, readiness
}

type systemReadinessStorage struct {
	err error
}

func (*systemReadinessStorage) Driver() string { return "s3" }
func (*systemReadinessStorage) Save(context.Context, string, io.Reader) (string, error) {
	return "", nil
}
func (*systemReadinessStorage) Delete(context.Context, string) error { return nil }
func (*systemReadinessStorage) GetURL(string) string                 { return "" }
func (*systemReadinessStorage) Open(context.Context, string) (io.ReadCloser, error) {
	return nil, nil
}
func (s *systemReadinessStorage) CheckReady(context.Context) error { return s.err }

func systemGET(t *testing.T, e *echo.Echo, path string) *httptest.ResponseRecorder {
	t.Helper()

	req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, path, nil)
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	return rec
}

func TestVersionReportsRunningRevision(t *testing.T) {
	t.Parallel()
	e, _ := newSystemTestServer(nil, nil)

	version := systemGET(t, e, "/api/v1/version")
	require.Equal(t, http.StatusOK, version.Code, version.Body.String())
	var versionOut map[string]any
	require.NoError(t, json.Unmarshal(version.Body.Bytes(), &versionOut))
	require.Equal(t, "v1.2.3", versionOut["version"])
	require.Equal(t, "abcdef", versionOut["revision"])
	require.Equal(t, "cloud", versionOut["edition"])
}

func TestHealthAcceptsHeadProbes(t *testing.T) {
	t.Parallel()
	e, _ := newSystemTestServer(nil, nil)
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, httptest.NewRequestWithContext(t.Context(), http.MethodHead, "/api/v1/health", nil))
	require.Equal(t, http.StatusOK, rec.Code)
	require.Empty(t, rec.Body.Bytes())
}

func TestReadinessLifecycle(t *testing.T) {
	t.Parallel()

	db := testdb.New(t)
	local, _ := newSystemTestServer(db, nil)
	storage := &systemReadinessStorage{}
	hosted, readiness := newSystemTestServer(db, storage)

	type statusResponse struct {
		Status   string `json:"status"`
		Database string `json:"database"`
		Storage  string `json:"storage"`
	}
	decodeStatus := func(t *testing.T, response *httptest.ResponseRecorder) statusResponse {
		t.Helper()
		var out statusResponse
		require.NoError(t, json.Unmarshal(response.Body.Bytes(), &out))
		return out
	}

	checkUnavailable := func(t *testing.T, e *echo.Echo) *httptest.ResponseRecorder {
		t.Helper()
		ctx := diagnostics.WithResponseTracking(t.Context())
		response := httptest.NewRecorder()
		e.ServeHTTP(response, httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/v1/ready", nil))
		require.Equal(t, http.StatusServiceUnavailable, response.Code, response.Body.String())
		_, reported := diagnostics.RequestReport(ctx, http.MethodGet, "/ready", response.Code, nil)
		require.False(t, reported, "a probe hears this answer, it is not a failed request")
		return response
	}
	t.Run("healthy database reports ready", func(t *testing.T) {
		resp := systemGET(t, local, "/api/v1/ready")
		require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
		require.Equal(t, statusResponse{Status: "ready", Database: "ok"}, decodeStatus(t, resp))
	})

	t.Run("required object storage affects readiness", func(t *testing.T) {
		resp := systemGET(t, hosted, "/api/v1/ready")
		require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
		require.Equal(t, statusResponse{Status: "ready", Database: "ok", Storage: "ok"}, decodeStatus(t, resp))

		storage.err = errors.New("bucket unavailable")
		resp = checkUnavailable(t, hosted)
		require.Contains(t, resp.Body.String(), "object storage is not ready")
		storage.err = nil
	})

	t.Run("draining fails readiness but remains live", func(t *testing.T) {
		readiness.BeginDrain()
		resp := checkUnavailable(t, hosted)
		require.Contains(t, resp.Body.String(), "process is draining")

		health := systemGET(t, hosted, "/api/v1/health")
		require.Equal(t, http.StatusOK, health.Code, health.Body.String())
		require.Equal(t, "ok", decodeStatus(t, health).Status)
	})

	t.Run("closing the database fails readiness", func(t *testing.T) {
		require.NoError(t, db.Close())
		resp := checkUnavailable(t, local)
		require.Contains(t, resp.Body.String(), "database is not ready")
		require.Contains(t, resp.Body.String(), `"code":"database_unavailable"`)
	})
}
