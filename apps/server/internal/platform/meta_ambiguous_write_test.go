package platform_test

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/lifecycle"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// Meta can accept a publish write and still answer with HTTP 5xx and Graph
// error code 1 ("An unknown error occurred"). These tests run the real adapters
// against a fake Graph server, through the durable provider-write fence and the
// manual-retry rule, to prove that such an answer never offers a second write.

const unknownErrorBody = `{"error":{"message":"An unknown error occurred","type":"OAuthException","code":1,"fbtrace_id":"trace-1"}}`

// fakeGraph counts every write by endpoint (and Facebook video upload phase)
// and answers each request through respond.
type fakeGraph struct {
	t      *testing.T
	writes map[string]int
	// reads counts GET requests, such as container and video status checks.
	reads int
	// header is added to every response, for example Retry-After.
	header  http.Header
	respond func(r *http.Request, form url.Values) (int, string)
}

// transportFailure is the status a respond function returns to make the
// request fail without any provider response, after the write was counted.
const transportFailure = -1

func (g *fakeGraph) RoundTrip(r *http.Request) (*http.Response, error) {
	form := url.Values{}
	if r.Method == http.MethodPost && r.Body != nil && r.Header.Get("Content-Type") == "application/x-www-form-urlencoded" {
		raw, err := io.ReadAll(r.Body)
		require.NoError(g.t, err)
		form, err = url.ParseQuery(string(raw))
		require.NoError(g.t, err)
	}
	if r.Method == http.MethodPost {
		key := r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:]
		if phase := form.Get("upload_phase"); phase != "" {
			key += ":" + phase
		}
		g.writes[key]++
	}
	if r.Method == http.MethodGet {
		g.reads++
	}
	status, body := g.respond(r, form)
	if status == transportFailure {
		return nil, errors.New("connection reset by peer")
	}
	header := http.Header{"Content-Type": []string{"application/json"}}
	for name, values := range g.header {
		header[name] = values
	}
	return &http.Response{
		StatusCode: status,
		Header:     header,
		Body:       io.NopCloser(strings.NewReader(body)),
		Request:    r,
	}, nil
}

type metaWriteScenario struct {
	name     string
	provider string
	account  string
	request  platform.PublishRequest
	// finalWrite names the one endpoint whose write publishes the post.
	finalWrite string
	// pending reports that the adapter checkpoints provider state before the
	// final write, so an unconfirmed final write waits for reconciliation
	// instead of ending the delivery as ambiguous.
	pending bool
	// rejectsClientError reports that a 4xx answer to the final write is a
	// definite, retry-safe rejection. Instagram keeps its checkpoint instead.
	rejectsClientError bool
	// answers returns the fake provider's behaviour when the final write ends
	// with the given status and the Graph "unknown error" body.
	answers func(t *testing.T, finalStatus int) func(r *http.Request, form url.Values) (int, string)
	// responseHeader is added to every fake response.
	responseHeader http.Header
}

func facebookPhotoRequest(count int) platform.PublishRequest {
	request := platform.PublishRequest{Content: "Launch update"}
	for index := 0; index < count; index++ {
		request.PlatformMediaIDs = append(request.PlatformMediaIDs, "https://media.example/photo-"+string(rune('a'+index))+".jpg")
		request.Media = append(request.Media, platform.MediaItem{ID: "media", MimeType: "image/jpeg"})
	}
	return request
}

