package platform

import (
	"context"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestThreadsAuthorizationRequestsExactlyItsPermissions(t *testing.T) {
	authURL, _ := NewThreadsAdapter("client", "secret", "https://app.example/callback").GenerateAuthURL("state")
	parsed, err := url.Parse(authURL)
	if err != nil {
		t.Fatal(err)
	}
	// Meta refuses the whole request when an app lacks one of the permissions.
	require.Equal(t, "threads_basic threads_content_publish threads_read_replies threads_manage_mentions threads_manage_replies threads_manage_insights threads_location_tagging", parsed.Query().Get("scope"))
}

func TestThreadsExchangeCodeRecordsGrantedOptionalScopes(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		if req.URL.Host == "graph.threads.net" {
			if req.URL.Path == "/oauth/access_token" {
				return jsonResponse(req, `{"access_token":"short","user_id":12345}`), nil
			}
			if req.URL.Path == "/access_token" {
				return jsonResponse(req, `{"access_token":"long","expires_in":5184000}`), nil
			}
		}
		t.Fatalf("unexpected request %s %s", req.Method, req.URL.String())
		return nil, nil
	})}

	token, err := NewThreadsAdapter("client", "secret", "https://app.example/callback").
		ExchangeCode(context.Background(), "code", nil)
	if err != nil {
		t.Fatalf("ExchangeCode returned error: %v", err)
	}
	if token.AccessToken != "long" || !strings.Contains(token.Extra["scope"], "threads_manage_insights") || !strings.Contains(token.Extra["scope"], "threads_location_tagging") {
		t.Fatalf("expected token with analytics and location scopes, got %#v", token)
	}
}

func TestThreadsPublishMixedMediaCarousel(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	childCount := 0
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		switch {
		case req.Method == http.MethodPost && req.URL.String() == "https://graph.threads.net/v1.0/user-1/threads":
			body, err := io.ReadAll(req.Body)
			if err != nil {
				t.Fatalf("reading container body: %v", err)
			}
			form, err := url.ParseQuery(string(body))
			if err != nil {
				t.Fatalf("parsing container body: %v", err)
			}
			if form.Get(oauthParamAccessToken) != "threads-token" {
				t.Fatalf("unexpected access token in %#v", form)
			}
			if form.Get("is_carousel_item") == "true" {
				childCount++
				if childCount == 1 && (form.Get("media_type") != "IMAGE" || form.Get("image_url") != "https://cdn.example/image.jpg") {
					t.Fatalf("unexpected image item form %#v", form)
				}
				if childCount == 2 && (form.Get("media_type") != "VIDEO" || form.Get("video_url") != "https://cdn.example/video.mp4") {
					t.Fatalf("unexpected video item form %#v", form)
				}
				return jsonResponse(req, `{"id":"`+[]string{"child-1", "child-2"}[childCount-1]+`"}`), nil
			}
			if form.Get("media_type") != "CAROUSEL" || form.Get("children") != "child-1,child-2" || form.Get(jsonFieldText) != "Launch" {
				t.Fatalf("unexpected carousel form %#v", form)
			}
			return jsonResponse(req, `{"id":"carousel-1"}`), nil
		case req.Method == http.MethodGet && (req.URL.Path == "/v1.0/child-1" || req.URL.Path == "/v1.0/child-2" || req.URL.Path == "/v1.0/carousel-1"):
			return jsonResponse(req, `{"status":"FINISHED"}`), nil
		case req.Method == http.MethodPost && req.URL.String() == "https://graph.threads.net/v1.0/user-1/threads_publish":
			body, err := io.ReadAll(req.Body)
			if err != nil {
				t.Fatalf("reading publish body: %v", err)
			}
			form, err := url.ParseQuery(string(body))
			if err != nil || form.Get("creation_id") != "carousel-1" {
				t.Fatalf("unexpected publish form %#v err=%v", form, err)
			}
			return jsonResponse(req, `{"id":"thread-1"}`), nil
		default:
			t.Fatalf("unexpected request %s %s", req.Method, req.URL.String())
			return nil, nil
		}
	})}

	id, err := NewThreadsAdapter("", "", "").Publish(context.Background(), "threads-token", "user-1", &PublishRequest{
		Content:          "Launch",
		PlatformMediaIDs: []string{"https://cdn.example/image.jpg", "https://cdn.example/video.mp4"},
		Media:            []MediaItem{{MimeType: "image/jpeg"}, {MimeType: "video/mp4"}},
	})

	if err != nil {
		t.Fatalf("Publish returned error: %v", err)
	}
	if id.ExternalID != "thread-1" {
		t.Fatalf("expected thread-1, got %q", id)
	}
}

