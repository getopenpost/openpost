package platform

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestLinkedInResumesAcceptedMedia(t *testing.T) {
	for _, tc := range []struct{ kind, mime, init, statusURL string }{
		{"video", "video/mp4", `{"value":{"video":"urn:li:video:asset","uploadToken":"secret","uploadInstructions":[{"uploadUrl":"https://www.linkedin.com/dms-uploads/video","firstByte":0,"lastByte":3}]}}`, "https://api.linkedin.com/rest/videos/urn%3Ali%3Avideo%3Aasset"},
		{"document", "application/pdf", `{"value":{"document":"urn:li:document:asset","uploadUrl":"https://www.linkedin.com/dms-uploads/document"}}`, "https://api.linkedin.com/rest/documents/urn%3Ali%3Adocument%3Aasset"},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			uploader := NewLinkedInAdapter("", "", "", false)
			old := httpClient
			t.Cleanup(func() { httpClient = old })
			urn := "urn:li:" + tc.kind + ":asset"
			var saved ResumableMediaUploadState
			var opens, writes, mutations, checks int
			status := `{"status":"PROCESSING"}`
			httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				if r.Method != "GET" {
					mutations++
					require.Equal(t, writes, mutations)
				}
				switch r.Method + " " + r.URL.String() {
				case "POST https://api.linkedin.com/rest/" + tc.kind + "s?action=initializeUpload":
					return jsonResponse(r, tc.init), nil
				case "PUT https://www.linkedin.com/dms-uploads/" + tc.kind:
					body, err := io.ReadAll(r.Body)
					require.NoError(t, err)
					require.Equal(t, "data", string(body))
					resp := jsonResponse(r, "")
					resp.Header.Set("ETag", `"part"`)
					return resp, nil
				case "POST https://api.linkedin.com/rest/videos?action=finalizeUpload":
					return jsonResponse(r, "{}"), nil
				case "GET " + tc.statusURL:
					checks++
					require.Equal(t, urn, saved.ProviderMediaID)
					if checks == 1 {
						require.Equal(t, MediaUploadUploaded, saved.Status)
					}
					return jsonResponse(r, status), nil
				default:
					t.Fatalf("unexpected %s %s", r.Method, r.URL)
					return nil, nil
				}
			})}
			upload := func() (string, error) {
				return uploader.UploadMediaResumable(t.Context(), "token", "abc", UploadMediaRequest{
					MimeType: tc.mime, Size: 4, OpenReaderAt: func(offset int64) (io.ReadCloser, error) {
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
			require.Equal(t, 1, checks)
			require.Equal(t, MediaRetryReconcile, saved.RetryClassification)
			require.Empty(t, saved.OpaqueState)
			status = `{"status":"NEW_UNKNOWN"}`
			id, err = upload()
			require.Error(t, err)
			require.Empty(t, id)
			classification, ok := MediaRetryClassificationForError(err)
			require.True(t, ok)
			require.Equal(t, MediaRetryReconcile, classification)
			// The publisher records a failed check before trying the same URN again.
			saved.Status = MediaUploadFailed
			status = `{"status":"PROCESSING"}`
			id, err = upload()
			require.ErrorIs(t, err, ErrMediaProcessingPending)
			require.Empty(t, id)
			require.Equal(t, MediaUploadUploaded, saved.Status)
			status = `{"status":"AVAILABLE"}`
			id, err = upload()
			require.NoError(t, err)
			require.Equal(t, urn, id)
			require.Equal(t, 4, checks)
			require.Equal(t, 1, opens)
			if tc.kind == "video" {
				require.Equal(t, 3, mutations)
			} else {
				require.Equal(t, 2, mutations)
			}
		})
	}
}

func TestLinkedInRejectedMediaIsTerminal(t *testing.T) {
	old := httpClient
	t.Cleanup(func() { httpClient = old })
	checks := 0
	httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		require.Equal(t, "GET", r.Method)
		checks++
		return jsonResponse(r, `{"status":"PROCESSING_FAILED","processingFailureReason":"bad codec"}`), nil
	})}
	id, err := NewLinkedInAdapter("", "", "", false).UploadMediaResumable(t.Context(), "token", "abc", UploadMediaRequest{MimeType: "video/mp4"}, ResumableMediaUploadState{ProviderMediaID: "urn:li:video:asset", Status: MediaUploadUploaded}, nil)
	require.ErrorContains(t, err, "bad codec")
	require.Empty(t, id)
	classification, ok := MediaRetryClassificationForError(err)
	require.True(t, ok)
	require.Equal(t, MediaRetryTerminal, classification)
	require.Equal(t, 1, checks)
}

func TestLinkedInUploadRegistrationCanRetryRateLimit(t *testing.T) {
	old := httpClient
	t.Cleanup(func() { httpClient = old })
	calls := 0
	httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		require.Equal(t, "https://api.linkedin.com/rest/videos?action=initializeUpload", r.URL.String())
		calls++
		return jsonResponseWithStatus(r, http.StatusTooManyRequests, `{}`), nil
	})}
	id, err := NewLinkedInAdapter("", "", "", false).UploadMediaResumable(t.Context(), "token", "abc", UploadMediaRequest{MimeType: "video/mp4", Reader: strings.NewReader("data"), Size: 4}, ResumableMediaUploadState{}, func(ResumableMediaUploadState) error { t.Fatal("registration rejected"); return nil })
	require.Equal(t, 1, calls)
	require.Empty(t, id)
	var providerErr *HTTPError
	require.ErrorAs(t, err, &providerErr)
	require.Equal(t, 429, providerErr.StatusCode)
	classification, ok := MediaRetryClassificationForError(err)
	require.True(t, ok)
	require.Equal(t, MediaRetrySafeResume, classification)
}
