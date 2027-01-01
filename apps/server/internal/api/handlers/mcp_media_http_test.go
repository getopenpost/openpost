package handlers

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/inflight"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/netguard"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/medialifecycle"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/stretchr/testify/require"
)

func TestMCPMediaRedirectChecksDestinationAndBoundsChain(t *testing.T) {
	// Use IP literals so the redirect policy can run without DNS or HTTP traffic.
	previous, err := http.NewRequestWithContext(t.Context(), http.MethodGet, "https://1.1.1.1/image", nil)
	require.NoError(t, err)
	next, err := http.NewRequestWithContext(t.Context(), http.MethodGet, "https://8.8.8.8/image", nil)
	require.NoError(t, err)
	local, err := http.NewRequestWithContext(t.Context(), http.MethodGet, "http://127.0.0.1/image", nil)
	require.NoError(t, err)
	check := remoteMediaHTTPClient().CheckRedirect
	require.NoError(t, check(next, []*http.Request{previous}))
	require.ErrorContains(t, check(local, []*http.Request{previous}), "private or local address")

	chain := make([]*http.Request, 11)
	for i := range chain {
		chain[i] = previous
	}
	require.NoError(t, check(next, chain[:10]))
	require.ErrorIs(t, check(next, chain), netguard.ErrTooManyRedirects)
}

type mediaTransport func(*http.Request) (*http.Response, error)

func (f mediaTransport) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func importPNG(t *testing.T) []byte {
	t.Helper()
	data, err := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
	require.NoError(t, err)
	return data
}

func importResponse(req *http.Request, body io.Reader, length int64) *http.Response {
	return &http.Response{Request: req, StatusCode: 200, Header: http.Header{"Content-Type": {"image/png"}}, ContentLength: length, Body: io.NopCloser(body)}
}

func TestMCPRemoteImportQuotaBeforeFetch(t *testing.T) {
	srv := newMCPTestServer(t)
	srv.handler.mediaHandler.SetEntitlement(entitlements.NewStaticService(entitlements.PlanSnapshot{Limits: map[entitlements.LimitKey]int64{entitlements.LimitMediaBytesStored: 0}}))
	data := importPNG(t)
	calls := 0
	srv.handler.mediaHandler.mediaClient.Transport = mediaTransport(func(req *http.Request) (*http.Response, error) {
		calls++
		return importResponse(req, bytes.NewReader(data), int64(len(data))), nil
	})
	out := mcpCallOperation(t, srv, "web-token", "full", mcpToolUploadURL, map[string]any{"workspace_id": "ws-1", "url": "https://1.1.1.1/test.png"})
	require.Contains(t, mcpErrorMessage(t, out), "limit exceeded")
	require.Zerof(t, calls, "exhausted workspace fetched remote media %d time(s)", calls)
}

func TestMCPRemoteImportReplay(t *testing.T) {
	srv := newMCPTestServer(t)
	data := importPNG(t)
	calls := 0
	srv.handler.mediaHandler.mediaClient.Transport = mediaTransport(func(req *http.Request) (*http.Response, error) {
		calls++
		require.Empty(t, req.Header.Get("Authorization"))
		return importResponse(req, bytes.NewReader(data), -1), nil
	})
	args := map[string]any{"workspace_id": "ws-1", "url": "https://1.1.1.1/test.png", "alt_text": "A dot", "idempotency_key": "import-replay-123"}
	upload := func(id string) map[string]any {
		out := mcpCallOperation(t, srv, "web-token", id, mcpToolUploadURL, args)
		result := mcpStructuredContent(t, out)
		require.Contains(t, result, "media", out)
		return result["media"].(map[string]any)
	}
	original := upload("first")
	require.Equal(t, "test.png", original["filename"])
	require.Equal(t, args["url"], original["source_url"])
	require.Equal(t, args["alt_text"], original["alt_text"])
	require.Equal(t, original, upload("second"))
	require.Equal(t, 1, calls)
	delete(args, "idempotency_key")
	duplicate := upload("third")
	require.Equal(t, true, duplicate["deduped"])
	require.Equal(t, original["id"], duplicate["id"])
	var rows []models.MediaAttachment
	require.NoError(t, srv.db.NewSelect().Model(&rows).Scan(t.Context()))
	require.Len(t, rows, 1)
	require.Equal(t, fmt.Sprintf("%x", sha256.Sum256(data)), rows[0].FileHash)
	require.EqualValues(t, 1, rows[0].Width)
	used, err := srv.handler.usage.CurrentMonthly(t.Context(), "ws-1", entitlements.LimitMediaBytesUploadedMonthly, time.Now())
	require.NoError(t, err)
	require.EqualValues(t, len(data), used)
}