func metaWriteScenarios() []metaWriteScenario {
	pathEndsWith := func(r *http.Request, suffix string) bool { return strings.HasSuffix(r.URL.Path, suffix) }
	return []metaWriteScenario{
		{
			name: "facebook text post", provider: "facebook", account: "page-1", rejectsClientError: true,
			request: platform.PublishRequest{Content: "Launch update"}, finalWrite: "feed",
			answers: func(t *testing.T, status int) func(*http.Request, url.Values) (int, string) {
				return func(r *http.Request, _ url.Values) (int, string) {
					require.True(t, pathEndsWith(r, "/page-1/feed"), r.URL.Path)
					return status, unknownErrorBody
				}
			},
		},
		{
			name: "facebook photo", provider: "facebook", account: "page-1", rejectsClientError: true,
			request: facebookPhotoRequest(1), finalWrite: "photos",
			answers: func(t *testing.T, status int) func(*http.Request, url.Values) (int, string) {
				return func(r *http.Request, _ url.Values) (int, string) {
					require.True(t, pathEndsWith(r, "/page-1/photos"), r.URL.Path)
					return status, unknownErrorBody
				}
			},
		},
		{
			name: "facebook multi-photo post after unpublished uploads", provider: "facebook", account: "page-1", rejectsClientError: true,
			request: facebookPhotoRequest(2), finalWrite: "feed",
			answers: func(t *testing.T, status int) func(*http.Request, url.Values) (int, string) {
				return func(r *http.Request, _ url.Values) (int, string) {
					switch {
					case pathEndsWith(r, "/page-1/photos"):
						return http.StatusOK, `{"id":"photo-1"}`
					case pathEndsWith(r, "/page-1/feed"):
						return status, unknownErrorBody
					}
					t.Fatalf("unexpected request %s %s", r.Method, r.URL.Path)
					return 0, ""
				}
			},
		},
		{
			name: "facebook reel finish", provider: "facebook", account: "page-1", pending: true, rejectsClientError: true,
			request: platform.PublishRequest{
				Profile: "short_video", OutputProfile: "facebook.reel", Content: "Launch reel",
				PlatformMediaIDs: []string{"https://media.example/reel.mp4"},
				Media:            []platform.MediaItem{{ID: "media", MimeType: "video/mp4"}},
			},
			finalWrite: "video_reels:finish",
			answers: func(t *testing.T, status int) func(*http.Request, url.Values) (int, string) {
				return func(r *http.Request, form url.Values) (int, string) {
					switch {
					case r.URL.Host == "rupload.facebook.com":
						return http.StatusOK, `{"success":true}`
					case pathEndsWith(r, "/page-1/video_reels") && form.Get("upload_phase") == "start":
						return http.StatusOK, `{"video_id":"video-1","upload_url":"https://rupload.facebook.com/video-1"}`
					case pathEndsWith(r, "/page-1/video_reels") && form.Get("upload_phase") == "finish":
						return status, unknownErrorBody
					case r.Method == http.MethodGet && pathEndsWith(r, "/video-1"):
						return http.StatusOK, `{"status":{"video_status":"ready","uploading_phase":{"status":"complete"}}}`
					}
					t.Fatalf("unexpected request %s %s", r.Method, r.URL.Path)
					return 0, ""
				}
			},
		},
		{
			name: "facebook video that is not a reel", provider: "facebook", account: "page-1", rejectsClientError: true,
			request: platform.PublishRequest{
				Content:          "Launch video",
				PlatformMediaIDs: []string{"https://media.example/video.mp4"},
				Media:            []platform.MediaItem{{ID: "media", MimeType: "video/mp4"}},
			},
			finalWrite: "videos",
			answers: func(t *testing.T, status int) func(*http.Request, url.Values) (int, string) {
				return func(r *http.Request, _ url.Values) (int, string) {
					require.True(t, pathEndsWith(r, "/page-1/videos"), r.URL.Path)
					return status, unknownErrorBody
				}
			},
		},
		{
			name: "facebook photo story", provider: "facebook", account: "page-1", rejectsClientError: true,
			request: platform.PublishRequest{
				Profile:          "story",
				PlatformMediaIDs: []string{"https://media.example/story.jpg"},
				Media:            []platform.MediaItem{{ID: "media", MimeType: "image/jpeg"}},
			},
			finalWrite: "photo_stories",
			answers: func(t *testing.T, status int) func(*http.Request, url.Values) (int, string) {
				return func(r *http.Request, _ url.Values) (int, string) {
					switch {
					case pathEndsWith(r, "/page-1/photos"):
						return http.StatusOK, `{"id":"photo-1"}`
					case pathEndsWith(r, "/page-1/photo_stories"):
						return status, unknownErrorBody
					}
					t.Fatalf("unexpected request %s %s", r.Method, r.URL.Path)
					return 0, ""
				}
			},
		},
		{
			name: "instagram photo story", provider: "instagram", account: "ig-1", pending: true,
			request: platform.PublishRequest{
				Profile:          "story",
				PlatformMediaIDs: []string{"https://media.example/story.jpg"},
				Media:            []platform.MediaItem{{ID: "media", MimeType: "image/jpeg"}},
			},
			finalWrite: "media_publish",
			answers: func(t *testing.T, status int) func(*http.Request, url.Values) (int, string) {
				return func(r *http.Request, _ url.Values) (int, string) {
					switch {
					case pathEndsWith(r, "/ig-1/media"):
						return http.StatusOK, `{"id":"container-1"}`
					case r.Method == http.MethodGet && pathEndsWith(r, "/container-1"):
						return http.StatusOK, `{"status_code":"FINISHED"}`
					case pathEndsWith(r, "/ig-1/media_publish"):
						return status, unknownErrorBody
					}
					t.Fatalf("unexpected request %s %s", r.Method, r.URL.Path)
					return 0, ""
				}
			},
		},
		{
			name: "threads publish", provider: "threads", account: "user-1", pending: true, rejectsClientError: true,
			request:    platform.PublishRequest{Content: "Launch update"},
			finalWrite: "threads_publish",
			answers: func(t *testing.T, status int) func(*http.Request, url.Values) (int, string) {
				return func(r *http.Request, _ url.Values) (int, string) {
					switch {
					case pathEndsWith(r, "/user-1/threads"):
						return http.StatusOK, `{"id":"container-1"}`
					case r.Method == http.MethodGet && pathEndsWith(r, "/container-1"):
						return http.StatusOK, `{"status":"FINISHED"}`
					case pathEndsWith(r, "/user-1/threads_publish"):
						return status, unknownErrorBody
					}
					t.Fatalf("unexpected request %s %s", r.Method, r.URL.Path)
					return 0, ""
				}
			},
		},
		{
			name: "instagram media publish", provider: "instagram", account: "ig-1", pending: true,
			request: platform.PublishRequest{
				Content:          "Launch update",
				PlatformMediaIDs: []string{"https://media.example/photo.jpg"},
				Media:            []platform.MediaItem{{ID: "media", MimeType: "image/jpeg"}},
			},
			finalWrite: "media_publish",
			answers: func(t *testing.T, status int) func(*http.Request, url.Values) (int, string) {
				return func(r *http.Request, _ url.Values) (int, string) {
					switch {
					case pathEndsWith(r, "/ig-1/media"):
						return http.StatusOK, `{"id":"container-1"}`
					case r.Method == http.MethodGet && pathEndsWith(r, "/container-1"):
						return http.StatusOK, `{"status_code":"FINISHED"}`
					case pathEndsWith(r, "/ig-1/media_publish"):
						return status, unknownErrorBody
					}
					t.Fatalf("unexpected request %s %s", r.Method, r.URL.Path)
					return 0, ""
				}
			},
		},
	}
}

