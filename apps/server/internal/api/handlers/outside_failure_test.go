package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/diagnostics"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/emailchange"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/imagecaption"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/services/memegeneration"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/ratelimit"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

// answered is what someone got back, and whether OpenPost would report it.
type answered struct {
	status   int
	code     string
	detail   string
	retry    string
	reported bool
}

func ask(t *testing.T, e *echo.Echo, method, path string, body any) answered {
	t.Helper()
	var payload bytes.Buffer
	require.NoError(t, json.NewEncoder(&payload).Encode(body))
	ctx := diagnostics.WithResponseTracking(t.Context())
	request := httptest.NewRequestWithContext(ctx, method, path, &payload)
	request.Header.Set("Authorization", "Bearer web-token")
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	e.ServeHTTP(response, request)
	var problem struct{ Code, Detail, Error string }
	if response.Body.Len() > 0 {
		_ = json.Unmarshal(response.Body.Bytes(), &problem)
	}
	_, reported := diagnostics.RequestReport(ctx, method, path, response.Code, nil)
	return answered{response.Code, problem.Code, problem.Detail + problem.Error, response.Header().Get("Retry-After"), reported}
}

func noAnswer() error {
	return platform.SanitizeTransportError(&net.OpError{Op: "dial", Err: errors.New("connection refused")})
}

type failingAdapter struct {
	fakeCommentAdapter
	err error
}

func (a failingAdapter) ListComments(context.Context, string, string, string) ([]platform.Comment, error) {
	return nil, a.err
}

func (a failingAdapter) SearchPublishingOptions(context.Context, string, platform.PublishingOptionsInput) (platform.PublishingOptionsPage, error) {
	return platform.PublishingOptionsPage{}, a.err
}

func (a failingAdapter) LookupMentions(context.Context, string, string) ([]platform.MentionCandidate, error) {
	return nil, a.err
}

func (a failingAdapter) ExchangeCode(context.Context, string, map[string]string) (*platform.TokenResult, error) {
	return nil, a.err
}

func (a failingAdapter) GetProfile(context.Context, string) (*platform.UserProfile, error) {
	return nil, a.err
}

func TestNetworkFailuresAreExplainedAndOnlyOursAreReported(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name   string
		err    error
		status int
		code   string
		detail string
		retry  string
	}{
		{"no answer", noAnswer(), 424, problemOutsideUnreachable, "OpenPost could not load the comments because X did not answer. Try again in a few minutes.", ""},
		{"outage", &platform.HTTPError{StatusCode: 503}, 424, problemOutsideFailing, "X is having problems, so OpenPost could not load the comments. Try again in a few minutes.", ""},
		{"limit", &platform.HTTPError{StatusCode: 429, RetryAfter: 90 * time.Second}, 429, problemRateLimited, "X is limiting requests, so OpenPost could not load the comments. Try again later.", "90"},
		{"expired sign-in", &platform.HTTPError{StatusCode: 401}, 424, problemOutsideSignIn, "OpenPost could not load the comments because X no longer accepts its sign-in. Reconnect this account, then try again.", ""},
		{"missing permission", &platform.HTTPError{StatusCode: 403}, 424, problemOutsideRefused, "OpenPost could not load the comments because X did not allow it. Reconnect this account and allow everything it asks for, then try again.", ""},
		{"deleted post", &platform.HTTPError{StatusCode: 404}, 424, problemOutsideMissing, "OpenPost could not load the comments because X no longer has it. The post may have been deleted there.", ""},
		{"request we built wrong", &platform.HTTPError{StatusCode: 400}, 502, problemBadGateway, "OpenPost could not load the comments. Try again in a moment.", ""},
		{"answer we cannot read", errors.New("decode comments: unexpected end of JSON input"), 502, problemBadGateway, "OpenPost could not load the comments. Try again in a moment.", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			srv := newCommentsTestServer(t, map[string]platform.Adapter{"x": failingAdapter{err: tc.err}})
			require.Equal(t, answered{tc.status, tc.code, tc.detail, tc.retry, tc.status >= 500},
				ask(t, srv.echo, http.MethodGet, "/api/v1/renditions/rendition-1/comments", nil))
		})
	}
}

type failingTokens struct{ err error }

func (s failingTokens) GetValidAccessToken(context.Context, string) (string, error) {
	return "", s.err
}