func TestMCPRemoteImportFailureCleanup(t *testing.T) {
	srv := newMCPTestServer(t)
	dir := t.TempDir()
	srv.handler.mediaHandler.storage = mediastore.NewLocalStorage(dir, "/media")
	data := bytes.Repeat(importPNG(t), 20)
	const limit = 640
	srv.handler.mediaHandler.SetEntitlement(entitlements.NewStaticService(entitlements.PlanSnapshot{Limits: map[entitlements.LimitKey]int64{entitlements.LimitMediaBytesUploadedMonthly: limit}}))
	for _, test := range []struct {
		name string
		size int64
		read int
	}{
		{"too large at headers", limit + 1, 0}, {"over declared length", 600, 601}, {"over quota chunked", -1, limit + 1}, {"invalid image", 10, 10},
	} {
		t.Run(test.name, func(t *testing.T) {
			body := bytes.NewReader(data)
			if test.name == "invalid image" {
				body = bytes.NewReader(data[:10])
			}
			before := body.Len()
			calls := 0
			srv.handler.mediaHandler.mediaClient.Transport = mediaTransport(func(req *http.Request) (*http.Response, error) {
				calls++
				return importResponse(req, body, test.size), nil
			})
			out := mcpCallOperation(t, srv, "web-token", "bad", mcpToolUploadURL, map[string]any{"workspace_id": "ws-1", "url": "https://1.1.1.1/test.png"})
			message := mcpErrorMessage(t, out)
			require.NotEmpty(t, message)
			switch test.name {
			case "over declared length":
				require.Contains(t, message, "declared size")
			case "over quota chunked", "too large at headers":
				require.Contains(t, message, "quota limit")
			}
			require.Equal(t, 1, calls)
			require.Equal(t, test.read, before-body.Len())
			files, err := os.ReadDir(dir)
			require.NoError(t, err)
			require.Empty(t, files)
			assertNoRemoteRows(t, srv)
		})
	}
}

func assertNoRemoteRows(t *testing.T, srv *mcpTestServer) {
	t.Helper()
	count, err := srv.db.NewSelect().Model((*models.MediaAttachment)(nil)).Count(t.Context())
	require.NoError(t, err)
	require.Zero(t, count)
}

func TestMCPRemoteImportBoundsAndCancellation(t *testing.T) {
	srv := newMCPTestServer(t)
	const callers = 5
	const requests = 6
	var opened atomic.Int32
	events := make(chan string, callers*requests)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	srv.handler.mediaHandler.mediaClient.Transport = mediaTransport(func(req *http.Request) (*http.Response, error) {
		opened.Add(1)
		events <- middleware.GetUserID(req.Context())
		<-req.Context().Done()
		return nil, req.Context().Err()
	})
	done := make(chan *mcpError, callers*requests)
	for i := range callers {
		id := fmt.Sprintf("user-%d", i)
		for range requests {
			go func() {
				_, rpcErr := srv.handler.fetchAndStoreRemoteMedia(middleware.WithPrincipal(ctx, &middleware.Principal{UserID: id}), id, "ws-1", "https://1.1.1.1/test.png", "", "")
				if rpcErr != nil && rpcErr.Code == -32000 {
					events <- ""
				}
				done <- rpcErr
			}()
		}
	}
	active := map[string]int{}
	deadline := time.After(15 * time.Second)
	for range callers * requests {
		select {
		case id := <-events:
			if id != "" {
				active[id]++
				require.LessOrEqual(t, active[id], 2)
			}
		case <-deadline:
			t.Fatal("imports did not open or return busy")
		}
	}
	require.EqualValues(t, 8, opened.Load())
	count, err := srv.db.NewSelect().Model((*models.MediaAttachment)(nil)).Count(t.Context())
	require.NoError(t, err)
	require.EqualValues(t, 8, count)
	cancel()
	for range callers * requests {
		require.NotNil(t, <-done)
	}
	assertNoRemoteRows(t, srv)
	for i := range 8 {
		release, err := inflight.AcquireDownload(t.Context(), fmt.Sprintf("user-%d", i/2))
		require.NoError(t, err)
		defer release()
	}
}

type observingMediaStore struct {
	mediastore.BlobStorage
	saving func()
}

func (s observingMediaStore) Save(ctx context.Context, key string, reader io.Reader) (string, error) {
	s.saving()
	return s.BlobStorage.Save(ctx, key, reader)
}