// metaWriteRun is one send of a scenario through the durable write fence.
type metaWriteRun struct {
	graph   *fakeGraph
	db      *bun.DB
	service *providerwrite.Service
	input   providerwrite.Input
	send    providerwrite.SendFunc
	resume  providerwrite.ResumeFunc
	sends   int
	// resumes counts calls of the adapter's resume function, which proves that
	// a due pass really reached the provider-state check.
	resumes int
	err     error
}

func runMetaWrite(t *testing.T, scenario metaWriteScenario, finalStatus int) *metaWriteRun {
	t.Helper()
	run := &metaWriteRun{db: testdb.New(t)}
	run.graph = &fakeGraph{t: t, writes: map[string]int{}, header: scenario.responseHeader, respond: scenario.answers(t, finalStatus)}
	platform.ReplaceHTTPClientForTest(t, &http.Client{Transport: run.graph})
	run.service = providerwrite.New(run.db)
	fingerprint, err := providerwrite.Fingerprint("test", map[string]string{"content": "never persisted"})
	require.NoError(t, err)
	run.input = providerwrite.Input{
		OperationID: "operation-1", AuthorizationID: "authorization-1", WorkspaceID: "workspace-1", PublicationID: "publication-1",
		RenditionID: "rendition-1", SocialAccountID: "account-1", TargetKey: scenario.provider + ":account-1",
		Provider: scenario.provider, Operation: "publish", PayloadFingerprint: fingerprint,
	}
	seedMetaWriteParents(t, run.db, run.input)
	run.send = func(ctx context.Context, control *providerwrite.Control) (platform.PublishResult, error) {
		run.sends++
		request := scenario.request
		control.BindPublishRequest(&request)
		switch scenario.provider {
		case "instagram":
			return platform.NewInstagramAdapter("", "", "").Publish(ctx, "token", scenario.account, &request)
		case "threads":
			return platform.NewThreadsAdapter("", "", "").Publish(ctx, "token", scenario.account, &request)
		}
		return platform.NewFacebookAdapter("", "", "").Publish(ctx, "token", scenario.account, &request)
	}
	// Production hands the adapter's resume function to every write whose
	// provider implements it, and a stored provider reference is resumed
	// instead of sent again.
	run.resume = func(ctx context.Context, control *providerwrite.Control, reference string) (platform.PublishResult, error) {
		run.resumes++
		request := scenario.request
		control.BindPublishRequest(&request)
		var resumer platform.PublishResumer
		switch scenario.provider {
		case "threads":
			resumer = platform.NewThreadsAdapter("", "", "")
		case "instagram":
			resumer = platform.NewInstagramAdapter("", "", "")
		case "facebook":
			resumer = platform.NewFacebookAdapter("", "", "")
		default:
			t.Fatalf("%s has no resume function", scenario.provider)
		}
		return resumer.ResumePublish(ctx, "token", scenario.account, &request, reference)
	}
	_, run.err = run.service.Execute(t.Context(), run.input, run.send, nil, run.resume)
	return run
}