// threadsCarouselWithFailingDownloads serves a three-image Threads carousel
// whose second image Threads cannot download for the first failures attempts.
func threadsCarouselWithFailingDownloads(t *testing.T, failures int) (secondItemAttempts *int, published *bool) {
	t.Helper()
	originalClient, originalBackoff := httpClient, metaPropagationBackoff
	t.Cleanup(func() { httpClient, metaPropagationBackoff = originalClient, originalBackoff })
	metaPropagationBackoff = time.Millisecond

	attempts, publishedCarousel := 0, false
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		switch {
		case req.Method == http.MethodPost && req.URL.Path == "/v1.0/user-1/threads":
			require.NoError(t, req.ParseForm())
			form := req.PostForm
			switch form.Get("image_url") {
			case "https://media.example/1.jpg":
				return jsonResponse(req, `{"id":"child-1"}`), nil
			case "https://media.example/2.jpg":
				attempts++
				if attempts <= failures {
					// Captured from Meta for a media URL it could not fetch.
					return jsonResponseWithStatus(req, http.StatusBadRequest, `{"error":{"message":"Media download has failed.","type":"OAuthException","code":1,"error_subcode":2207052,"is_transient":false,"error_user_title":"Media download failed","fbtrace_id":"trace-2"}}`), nil
				}
				return jsonResponse(req, `{"id":"child-2"}`), nil
			case "https://media.example/3.jpg":
				return jsonResponse(req, `{"id":"child-3"}`), nil
			}
			if form.Get("media_type") == "CAROUSEL" && form.Get("children") == "child-1,child-2,child-3" {
				return jsonResponse(req, `{"id":"carousel-1"}`), nil
			}
		case req.Method == http.MethodGet && strings.HasPrefix(req.URL.Path, "/v1.0/"):
			return jsonResponse(req, `{"status":"FINISHED"}`), nil
		case req.Method == http.MethodPost && req.URL.Path == "/v1.0/user-1/threads_publish":
			publishedCarousel = true
			return jsonResponse(req, `{"id":"thread-1"}`), nil
		}
		t.Fatalf("unexpected request %s %s", req.Method, req.URL.Path)
		return nil, nil
	})}
	return &attempts, &publishedCarousel
}

func threadsThreeImageCarousel() *PublishRequest {
	return &PublishRequest{
		Content:          "Launch",
		PlatformMediaIDs: []string{"https://media.example/1.jpg", "https://media.example/2.jpg", "https://media.example/3.jpg"},
		Media:            []MediaItem{{MimeType: "image/jpeg"}, {MimeType: "image/jpeg"}, {MimeType: "image/jpeg"}},
	}
}

// Issue #590: Threads fails to download one carousel image with code 1 and
// subcode 2207052, and the same post succeeds when tried again.
func TestThreadsCarouselRetriesItemThatThreadsFailedToDownload(t *testing.T) {
	attempts, published := threadsCarouselWithFailingDownloads(t, 1)

	result, err := NewThreadsAdapter("", "", "").Publish(context.Background(), "threads-token", "user-1", threadsThreeImageCarousel())

	require.NoError(t, err)
	require.Equal(t, "thread-1", result.ExternalID)
	require.Equal(t, 2, *attempts)
	require.True(t, *published)
}

func TestThreadsCarouselDownloadFailureIdentifiesItemAndOperation(t *testing.T) {
	attempts, published := threadsCarouselWithFailingDownloads(t, 100)

	_, err := NewThreadsAdapter("", "", "").Publish(context.Background(), "threads-token", "user-1", threadsThreeImageCarousel())

	var providerErr *HTTPError
	require.ErrorAs(t, err, &providerErr)
	require.Equal(t, http.StatusBadRequest, providerErr.StatusCode)
	require.Equal(t, "meta:media_download_failed:1:2207052", providerErr.Code)
	require.Equal(t, 2, FailedMediaItem(err))
	require.Equal(t, "media_item=2 operation=create_container subcode=2207052 trace_id=trace-2", ProviderErrorDiagnostic(err))
	require.Equal(t, 5, *attempts, "creating the item container is retried a bounded number of times")
	require.False(t, *published)
}