func TestMCPRemoteImportStreamsUnderReservation(t *testing.T) {
	srv := newMCPTestServer(t)
	ctx, cancel := context.WithCancel(middleware.WithPrincipal(t.Context(), &middleware.Principal{UserID: "user-1"}))
	defer cancel()
	dir := t.TempDir()
	data := bytes.Repeat(importPNG(t), 32)
	source := bytes.NewReader(data)
	calls := 0
	srv.handler.mediaHandler.mediaClient.Transport = mediaTransport(func(req *http.Request) (*http.Response, error) {
		calls++
		return importResponse(req, source, int64(len(data))), nil
	})
	h := srv.handler.mediaHandler
	h.SetEntitlement(entitlements.NewStaticService(entitlements.PlanSnapshot{Limits: map[entitlements.LimitKey]int64{entitlements.LimitMediaBytesUploadedMonthly: int64(len(data))}}))
	started := false
	h.storage = observingMediaStore{BlobStorage: mediastore.NewLocalStorage(dir, "/media"), saving: func() {
		started = true
		require.Positive(t, source.Len(), "storage must start before the download finishes")
		_, err := srv.handler.fetchAndStoreRemoteMedia(ctx, "user-1", "ws-1", "https://1.1.1.1/other.png", "", "")
		require.NotNil(t, err)
		require.Contains(t, err.Message, "limit exceeded")
		cancel()
	}}
	_, err := srv.handler.fetchAndStoreRemoteMedia(ctx, "user-1", "ws-1", "https://1.1.1.1/test.png", "", "")
	require.NotNil(t, err)
	require.True(t, started)
	require.Equal(t, 1, calls)
	files, readErr := os.ReadDir(dir)
	require.NoError(t, readErr)
	require.Empty(t, files)
	assertNoRemoteRows(t, srv)
}

func TestGeneratedImageImportUsesUnauthenticatedDownload(t *testing.T) {
	srv := newMCPTestServer(t)
	h := srv.handler.mediaHandler
	data := importPNG(t)
	_, release, err := inflight.WithUploadBuffer(t.Context(), "user-1", 45<<20)
	require.NoError(t, err)
	defer release()
	h.mediaClient.Transport = mediaTransport(func(req *http.Request) (*http.Response, error) {
		require.Empty(t, req.Header.Get("Authorization"))
		return importResponse(req, bytes.NewReader(data), int64(len(data))), nil
	})
	called := false
	err = h.WithRemoteImage(t.Context(), "user-1", "ws-1", "https://1.1.1.1/result.png", func(ctx context.Context, content []byte, reservationID string) {
		require.NoError(t, inflight.CheckUploadBuffer(ctx, int64(len(data))))
		called = true
		require.Equal(t, data, content)
		require.NotEmpty(t, reservationID)
	})
	require.NoError(t, err)
	require.True(t, called)
	assertNoRemoteRows(t, srv)
}

func TestMCPRemoteImportChecksTextBeyondPrefix(t *testing.T) {
	srv := newMCPTestServer(t)
	data := append(bytes.Repeat([]byte(" "), 510), []byte("<SvG/>")...)
	srv.handler.mediaHandler.mediaClient.Transport = mediaTransport(func(req *http.Request) (*http.Response, error) {
		resp := importResponse(req, bytes.NewReader(data), int64(len(data)))
		resp.Header.Set("Content-Type", "text/plain")
		return resp, nil
	})
	out := mcpCallOperation(t, srv, "web-token", "text", mcpToolUploadURL, map[string]any{"workspace_id": "ws-1", "url": "https://1.1.1.1/test.txt"})
	require.Contains(t, mcpErrorMessage(t, out), "SVG")
	assertNoRemoteRows(t, srv)
}

type heldPingResponse struct {
	*httptest.ResponseRecorder
	resume <-chan struct{}
}

func (r heldPingResponse) Write(p []byte) (int, error) {
	<-r.resume
	return r.ResponseRecorder.Write(p)
}