// executeAgain reopens the operation the way a repeated job does, with the
// same send and resume functions.
func (run *metaWriteRun) executeAgain(t *testing.T) error {
	t.Helper()
	_, err := run.service.Execute(t.Context(), run.input, run.send, nil, run.resume)
	return err
}

// makeDue lets the next resume run now instead of after the reconcile delay.
func (run *metaWriteRun) makeDue(t *testing.T) {
	t.Helper()
	_, err := run.db.NewUpdate().Model((*models.ProviderWriteAttempt)(nil)).
		Set("reconcile_after = ?", time.Now().UTC().Add(-time.Minute)).
		Where("operation_id = ?", run.input.OperationID).Exec(t.Context())
	require.NoError(t, err)
}

// seedMetaWriteParents stores the rows a provider write attempt references, so
// the scenarios run under the production foreign keys.
func seedMetaWriteParents(t *testing.T, db bun.IDB, input providerwrite.Input) {
	t.Helper()
	now := time.Now().UTC()
	for _, row := range []any{
		&models.User{ID: "user-1", Email: "user-1@example.test"},
		&models.Organization{ID: "organization-1", Name: "Organization", CreatedByID: "user-1"},
		&models.Workspace{ID: input.WorkspaceID, OrganizationID: "organization-1", Name: "Workspace"},
		&models.SocialAccount{ID: input.SocialAccountID, WorkspaceID: input.WorkspaceID, Slug: input.Provider + "-account", Platform: input.Provider, AccountID: input.SocialAccountID, AccessTokenEnc: []byte("token"), IsActive: true},
		&models.Publication{ID: input.PublicationID, WorkspaceID: input.WorkspaceID, CreatedByID: "user-1", Title: "Launch", Status: models.PublicationStatusScheduled},
		&models.Rendition{ID: input.RenditionID, PublicationID: input.PublicationID, SocialAccountID: input.SocialAccountID, TargetKey: input.TargetKey, Platform: input.Provider, Profile: models.ContentProfileShortText, Status: models.RenditionStatusScheduled},
		&models.PublicationAuthorization{
			ID: input.AuthorizationID, BatchID: "batch-1", WorkspaceID: input.WorkspaceID, PublicationID: input.PublicationID,
			RenditionID: input.RenditionID, Action: "publish", ActorOrigin: "worker", ActorUserID: "user-1", PublicationRevision: 1,
			SocialAccountID: input.SocialAccountID, TargetKey: input.TargetKey, ScheduledAt: now,
			ContentHash: "sha256:content", MediaHash: "sha256:media", SettingsHash: "sha256:settings",
			PolicyMode: "scheduled", ConfirmedAt: now,
		},
	} {
		_, err := db.NewInsert().Model(row).Exec(t.Context())
		require.NoError(t, err)
	}
}

func (run *metaWriteRun) attempt(t *testing.T) models.ProviderWriteAttempt {
	t.Helper()
	var attempt models.ProviderWriteAttempt
	require.NoError(t, run.db.NewSelect().Model(&attempt).
		Where("operation_id = ?", run.input.OperationID).Order("attempt_number DESC").Limit(1).Scan(t.Context()))
	return attempt
}

// manualRetry applies the rule behind the retry button, API, CLI and MCP.
func (run *metaWriteRun) manualRetry(t *testing.T) error {
	t.Helper()
	failed := models.Rendition{ID: run.input.RenditionID, TargetKey: run.input.TargetKey, Status: models.RenditionStatusFailed}
	_, err := lifecycle.RetryableDelivery(t.Context(), run.db, failed)
	return err
}