func TestAccountQuestionsExplainNetworkFailures(t *testing.T) {
	t.Parallel()
	srv := newAccountMetadataTestServer(t, nil)
	serve := func(adapter platform.Adapter, tokens AccessTokenSource) *echo.Echo {
		e := echo.New()
		api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
		providers := platform.NewRegistry(map[string]platform.Adapter{"x": adapter}, nil)
		(&OAuthHandler{db: srv.db, auth: testAuthenticator{}, providers: providers, tokenSource: tokens}).RefreshAccountMetadata(api)
		NewDestinationOptionsHandler(srv.db, testAuthenticator{}, providers, tokens).RegisterRoutes(api)
		return e
	}
	for path, method := range map[string]string{
		"/api/v1/accounts/acc-1/refresh-metadata":          http.MethodPost,
		"/api/v1/accounts/acc-1/publishing-options/boards": http.MethodGet,
		"/api/v1/accounts/acc-1/mentions?query=openpost":   http.MethodGet,
	} {
		down := ask(t, serve(failingAdapter{err: noAnswer()}, accountMetadataTokenSource{}), method, path, nil)
		require.Equal(t, 424, down.status, "%s: %s", path, down.detail)
		require.Equal(t, problemOutsideUnreachable, down.code, path)
		require.False(t, down.reported, path)

		// Renewing the sign-in asks the network too.
		renewal := ask(t, serve(failingAdapter{}, failingTokens{noAnswer()}), method, path, nil)
		require.Equal(t, problemOutsideUnreachable, renewal.code, path)
		refused := ask(t, serve(failingAdapter{}, failingTokens{&platform.HTTPError{StatusCode: 400, Code: "invalid_grant"}}), method, path, nil)
		require.Equal(t, problemOutsideSignIn, refused.code, path)
		require.Contains(t, refused.detail, "Reconnect this account", path)

		broken := ask(t, serve(failingAdapter{}, failingTokens{errors.New("decrypt access token: message authentication failed")}), method, path, nil)
		require.True(t, broken.reported, "%s: a token OpenPost cannot read is its own fault", path)
	}
}

// Photos come from another address than the profile, which can fail alone.
func TestProfileRefreshKeepsThePhotoItCannotReplace(t *testing.T) {
	t.Parallel()
	srv := newAccountMetadataTestServer(t, &accountMetadataAdapter{profile: &platform.UserProfile{
		ID: "provider-account-1", Username: "new-name", AvatarURL: "http://user:password@photos.invalid/new.jpg",
	}})
	srv.handler.SetAccountAvatarStorage(mediastore.NewLocalStorage(t.TempDir(), "/media"))
	response := srv.request(t.Context())
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	var account models.SocialAccount
	require.NoError(t, srv.db.NewSelect().Model(&account).Where("id = 'acc-1'").Scan(t.Context()))
	require.Equal(t, "new-name", account.AccountUsername)
	require.Equal(t, "https://cdn.example/stored-avatar.jpg", account.AccountAvatarURL)
}

func TestPixelfedCodeExchangeTellsARefusedCodeFromAServerThatIsAway(t *testing.T) {
	t.Parallel()
	db := newAccountMetadataTestServer(t, nil).db
	exchange := func(err error) answered {
		handler := NewOAuthHandler(db, crypto.NewTokenEncryptor("test-key"), platform.NewRegistry(map[string]platform.Adapter{
			"pixelfed:Photos": struct {
				failingAdapter
				instanceURLAdapter
			}{failingAdapter{err: err}, "https://photos.example"},
		}, nil), testAuthenticator{}, false, "https://app.openpost.test")
		handler.SetProviderReadiness(oauthDynamicRegistrationReadiness(
			t, &oauthReadinessLedger{control: providerreadiness.RuntimeControlStateEnabled}, "pixelfed",
		))
		e := echo.New()
		handler.ExchangeCode(humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0")))
		return ask(t, e, http.MethodPost, "/api/v1/accounts/pixelfed/exchange", map[string]string{"workspace_id": "ws-1", "server_name": "Photos", "instance_url": "", "code": "pasted"})
	}
	refused := exchange(&platform.HTTPError{StatusCode: 400, Code: "invalid_grant"})
	require.Equal(t, 400, refused.status, refused.detail)
	require.Contains(t, refused.detail, "Your Pixelfed server did not accept this code.")
	require.False(t, refused.reported)
	away := exchange(noAnswer())
	require.Equal(t, 424, away.status, away.detail)
	require.Equal(t, "OpenPost could not connect this account because your Pixelfed server did not answer. Try again in a few minutes.", away.detail)
	require.True(t, exchange(errors.New("decoding fediverse token: invalid character")).reported)
}

type instanceURLAdapter string

func (a instanceURLAdapter) InstanceURL() string { return string(a) }

type failingMediaStore struct {
	*mediastore.LocalStorage
	err error
}

func (s failingMediaStore) Open(context.Context, string) (io.ReadCloser, error) { return nil, s.err }

func (s failingMediaStore) OpenSeeker(context.Context, string) (io.ReadSeekCloser, error) {
	return nil, s.err
}

func TestMediaTellsAMissingFileFromFailingStorageAndFromOurOwnFault(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name     string
		err      error
		status   int
		reported bool
	}{
		{"missing", fs.ErrNotExist, 404, false},
		{"disk refuses", &fs.PathError{Op: "open", Path: "clip.mp4", Err: fs.ErrPermission}, 424, false},
		{"bucket does not answer", &net.OpError{Op: "dial", Err: errors.New("connection refused")}, 424, false},
		{"bad key", errors.New("invalid storage key"), 500, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			srv := newMediaReadTestServer(t, failingMediaStore{mediastore.NewLocalStorage(t.TempDir(), "/media"), tc.err})
			got := ask(t, srv.echo, http.MethodGet, "/media/clip", nil)
			require.Equal(t, tc.status, got.status, got.detail)
			require.Equal(t, tc.reported, got.reported)
			response := mediaRead{path: "/media/clip", bearer: "web-token"}.serve(t, srv)
			require.Equal(t, "private, no-store", response.Header().Get("Cache-Control"), "a browser would repeat the failure after the file is back")
		})
	}
}

