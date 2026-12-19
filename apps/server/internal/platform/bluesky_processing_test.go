package platform

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestBlueskyResumesAcceptedVideo(t *testing.T) {
	uploader := NewBlueskyAdapter(BlueskyDefaultPDSURL)
	old := httpClient
	t.Cleanup(func() { httpClient = old })
	var saved ResumableMediaUploadState
	var opens, writes, auth, uploads, checks int
	status := `{"jobStatus":{"jobId":"job-1","state":"JOB_STATE_PROCESSING"}}`
	httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		switch r.Method + " " + r.URL.Path {
		case "GET /xrpc/com.atproto.server.getSession":
			return jsonResponse(r, `{"did":"did:plc:owner","emailConfirmed":true}`), nil
		case "GET /xrpc/com.atproto.server.getServiceAuth":
			auth++
			if auth == 1 {
				return jsonResponse(r, `{"token":"first"}`), nil
			}
			return jsonResponse(r, `{"token":"fresh"}`), nil
		case "POST /xrpc/app.bsky.video.uploadVideo":
			uploads++
			require.Equal(t, 1, writes)
			require.Equal(t, "Bearer first", r.Header.Get("Authorization"))
			return jsonResponse(r, `{"jobId":"job-1","state":"JOB_STATE_PROCESSING"}`), nil
		case "GET /xrpc/app.bsky.video.getJobStatus":
			checks++
			require.Equal(t, "job-1", r.URL.Query().Get("jobId"))
			require.Equal(t, "Bearer fresh", r.Header.Get("Authorization"))
			return jsonResponse(r, status), nil
		default:
			t.Fatalf("unexpected %s %s", r.Method, r.URL)
			return nil, nil
		}
	})}
	upload := func() (string, error) {
		return uploader.UploadMediaResumable(t.Context(), "access", "did:plc:owner", UploadMediaRequest{
			MimeType: "video/mp4", Size: 4, OpenReaderAt: func(offset int64) (io.ReadCloser, error) {
				opens++
				require.Zero(t, offset)
				return io.NopCloser(strings.NewReader("data")), nil
			},
			BeforeWrite: func(context.Context) error { writes++; return nil },
		}, saved, func(s ResumableMediaUploadState) error { saved = s; return nil })
	}
	id, err := upload()
	require.ErrorIs(t, err, ErrMediaProcessingPending)
	require.Empty(t, id)
	require.Equal(t, "job-1", saved.ProviderMediaID)
	require.Empty(t, saved.OpaqueState)
	require.Equal(t, MediaUploadUploaded, saved.Status)
	require.Zero(t, checks)
	saved.Status = MediaUploadFailed
	id, err = upload()
	require.Equal(t, MediaUploadUploaded, saved.Status)
	require.ErrorIs(t, err, ErrMediaProcessingPending)
	require.Empty(t, id)
	status = `{"jobStatus":{"jobId":"job-1","state":"JOB_STATE_COMPLETED","blob":{"$type":"blob","ref":{"$link":"cid"},"mimeType":"video/mp4","size":4}}}`
	id, err = upload()
	require.NoError(t, err)
	require.JSONEq(t, `{"$type":"blob","ref":{"$link":"cid"},"mimeType":"video/mp4","size":4}`, id)
	require.Equal(t, 1, opens)
	require.Equal(t, 1, writes)
	require.Equal(t, 1, uploads)
	require.Equal(t, 2, checks)
}

func TestBlueskyVideoStatusRequiresReadyBlob(t *testing.T) {
	for _, tc := range []struct {
		name, result string
		want         MediaRetryClassification
	}{
		{"rejected", `{"jobId":"job-1","state":"JOB_STATE_FAILED","message":"bad video"}`, MediaRetryTerminal},
		{"different job", `{"jobId":"job-2","state":"JOB_STATE_COMPLETED","blob":{"$type":"blob","ref":{"$link":"cid"},"mimeType":"video/mp4","size":4}}`, MediaRetryReconcile},
		{"invalid blob", `{"jobId":"job-1","state":"JOB_STATE_COMPLETED","blob":{}}`, MediaRetryReconcile},
		{"unknown", `{"jobId":"job-1","state":"UNKNOWN","blob":{"$type":"blob","ref":{"$link":"cid"},"mimeType":"video/mp4","size":4}}`, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			old := httpClient
			t.Cleanup(func() { httpClient = old })
			checks := 0
			httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				require.Equal(t, "GET", r.Method)
				switch r.URL.Path {
				case "/xrpc/com.atproto.server.getServiceAuth":
					return jsonResponse(r, `{"token":"fresh"}`), nil
				case "/xrpc/app.bsky.video.getJobStatus":
					checks++
					return jsonResponse(r, tc.result), nil
				default:
					t.Fatalf("unexpected %s", r.URL)
					return nil, nil
				}
			})}
			id, err := NewBlueskyAdapter(BlueskyDefaultPDSURL).UploadMediaResumable(t.Context(), "access", "did:plc:owner", UploadMediaRequest{MimeType: "video/mp4"}, ResumableMediaUploadState{ProviderMediaID: "job-1", Status: MediaUploadUploaded}, nil)
			require.Empty(t, id)
			require.Equal(t, 1, checks)
			if tc.want == "" {
				require.ErrorIs(t, err, ErrMediaProcessingPending)
				return
			}
			classification, ok := MediaRetryClassificationForError(err)
			require.True(t, ok)
			require.Equal(t, tc.want, classification)
		})
	}
}

func TestBlueskyVideoPreflightCanRetryRateLimit(t *testing.T) {
	old := httpClient
	t.Cleanup(func() { httpClient = old })
	calls := 0
	httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		require.Equal(t, "/xrpc/com.atproto.server.getSession", r.URL.Path)
		calls++
		return jsonResponseWithStatus(r, http.StatusTooManyRequests, `{}`), nil
	})}
	id, err := NewBlueskyAdapter(BlueskyDefaultPDSURL).UploadMediaResumable(t.Context(), "access", "did:plc:owner", UploadMediaRequest{MimeType: "video/mp4", Reader: strings.NewReader("data"), Size: 4}, ResumableMediaUploadState{}, func(ResumableMediaUploadState) error { t.Fatal("preflight rejected"); return nil })
	require.Equal(t, 1, calls)
	require.Empty(t, id)
	var providerErr *HTTPError
	require.ErrorAs(t, err, &providerErr)
	require.Equal(t, 429, providerErr.StatusCode)
	classification, ok := MediaRetryClassificationForError(err)
	require.True(t, ok)
	require.Equal(t, MediaRetrySafeResume, classification)
}