func (run *metaWriteRun) delivery(t *testing.T) models.ProviderDelivery {
	t.Helper()
	var delivery models.ProviderDelivery
	require.NoError(t, run.db.NewSelect().Model(&delivery).Where("rendition_id = ?", run.input.RenditionID).Scan(t.Context()))
	return delivery
}

func TestMetaServerErrorAfterAcceptedWriteBlocksManualRetry(t *testing.T) {
	for _, scenario := range metaWriteScenarios() {
		for _, status := range []int{http.StatusInternalServerError, http.StatusRequestTimeout} {
			t.Run(scenario.name+" "+http.StatusText(status), func(t *testing.T) {
				run := runMetaWrite(t, scenario, status)

				require.Error(t, run.err)
				require.Equal(t, 1, run.graph.writes[scenario.finalWrite], "the provider must receive exactly one publishing write")
				delivery := run.delivery(t)
				if scenario.pending {
					_, pending := providerwrite.IsPending(run.err)
					require.True(t, pending, "the unconfirmed write waits for reconciliation: %v", run.err)
					require.Equal(t, providerwrite.DeliveryProcessing, delivery.State)
				} else {
					require.True(t, providerwrite.IsAmbiguous(run.err), "the unconfirmed write is ambiguous: %v", run.err)
					require.Equal(t, providerwrite.DeliveryManualResolution, delivery.State)
					require.Equal(t, "meta:transient:1", delivery.SafeErrorCode, "an ambiguous outcome is never labelled rejected")
					require.Equal(t, status, delivery.ErrorHTTPStatus)
				}
				require.NotEqual(t, providerwrite.RecoveryRetry, providerwrite.DeliveryRecoveryAction(delivery))
				require.ErrorIs(t, run.manualRetry(t), lifecycle.ErrRetryNeedsRecovery)

				// Reopening the same operation, as a repeated job or a second
				// click would, must not reach the provider again. A pending
				// write is resumed from its stored reference once it is due.
				if scenario.pending {
					require.NotEmpty(t, run.attempt(t).ProviderReference)
					run.makeDue(t)
				}
				again := run.executeAgain(t)
				if scenario.pending {
					_, pendingAgain := providerwrite.IsPending(again)
					require.True(t, pendingAgain, "a due resume still waits for confirmation: %v", again)
					require.Equal(t, 1, run.resumes, "the due pass must reach the adapter's resume function")
				} else {
					require.True(t, providerwrite.IsAmbiguous(again), "%v", again)
					require.Zero(t, run.resumes, "an ambiguous write has no reference to resume")
				}
				require.Equal(t, 1, run.sends)
				require.Equal(t, 1, run.graph.writes[scenario.finalWrite])
			})
		}
	}
}

func TestMetaClientErrorKeepsDefiniteRejectionRetrySafe(t *testing.T) {
	for _, scenario := range metaWriteScenarios() {
		if !scenario.rejectsClientError {
			continue
		}
		t.Run(scenario.name, func(t *testing.T) {
			run := runMetaWrite(t, scenario, http.StatusBadRequest)

			require.Error(t, run.err)
			require.False(t, providerwrite.IsAmbiguous(run.err))
			require.Equal(t, 1, run.graph.writes[scenario.finalWrite])
			delivery := run.delivery(t)
			require.Equal(t, providerwrite.DeliveryRejected, delivery.State)
			require.Equal(t, "meta:rejected:1", delivery.SafeErrorCode)
			require.Equal(t, http.StatusBadRequest, delivery.ErrorHTTPStatus)
			require.NoError(t, run.manualRetry(t), "a real rejection stays safe to retry")
		})
	}
}