func TestSchedulingPastThePlanIsNotAnOutage(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	handler := srv.handler.publicationHandler()
	when := time.Now().UTC().Add(time.Hour)
	post, err := handler.publicationApplication().Create(t.Context(), "user-1", CreatePublicationBody{
		WorkspaceID: "ws-1", ContentProfile: models.ContentProfileShortText, SourceText: "One too many", ScheduledAt: &when, SocialAccountIDs: []string{"account-1"},
	})
	require.NoError(t, err)
	_, err = handler.usage.IncrementMonthly(t.Context(), "ws-1", entitlements.LimitScheduledPostsMonthly, 1, when)
	require.NoError(t, err)
	handler.auth = testAuthenticator{}
	e := echo.New()
	handler.RegisterRoutes(humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0")))
	schedule := func(limits map[entitlements.LimitKey]int64) answered {
		handler.entitlement = entitlements.NewStaticService(entitlements.PlanSnapshot{Limits: limits})
		return ask(t, e, http.MethodPost, "/api/v1/publications/"+post.ID+"/schedule", map[string]any{"expected_revision": post.Revision})
	}
	full := schedule(map[entitlements.LimitKey]int64{entitlements.LimitScheduledPostsMonthly: 1})
	require.Equal(t, 402, full.status, full.detail)
	require.Equal(t, problemScheduledPostLimit, full.code)
	require.False(t, full.reported)
	unpaid := schedule(map[entitlements.LimitKey]int64{entitlements.LimitScheduledPostsMonthly: 0})
	require.Equal(t, problemPlanRequired, unpaid.code)
	require.Equal(t, http.StatusOK, schedule(nil).status)
}

func TestEmailChangeSaysWhyNoCodeArrived(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	_, err := db.NewInsert().Model(&models.User{ID: "user-1", Email: "old@example.com", PasswordHash: "hash"}).Exec(t.Context())
	require.NoError(t, err)
	change := map[string]any{"new_email": "new@example.com", "reauth_grant": "reauth-grant"}
	serve := func(sender *recordingEmailChangeSender) *echo.Echo {
		handler := NewEmailChangeHandler(emailchange.NewService(db, emailchange.Config{Secret: "email-change-handler-secret"}),
			&acceptingEmailChangeReauth{}, nil, emailChangeAuthenticator{}, "", ratelimit.New())
		if sender != nil {
			handler.sender = sender
		}
		e := echo.New()
		handler.RegisterRoutes(humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0")))
		return e
	}
	available := func(e *echo.Echo) bool {
		response := jsonRequest(t, e, http.MethodGet, "/api/v1/auth/email-change", nil, "web-token")
		require.Equal(t, http.StatusOK, response.Code, response.Body.String())
		var status struct{ Available bool }
		require.NoError(t, json.Unmarshal(response.Body.Bytes(), &status))
		return status.Available
	}

	withoutMail := serve(nil)
	require.False(t, available(withoutMail))
	off := ask(t, withoutMail, http.MethodPost, "/api/v1/auth/email-change", change)
	require.Equal(t, 501, off.status, off.detail)
	require.Equal(t, problemNotSetUp, off.code)
	require.False(t, off.reported)

	broken := serve(&recordingEmailChangeSender{err: errors.New("dial tcp: connection refused")})
	require.True(t, available(broken))
	failed := ask(t, broken, http.MethodPost, "/api/v1/auth/email-change", change)
	require.Equal(t, 424, failed.status, failed.detail)
	require.Contains(t, failed.detail, "your sign-in email did not change")
	require.NotContains(t, failed.detail, "dial tcp")
	require.False(t, failed.reported)
}

func TestImageDescriptionsExplainTheAIService(t *testing.T) {
	t.Parallel()
	describe := func(captioner imagecaption.Captioner) answered {
		srv := newMediaCaptionTestServer(t, captioner)
		srv.insertMedia(t, models.MediaAttachment{ID: "image-1"})
		return ask(t, srv.echo, http.MethodPost, "/api/v1/media/image-1/alt-text/generate", map[string]string{"locale": "en"})
	}
	fail := func(err error) imagecaption.Captioner {
		return captionerFunc(func(context.Context, imagecaption.Input) (imagecaption.Result, error) {
			return imagecaption.Result{}, err
		})
	}
	off := describe(nil)
	require.Equal(t, answered{501, problemNotSetUp, "This server cannot describe images. Write the description yourself.", "", false}, off)
	noCredit := describe(fail(&ai.ProviderError{Provider: "openrouter", StatusCode: 402, Detail: "account acct_9 has no credit"}))
	require.Equal(t, answered{424, problemOutsideRefused, ai.Unavailable, "", false}, noCredit)
	refusedKey := &ai.ProviderError{Provider: "OpenRouter", StatusCode: 401, Detail: "key sk-9 is revoked"}
	require.Equal(t, answered{424, problemOutsideSignIn, ai.Unavailable, "", false}, describe(fail(refusedKey)))
	memes := newMemeHandlerTestServer(t, memeSuggesterFunc(func(context.Context, memegeneration.Input) (memegeneration.Result, error) {
		return memegeneration.Result{}, refusedKey
	}))
	require.Equal(t, answered{424, problemOutsideSignIn, ai.Unavailable, "", false}, ask(t, memes.echo, http.MethodPost, "/api/v1/memes/suggestions",
		map[string]any{"workspace_id": "ws-1", "idea": "choice", "count": 1}))
	require.Equal(t, 424, describe(fail(&ai.ProviderError{Provider: "openrouter", StatusCode: 503})).status)
	require.Equal(t, 424, describe(fail(context.DeadlineExceeded)).status)
	require.True(t, describe(fail(errors.New("the model answered in an unknown shape"))).reported)
}

func TestZernioFailuresSayWhatToCheck(t *testing.T) {
	t.Parallel()
	db := newMCPTestServer(t).db
	e := echo.New()
	oauth := NewOAuthHandler(db, crypto.NewTokenEncryptor("test-master-key"), nil, browserSessionTestAuthenticator(), false, "https://openpost.test")
	remote := &zernioStub{}
	oauth.registerZernio(humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1")), remote)
	save := func(err error) answered {
		remote.profilesErr = err
		return ask(t, e, http.MethodPut, "/api/v1/accounts/zernio", map[string]any{"workspace_id": "ws-1", "api_key": zernioSecret, "platforms": []string{"instagram"}})
	}
	for name, tc := range map[string]struct {
		err    error
		code   string
		detail string
	}{
		"no answer": {noAnswer(), problemOutsideUnreachable, "OpenPost could not check the connection because Zernio did not answer. Try again in a few minutes."},
		"outage":    {&platform.HTTPError{StatusCode: 500, Code: zernioSecret}, problemOutsideFailing, "Zernio is having problems, so OpenPost could not check the connection. Try again in a few minutes."},
		"plan":      {&platform.HTTPError{StatusCode: 402}, problemOutsideRefused, "OpenPost could not check the connection because Zernio did not allow it. Check that the API key has full access and your Zernio plan includes this network."},
	} {
		require.Equal(t, answered{424, tc.code, tc.detail, "", false}, save(tc.err), name)
	}
	unreadable := save(errors.New("invalid Zernio response " + zernioSecret))
	require.Equal(t, 502, unreadable.status)
	require.True(t, unreadable.reported)
	require.NotContains(t, unreadable.detail, zernioSecret)
	require.Equal(t, 204, save(nil).status)
}