func TestMCPRequestAdmission(t *testing.T) {
	srv := newMCPTestServer(t)
	ping := func(ctx context.Context, w http.ResponseWriter, size int64) {
		r := httptest.NewRequestWithContext(ctx, http.MethodPost, "/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"ping"}`))
		r.ContentLength = size
		r.Header.Set("Authorization", "Bearer web-token")
		r.Header.Set("Content-Type", "application/json")
		srv.echo.ServeHTTP(w, r)
	}
	t.Run("chunked calls shrink after parsing", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			resume := make(chan struct{})
			defer close(resume)
			for range 2 {
				go ping(t.Context(), heldPingResponse{httptest.NewRecorder(), resume}, -1)
			}
			synctest.Wait()
			resp := httptest.NewRecorder()
			ping(t.Context(), resp, -1)
			require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
			require.Contains(t, resp.Body.String(), `"result"`)
		})
	})
	t.Run("oversize takes precedence over busy", func(t *testing.T) {
		release, err := mcpRequestBytes.Acquire(t.Context(), "user-1", 24<<20)
		require.NoError(t, err)
		defer release()
		resp := httptest.NewRecorder()
		ping(t.Context(), resp, (12<<20)+1)
		require.Equal(t, http.StatusRequestEntityTooLarge, resp.Code, resp.Body.String())
	})
	t.Run("brief contention queues", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			release, err := mcpRequestBytes.Acquire(t.Context(), "user-1", 24<<20)
			require.NoError(t, err)
			defer release()
			resp := httptest.NewRecorder()
			go ping(t.Context(), resp, -1)
			synctest.Wait()
			release()
			synctest.Wait()
			require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
			require.Contains(t, resp.Body.String(), `"result"`)
		})
	})
}

func TestMCPRemoteImportUsesRemainingAllowance(t *testing.T) {
	for _, chunked := range []bool{false, true} {
		t.Run(fmt.Sprintf("chunked=%t", chunked), func(t *testing.T) {
			data := importPNG(t)
			size := int64(len(data))
			srv := newMCPTestServerWithEntitlement(t, entitlements.NewStaticService(entitlements.PlanSnapshot{Limits: map[entitlements.LimitKey]int64{entitlements.LimitMediaBytesStored: size + 10, entitlements.LimitMediaBytesUploadedMonthly: size + 5}}))
			h := srv.handler.mediaHandler
			h.mediaClient.Transport = mediaTransport(func(req *http.Request) (*http.Response, error) {
				var row models.MediaAttachment
				require.NoError(t, srv.db.NewSelect().Model(&row).Scan(req.Context()))
				require.Equal(t, size+5, row.Size)
				length := size
				if chunked {
					length = -1
				}
				return importResponse(req, bytes.NewReader(data), length), nil
			})
			h.storage = observingMediaStore{BlobStorage: h.storage, saving: func() {
				var row models.MediaAttachment
				require.NoError(t, srv.db.NewSelect().Model(&row).Scan(t.Context()))
				if chunked {
					require.Equal(t, size+5, row.Size)
				} else {
					require.Equal(t, size, row.Size)
				}
			}}
			out := mcpCallOperation(t, srv, "web-token", "small", mcpToolUploadURL, map[string]any{"workspace_id": "ws-1", "url": "https://1.1.1.1/test.png"})
			require.Contains(t, mcpStructuredContent(t, out), "media", out)
		})
	}
}

func TestRemoteImportExpiry(t *testing.T) {
	for _, sweep := range []bool{true, false} {
		t.Run(fmt.Sprintf("sweep=%t", sweep), func(t *testing.T) {
			srv := newMCPTestServerWithEntitlement(t, entitlements.NewStaticService(entitlements.PlanSnapshot{Limits: map[entitlements.LimitKey]int64{entitlements.LimitMediaBytesStored: 30, entitlements.LimitMediaBytesUploadedMonthly: 30}}))
			now := time.Now().UTC()
			for _, row := range []struct {
				id, hash string
				age      time.Duration
			}{{"old", "pending:remote:old", 31 * time.Minute}, {"live", "pending:remote:live", time.Minute}, {"signed", "pending:signed", time.Hour}} {
				_, err := srv.db.NewInsert().Model(&models.MediaAttachment{ID: row.id, WorkspaceID: "ws-1", FileHash: row.hash, FilePath: row.id, Size: 10, AssetKind: "library", ProcessingStatus: "uploading", CreatedAt: now.Add(-row.age)}).Exec(t.Context())
				require.NoError(t, err)
			}
			if sweep {
				require.NoError(t, medialifecycle.NewService(srv.db, nil).Sweep(t.Context(), "ws-1", now))
			} else {
				h := srv.handler.mediaHandler
				pending, err := h.reserveRemote(t.Context(), "ws-1", 100)
				require.NoError(t, err)
				require.EqualValues(t, 10, pending.Size)
				h.releaseRemote(t.Context(), pending)
			}
			var ids []string
			require.NoError(t, srv.db.NewSelect().Model((*models.MediaAttachment)(nil)).Column("id").Scan(t.Context(), &ids))
			require.ElementsMatch(t, []string{"live", "signed"}, ids)
		})
	}
}