func TestThreadsWriteRecoveryUsesPublishBoundaryAndProviderStatus(t *testing.T) {
	for _, tc := range []struct {
		name, operation     string
		deliveryState, code string
		httpStatus          int
	}{
		{"creation failed", "create_container", providerwrite.DeliveryRejected, "1", http.StatusBadGateway},
		{"publish failed with rate limit code", "publish_container", providerwrite.DeliveryProcessing, "4", http.StatusBadGateway},
		{"publish timed out with auth code", "publish_container", providerwrite.DeliveryProcessing, "190", http.StatusRequestTimeout},
		{"publish returned no id", "publish_container", providerwrite.DeliveryProcessing, "", http.StatusOK},
		{"publish rate limited", "publish_container", providerwrite.DeliveryProcessing, "4", http.StatusTooManyRequests},
		{"publish refused", "publish_container", providerwrite.DeliveryRejected, "100", http.StatusBadRequest},
	} {
		t.Run(tc.name, func(t *testing.T) {
			scenario := metaWriteScenario{
				provider: "threads", account: "user-1",
				request: platform.PublishRequest{Content: "Reply", ReplyToID: "previous-part"},
				answers: func(t *testing.T, status int) func(*http.Request, url.Values) (int, string) {
					return func(r *http.Request, form url.Values) (int, string) {
						switch r.URL.Path {
						case "/v1.0/user-1/threads":
							require.Equal(t, "previous-part", form.Get("reply_to_id"))
							if tc.operation != "create_container" {
								return http.StatusOK, `{"id":"container-1"}`
							}
						case "/v1.0/container-1":
							return http.StatusOK, `{"status":"FINISHED"}`
						case "/v1.0/user-1/replies":
							return http.StatusOK, `{"data":[]}`
						case "/v1.0/user-1/threads_publish":
							require.Equal(t, "container-1", form.Get("creation_id"))
							if status == http.StatusOK {
								return status, `{}`
							}
						default:
							t.Fatalf("unexpected request %s", r.URL.Path)
						}
						return status, `{"error":{"code":` + tc.code + `,"message":"secret","fbtrace_id":"trace-1"}}`
					}
				},
			}
			run := runMetaWrite(t, scenario, tc.httpStatus)
			require.Error(t, run.err)
			delivery := run.delivery(t)
			detail := &models.ProviderMediaFailure{Operation: tc.operation}
			if tc.code != "" {
				detail.TraceID = "trace-1"
			}
			require.Equal(t, detail, delivery.MediaFailure)
			require.Equal(t, tc.deliveryState, delivery.State)
			if tc.deliveryState == providerwrite.DeliveryRejected {
				require.NoError(t, run.manualRetry(t))
				return
			}
			if tc.code != "" {
				require.Equal(t, tc.httpStatus, delivery.ErrorHTTPStatus)
			}
			require.ErrorIs(t, run.manualRetry(t), lifecycle.ErrRetryNeedsRecovery)
			run.makeDue(t)
			requirePendingOutcome(t, run.executeAgain(t))
			require.Equal(t, 1, run.resumes)
			require.Equal(t, 1, run.graph.writes["threads_publish"])
		})
	}
}

func TestThreadsVideoResumeNeverReplaysUnconfirmedPublish(t *testing.T) {
	status := "IN_PROGRESS"
	scenario := metaWriteScenario{
		provider: "threads", account: "user-1",
		request: platform.PublishRequest{
			PlatformMediaIDs: []string{"https://media.example/video.mp4"},
			Media:            []platform.MediaItem{{MimeType: "video/mp4"}},
		},
		answers: func(t *testing.T, _ int) func(*http.Request, url.Values) (int, string) {
			return func(r *http.Request, form url.Values) (int, string) {
				switch r.URL.Path {
				case "/v1.0/user-1/threads":
					return http.StatusOK, `{"id":"video-container"}`
				case "/v1.0/video-container":
					return http.StatusOK, `{"status":"` + status + `"}`
				case "/v1.0/user-1/threads_publish":
					require.Equal(t, "video-container", form.Get("creation_id"))
					return transportFailure, ""
				}
				t.Fatalf("unexpected request %s", r.URL.Path)
				return 0, ""
			}
		},
	}
	run := runMetaWrite(t, scenario, 0)
	requirePendingOutcome(t, run.err)
	require.Zero(t, run.graph.writes["threads_publish"])
	before := run.attempt(t).ProviderReference
	status = "FINISHED"
	run.makeDue(t)
	requirePendingOutcome(t, run.executeAgain(t))
	require.NotEqual(t, before, run.attempt(t).ProviderReference)
	require.ErrorIs(t, run.manualRetry(t), lifecycle.ErrRetryNeedsRecovery)
	run.makeDue(t)
	requirePendingOutcome(t, run.executeAgain(t))
	status = "PUBLISHED"
	run.makeDue(t)
	require.NoError(t, run.executeAgain(t))
	require.Equal(t, providerwrite.DeliveryLive, run.delivery(t).State)
	require.Empty(t, run.attempt(t).ExternalID)
	require.Equal(t, 1, run.graph.writes["threads"])
	require.Equal(t, 1, run.graph.writes["threads_publish"])
}