func TestThreadsCarouselFailureDiagnostics(t *testing.T) {
	const privateMessage = "https://media.example/private?access_token=secret"
	for _, tc := range []struct {
		name, path, diagnostic string
		item, status           int
		containerStatus        string
	}{
		{"child status", "/v1.0/child-2", "media_item=2 operation=container_status", 2, http.StatusOK, "ERROR"},
		{"carousel creation", "/v1.0/user-1/threads", "operation=create_container", 0, http.StatusBadGateway, ""},
		{"carousel status", "/v1.0/carousel-1", "operation=container_status", 0, http.StatusOK, "EXPIRED"},
		{"publication", "/v1.0/user-1/threads_publish", "operation=publish_container", 0, http.StatusBadGateway, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, published := threadsCarouselWithFailingDownloads(t, 0)
			success := httpClient.Transport
			httpClient.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
				if req.URL.Path != tc.path || req.PostFormValue("is_carousel_item") == "true" {
					return success.RoundTrip(req)
				}
				if tc.containerStatus != "" {
					return jsonResponse(req, `{"status":"`+tc.containerStatus+`","error_message":"`+privateMessage+`"}`), nil
				}
				return jsonResponseWithStatus(req, tc.status, `{"error":{"code":1,"error_subcode":2207052,"fbtrace_id":"trace-1","message":"`+privateMessage+`"}}`), nil
			})

			request := threadsThreeImageCarousel()
			var stages []string
			track := func(result PublishResult) error {
				stages = append(stages, result.ProviderState)
				return nil
			}
			request.SetWriteFence(track, track)
			result, err := NewThreadsAdapter("", "", "").Publish(t.Context(), "threads-token", "user-1", request)
			require.Error(t, err)
			require.NotContains(t, err.Error(), "secret")
			require.NotContains(t, err.Error(), "carousel item 0")
			require.Equal(t, tc.item, FailedMediaItem(err))
			if tc.path == "/v1.0/user-1/threads_publish" {
				require.Contains(t, stages, "threads:v1:publishing")
				require.NotEqual(t, PublishSubmissionRejected, result.SubmissionState)
				require.Equal(t, PublishRetryReconcileOnly, result.RetrySafety)
			} else {
				require.False(t, *published)
				require.Equal(t, RefusalNotSent, result.RefusalProof())
				require.Equal(t, PublishRetrySafe, result.RetrySafety)
				require.NotContains(t, stages, "threads:v1:publishing")
			}
			var providerErr *HTTPError
			if tc.containerStatus != "" {
				require.NotErrorAs(t, err, &providerErr)
				require.Equal(t, tc.diagnostic, ProviderErrorDiagnostic(err))
			} else {
				require.ErrorAs(t, err, &providerErr)
				require.Equal(t, tc.status, providerErr.StatusCode)
				require.Equal(t, "meta:transient:1", providerErr.Code)
				require.Equal(t, tc.diagnostic+" subcode=2207052 trace_id=trace-1", ProviderErrorDiagnostic(err))
			}
		})
	}
}

