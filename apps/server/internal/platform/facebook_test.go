package platform

import (
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestFacebookRejectsProviderUploadURLBeforeSendingCredentials(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	requests := 0
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		requests++
		return jsonResponse(req, `{"video_id":"video-1","upload_url":"https://rupload.facebook.com@evil.example/video-1"}`), nil
	})}

	_, err := NewFacebookAdapter("", "", "").Publish(t.Context(), "page-token", "page-1", &PublishRequest{
		Profile:          "short_video",
		OutputProfile:    "facebook.reel",
		PlatformMediaIDs: []string{"https://media.example/video.mp4"},
		Media:            []MediaItem{{ID: "media-1", MimeType: "video/mp4"}},
	})
	if err == nil || !strings.Contains(err.Error(), "invalid upload URL") {
		t.Fatalf("expected invalid upload URL error, got %v", err)
	}
	if requests != 1 {
		t.Fatalf("credentials were sent after invalid upload URL, requests=%d", requests)
	}
}

func TestFacebookVideoPollKeepsExistingUploadAfterTransientFailure(t *testing.T) {
	originalClient := httpClient
	originalDelay := facebookVideoUploadPollDelay
	defer func() {
		httpClient = originalClient
		facebookVideoUploadPollDelay = originalDelay
	}()
	facebookVideoUploadPollDelay = 0

	statusCalls := 0
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		switch {
		case strings.HasSuffix(req.URL.Path, "/page-1/video_reels"):
			body, _ := io.ReadAll(req.Body)
			form, _ := url.ParseQuery(string(body))
			if form.Get("upload_phase") == "start" {
				return jsonResponse(req, `{"video_id":"video-1","upload_url":"https://rupload.facebook.com/video-1"}`), nil
			}
			return jsonResponse(req, `{"id":"reel-1"}`), nil
		case req.URL.Host == "rupload.facebook.com":
			if req.Header.Get("file_url") != "https://media.example/video.mp4" || req.Body != nil {
				t.Fatal("hosted Reel must pass only the media URL to rupload")
			}
			return jsonResponse(req, `{"success":true}`), nil
		case strings.HasSuffix(req.URL.Path, "/video-1"):
			statusCalls++
			if statusCalls == 1 {
				return &http.Response{StatusCode: http.StatusServiceUnavailable, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(`{"error":{"code":2}}`)), Request: req}, nil
			}
			return jsonResponse(req, `{"status":{"video_status":"ready","processing_phase":{"status":"complete"}}}`), nil
		default:
			t.Fatalf("unexpected request %s", req.URL.String())
			return nil, nil
		}
	})}

	_, err := NewFacebookAdapter("", "", "").Publish(t.Context(), "page-token", "page-1", &PublishRequest{
		Profile:          "short_video",
		OutputProfile:    "facebook.reel",
		PlatformMediaIDs: []string{"https://media.example/video.mp4"},
		Media:            []MediaItem{{ID: "media-1", MimeType: "video/mp4"}},
	})
	if err != nil {
		t.Fatalf("Publish returned error: %v", err)
	}
	if statusCalls != 2 {
		t.Fatalf("expected two status calls, got %d", statusCalls)
	}
}

func TestFacebookVideoResumeOutcomes(t *testing.T) {
	original := httpClient
	defer func() { httpClient = original }()
	const denied = `{"error":{"code":10}}`
	for _, tc := range []struct {
		name, reference       string
		status                int
		statusBody            string
		finish                int
		wantState             PublishSubmissionState
		wantProof             RefusalProof
		wantReference, postID string
	}{
		{"denied read", "fb1:publishing:video-1:post-1", 403, denied, 0, PublishSubmissionPending, "", "fb1:publishing:video-1:post-1", ""},
		{"missing video", "fb1:publishing:video-1", 404, denied, 0, PublishSubmissionPending, "", "fb1:publishing:video-1", ""},
		{"denied read before publishing", "fb1:transfer:video-1", 401, denied, 0, PublishSubmissionPending, "", "fb1:transfer:video-1", ""},
		{"refused finish", "fb1:processing:video-1", 200, `{"status":{"video_status":"ready"}}`, 403, PublishSubmissionRejected, RefusalAnswered, "fb1:publishing:video-1", ""},
		{"failed before publishing", "fb1:processing:video-1", 200, `{"status":{"video_status":"error"}}`, 0, PublishSubmissionNotSent, RefusalNotSent, "fb1:processing:video-1", ""},
		{"failed after publishing was asked", "fb1:publishing:video-1", 200, `{"status":{"video_status":"error"}}`, 0, PublishSubmissionRejected, RefusalReported, "fb1:publishing:video-1", ""},
		{"live", "fb1:publishing:video-1:post-1", 200, `{"status":{"video_status":"published"}}`, 0, PublishSubmissionAccepted, "", "fb1:publishing:video-1:post-1", "video-1"},
		{"live with a failed later step", "fb1:publishing:video-1", 200, `{"status":{"processing_phase":{"status":"error"},"publishing_phase":{"status":"complete"}}}`, 0, PublishSubmissionAccepted, "", "fb1:publishing:video-1", "video-1"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				if r.Method == http.MethodGet {
					return jsonResponseWithStatus(r, tc.status, tc.statusBody), nil
				}
				require.NotZero(t, tc.finish, "unexpected write")
				return jsonResponseWithStatus(r, tc.finish, denied), nil
			})}
			result, err := NewFacebookAdapter("", "", "").ResumePublish(t.Context(), "token", "page", &PublishRequest{OutputProfile: "facebook.reel"}, tc.reference)
			require.Equal(t, tc.wantState, result.SubmissionState)
			require.Equal(t, tc.wantProof, result.RefusalProof())
			require.Equal(t, tc.wantReference, result.ProviderReference)
			require.Equal(t, tc.postID, result.ExternalID)
			if tc.status != http.StatusOK {
				require.Error(t, err)
				require.False(t, ErrorProvesRefusal(err))
			}
		})
	}
}