func TestThreadsChildProcessingResumesWithoutRecreatingItems(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
		body   string
	}{
		{"unavailable", http.StatusBadGateway, `{"error":{"code":1,"message":"secret"}}`},
		{"timeout", http.StatusRequestTimeout, `{}`},
		{"still processing", http.StatusOK, `{"status":"IN_PROGRESS"}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			attempts, published := threadsCarouselWithFailingDownloads(t, 0)
			success := httpClient.Transport
			polls := 0
			httpClient.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
				if req.URL.Path != "/v1.0/child-2" {
					return success.RoundTrip(req)
				}
				polls++
				return jsonResponseWithStatus(req, tc.status, tc.body), nil
			})
			adapter := NewThreadsAdapter("", "", "")
			request := threadsThreeImageCarousel()
			var saved PublishResult
			request.SetWriteFence(nil, func(result PublishResult) error { saved = result; return nil })
			result, err := adapter.Publish(t.Context(), "threads-token", "user-1", request)
			require.Equal(t, PublishSubmissionPending, result.SubmissionState)
			require.Equal(t, PublishRetryReconcileOnly, result.RetrySafety)
			require.Equal(t, saved.ProviderReference, result.ProviderReference)
			require.NotContains(t, saved.ProviderReference, "https")
			if tc.status != http.StatusOK {
				require.Error(t, err)
				require.NotContains(t, err.Error(), "secret")
				require.Equal(t, "media_item=2 operation=container_status", ProviderErrorDiagnostic(err))
			} else {
				require.NoError(t, err)
			}
			require.Equal(t, 1, polls)
			require.False(t, *published)
			httpClient.Transport = success
			result, err = adapter.ResumePublish(t.Context(), "threads-token", "user-1", request, saved.ProviderReference)
			require.NoError(t, err)
			require.Equal(t, "thread-1", result.ExternalID)
			require.True(t, *published)
			require.Equal(t, 1, *attempts)
		})
	}
}

func TestThreadsMediaValidationDoesNotExposePrivateURL(t *testing.T) {
	for _, count := range []int{1, 2} {
		req := threadsThreeImageCarousel()
		req.PlatformMediaIDs = req.PlatformMediaIDs[:count]
		req.Media = req.Media[:count]
		req.PlatformMediaIDs[0] = "http://private.example/file?token=secret"
		_, err := NewThreadsAdapter("", "", "").Publish(t.Context(), "threads-token", "user-1", req)
		require.ErrorContains(t, err, "HTTPS")
		require.NotContains(t, err.Error(), "private.example")
		require.NotContains(t, err.Error(), "secret")
		require.Empty(t, ProviderErrorDiagnostic(err))
	}
}

// Issue #553: a rendition-wide spoiler marks media only, so a text-only
// thread reply is published without is_spoiler_media.
func TestThreadsTextReplyOmitsSpoilerMedia(t *testing.T) {
	originalClient := httpClient
	defer func() { httpClient = originalClient }()

	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		switch {
		case req.Method == http.MethodPost && req.URL.String() == "https://graph.threads.net/v1.0/user-1/threads":
			body, err := io.ReadAll(req.Body)
			if err != nil {
				t.Fatalf("reading container body: %v", err)
			}
			form, err := url.ParseQuery(string(body))
			if err != nil {
				t.Fatalf("parsing container body: %v", err)
			}
			if form.Get("media_type") != "TEXT" || form.Has("is_spoiler_media") {
				t.Fatalf("unexpected text reply form %#v", form)
			}
			return jsonResponse(req, `{"id":"container-1"}`), nil
		case req.Method == http.MethodGet && req.URL.Path == "/v1.0/container-1":
			return jsonResponse(req, `{"status":"FINISHED"}`), nil
		case req.Method == http.MethodPost && req.URL.String() == "https://graph.threads.net/v1.0/user-1/threads_publish":
			return jsonResponse(req, `{"id":"reply-1"}`), nil
		default:
			t.Fatalf("unexpected request %s %s", req.Method, req.URL.String())
			return nil, nil
		}
	})}

	_, err := NewThreadsAdapter("", "", "").Publish(context.Background(), "threads-token", "user-1", &PublishRequest{
		Content:   "Text-only reply",
		ReplyToID: "root-1",
		Settings:  map[string]any{"spoiler": true},
	})
	if err != nil {
		t.Fatalf("Publish returned error: %v", err)
	}
}

func TestThreadsCarouselParentWaitsThroughReadinessRejection(t *testing.T) {
	_, published := threadsCarouselWithFailingDownloads(t, 0)
	success := httpClient.Transport
	status := "IN_PROGRESS"
	parents, rejections := 0, 0
	var saved string
	httpClient.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		switch r.URL.Path {
		case "/v1.0/user-1/threads":
			if r.PostFormValue("media_type") == "CAROUSEL" {
				parents++
			}
		case "/v1.0/carousel-1":
			require.Equal(t, "th1:container:carousel-1", saved, "persist the parent before polling")
			return jsonResponse(r, `{"status":"`+status+`"}`), nil
		case "/v1.0/user-1/threads_publish":
			require.Equal(t, "carousel-1", r.PostFormValue("creation_id"))
			if rejections < 5 {
				rejections++
				return jsonResponseWithStatus(r, http.StatusBadRequest, `{"error":{"code":24,"error_subcode":4279009,"message":"not ready"}}`), nil
			}
		}
		return success.RoundTrip(r)
	})
	adapter := NewThreadsAdapter("", "", "")
	req := threadsThreeImageCarousel()
	req.SetWriteFence(func(PublishResult) error { return nil }, func(result PublishResult) error { saved = result.ProviderReference; return nil })
	result, err := adapter.Publish(t.Context(), "token", "user-1", req)
	require.NoError(t, err)
	require.Equal(t, PublishSubmissionPending, result.SubmissionState)
	status = "FINISHED"
	retry, err := adapter.ResumePublish(t.Context(), "token", "user-1", req, result.ProviderReference)
	require.Error(t, err)
	require.Equal(t, result.ProviderReference, retry.ProviderReference)
	require.False(t, *published)
	result, err = adapter.ResumePublish(t.Context(), "token", "user-1", req, retry.ProviderReference)
	require.NoError(t, err)
	require.Equal(t, "thread-1", result.ExternalID)
	require.Equal(t, 1, parents)
}