func TestFacebookUnreadableCheckpointIsNoRefusal(t *testing.T) {
	result, err := NewFacebookAdapter("", "", "").ResumePublish(t.Context(), "token", "page", &PublishRequest{}, "fb9:video-1")
	require.ErrorIs(t, err, ErrUnreadableCheckpoint)
	require.Equal(t, PublishSubmissionUnknown, result.SubmissionState)
}

// Without the saved publish intent the finish call is not made. Naming the
// publishing stage would make the Reel wait for a call nobody sent.
func TestFacebookFinishThatWasNotSavedStaysUnsent(t *testing.T) {
	original := httpClient
	defer func() { httpClient = original }()
	httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		require.Equal(t, http.MethodGet, r.Method)
		return jsonResponse(r, `{"status":{"video_status":"ready"}}`), nil
	})}
	req := &PublishRequest{OutputProfile: "facebook.reel"}
	req.SetWriteFence(nil, func(PublishResult) error { return errors.New("database unavailable") })
	result, err := NewFacebookAdapter("", "", "").ResumePublish(t.Context(), "token", "page", req, "fb1:processing:video-1")
	require.ErrorContains(t, err, "database unavailable")
	require.Equal(t, PublishSubmissionPending, result.SubmissionState)
	require.Empty(t, result.ProviderState+result.ProviderReference, "the saved stage stays")
}

// Meta can accept the finish call and still answer HTTP 5xx with Graph code 1.
// Only a client error proves the finish was refused.
func TestFacebookReelFinishUnknownErrorIsRejectedOnlyForClientErrors(t *testing.T) {
	for _, tc := range []struct {
		name           string
		status         int
		wantStatus     int
		wantSubmission PublishSubmissionState
		wantRetry      PublishRetrySafety
		wantCode       string
	}{
		{"client error", http.StatusBadRequest, http.StatusBadRequest, PublishSubmissionRejected, PublishRetrySafe, "meta:rejected:1"},
		{"server error", http.StatusInternalServerError, http.StatusInternalServerError, PublishSubmissionPending, PublishRetryReconcileOnly, "meta:transient:1"},
		{"request timeout", http.StatusRequestTimeout, http.StatusRequestTimeout, PublishSubmissionPending, PublishRetryReconcileOnly, "meta:transient:1"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			original := httpClient
			defer func() { httpClient = original }()
			httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
				switch {
				case req.URL.Host == "rupload.facebook.com":
					return jsonResponse(req, `{"success":true}`), nil
				case req.Method == http.MethodGet:
					return jsonResponse(req, `{"status":{"video_status":"ready","uploading_phase":{"status":"complete"}}}`), nil
				}
				body, _ := io.ReadAll(req.Body)
				form, _ := url.ParseQuery(string(body))
				if form.Get("upload_phase") == "start" {
					return jsonResponse(req, `{"video_id":"video-1","upload_url":"https://rupload.facebook.com/video-1"}`), nil
				}
				return jsonResponseWithStatus(req, tc.status, `{"error":{"message":"An unknown error occurred","code":1}}`), nil
			})}

			result, err := NewFacebookAdapter("", "", "").Publish(t.Context(), "page-token", "page-1", &PublishRequest{
				Profile:          "short_video",
				OutputProfile:    "facebook.reel",
				PlatformMediaIDs: []string{"https://media.example/video.mp4"},
				Media:            []MediaItem{{ID: "media-1", MimeType: "video/mp4"}},
			})
			var providerErr *HTTPError
			if !errors.As(err, &providerErr) || providerErr.Code != tc.wantCode || providerErr.StatusCode != tc.wantStatus {
				t.Fatalf("unexpected provider error %v", err)
			}
			if result.SubmissionState != tc.wantSubmission || result.RetrySafety != tc.wantRetry || result.ProviderReference != "fb1:publishing:video-1" {
				t.Fatalf("finish outcome must follow the provider status: %+v", result)
			}
		})
	}
}

func TestFacebookVideoPhases(t *testing.T) {
	for _, status := range []string{"error", "expired", "failed", "upload_failed", "processing_failed", "publishing_failed"} {
		s := facebookVideoStatus{VideoStatus: status, UploadingPhase: facebookVideoPhase{Status: "complete"}}
		if !s.failed() || s.uploadComplete() {
			t.Errorf("%s must stop processing", status)
		}
	}
	for _, status := range []string{"complete", "completed"} {
		s := facebookVideoStatus{UploadingPhase: facebookVideoPhase{Status: status}}
		if !s.uploadComplete() {
			t.Errorf("upload %s did not allow finish", status)
		}
		s.ProcessingPhase.Status = "failed"
		if !s.failed() {
			t.Error("phase failure ignored")
		}
	}
	if (facebookVideoStatus{VideoStatus: "unknown"}).uploadComplete() {
		t.Fatal("unknown state must wait")
	}
}
