package platform

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/dghubble/oauth1"
	"github.com/openpost/backend/internal/providerlimits"
)

type XAdapter struct {
	BaseAdapter
	consumerKey           string
	consumerSecret        string
	redirectURI           string
	apiBaseURL            string
	uploadBaseURL         string
	requestStore          XRequestStore
	messagingQuota        XMessagingQuotaGate
	messagingQuotaPending sync.Map
	requestMu             sync.Mutex
	requestMeta           map[string]*pendingXRequest
	// OAuth 2.0 client of the same X app; see x_oauth2.go.
	oauth2ClientID     string
	oauth2ClientSecret string
	oauth2APIBaseURL   string
	oauth2AuthorizeURL string
	httpClient         *http.Client
}

const (
	xDefaultAPIBaseURL               = "https://api.twitter.com"
	xDefaultUploadBaseURL            = "https://upload.twitter.com"
	XCapabilityStateSubscriptionType = "x_subscription_type"
	XSubscriptionTypeUnknown         = "Unknown"
	XSubscriptionTypeNone            = "None"
	XSubscriptionTypeBasic           = "Basic"
	XSubscriptionTypePremium         = "Premium"
	XSubscriptionTypePremiumPlus     = "PremiumPlus"
	XStandardTextLimit               = providerlimits.XStandardTextLimit
	XPremiumTextLimit                = providerlimits.XPremiumTextLimit
	XStandardVideoDurationSeconds    = providerlimits.XPostVideoMaxDurationSeconds
	XPremiumVideoDurationSeconds     = providerlimits.XPremiumPostVideoMaxDurationSeconds
	XStandardVideoSizeBytes          = providerlimits.XPostVideoMaxBytes
	XOAuthRequestLifetime            = 10 * time.Minute
	xSignInTimeout                   = 20 * time.Second
	XPremiumVideoSizeBytes           = providerlimits.XPremiumPostVideoMaxBytes
	XCapabilityStateFreshness        = 24 * time.Hour
	xAccountCapabilityRevision       = "x-subscription-type.2026-07-26"
	xMediaUploadChunkSize            = 5 * 1024 * 1024
	// X omits check_after_secs or sends 0 while a video or GIF is still
	// processing. Wait at least this long before each STATUS poll.
	xMediaProcessingMinDelay = time.Second
	xMediaProcessingMaxPolls = 3
	xMediaProcessingWindow   = time.Minute
	// X's create_tweet contract accepts at most 10 tagged_user_ids per post.
	xMaxTaggedUsers         = providerlimits.XPostMaxTaggedUsers
	xUserLookupMaxUsernames = 100
)

type XRequestStore interface {
	Save(requestToken, requestSecret, workspaceID, userID, executionIntent string, createdAt time.Time) error
	Consume(requestToken string, maxAge time.Duration) (XRequestMeta, bool, error)
}

type XRequestMeta struct {
	Secret          string
	WorkspaceID     string
	UserID          string
	ExecutionIntent string
	CreatedAt       time.Time
}

func NewXAdapter(clientID, clientSecret, redirectURI string) *XAdapter {
	return &XAdapter{
		consumerKey:    clientID,
		consumerSecret: clientSecret,
		redirectURI:    redirectURI,
		apiBaseURL:     xDefaultAPIBaseURL,
		uploadBaseURL:  xDefaultUploadBaseURL,
	}
}

func (x *XAdapter) AuthorizationGrantDescriptor() AuthorizationGrantDescriptor {
	if x.OAuth2Enabled() {
		return AuthorizationGrantDescriptor{
			ProjectID:     x.oauth2ClientID,
			ExecutionMode: "oauth2",
			Evidence:      map[string]string{"protocol": "oauth2", "exchange": "authorization_code_pkce"},
		}
	}
	return AuthorizationGrantDescriptor{
		ProjectID:     x.consumerKey,
		ExecutionMode: "oauth1",
		Evidence:      map[string]string{"protocol": "oauth1", "exchange": "request_token_verifier"},
	}
}

func (x *XAdapter) SetRequestStore(store XRequestStore) {
	x.requestStore = store
}

type pendingXRequest struct {
	meta   XRequestMeta
	expiry *time.Timer
}

// Only pending OAuth 1 callbacks need a timer. An idle adapter should not
// retain a goroutine or keep an abandoned registry alive.
func (x *XAdapter) rememberRequest(token string, meta XRequestMeta) {
	x.requestMu.Lock()
	defer x.requestMu.Unlock()
	if x.requestMeta == nil {
		x.requestMeta = make(map[string]*pendingXRequest)
	}
	if previous := x.requestMeta[token]; previous != nil {
		previous.expiry.Stop()
	}
	pending := &pendingXRequest{meta: meta}
	pending.expiry = time.AfterFunc(time.Until(meta.CreatedAt.Add(XOAuthRequestLifetime)), func() {
		x.requestMu.Lock()
		defer x.requestMu.Unlock()
		if x.requestMeta[token] == pending {
			delete(x.requestMeta, token)
		}
	})
	x.requestMeta[token] = pending
}

func (x *XAdapter) pendingRequest(token string, consume bool) (XRequestMeta, bool) {
	x.requestMu.Lock()
	defer x.requestMu.Unlock()
	pending := x.requestMeta[token]
	if pending == nil {
		return XRequestMeta{}, false
	}
	expired := time.Since(pending.meta.CreatedAt) >= XOAuthRequestLifetime
	if consume || expired {
		delete(x.requestMeta, token)
		pending.expiry.Stop()
	}
	if expired {
		return XRequestMeta{}, false
	}
	return pending.meta, true
}

func (x *XAdapter) GenerateAuthURL(state string) (string, map[string]string) {
	authURL, err := x.GenerateAuthURLWithError("", state)
	if err != nil {
		return "", nil
	}
	return authURL, nil
}

func (x *XAdapter) GenerateAuthURLWithError(userID, workspaceID string) (string, error) {
	return x.GenerateAuthURLWithIntent(userID, workspaceID, "production")
}

func (x *XAdapter) signInConfig(ctx context.Context) (oauth1.Config, *statusRecorder) {
	client := httpClient
	if x.httpClient != nil {
		client = x.httpClient
	}
	recorder := &statusRecorder{base: client.Transport, ctx: ctx}
	return oauth1.Config{
		ConsumerKey:    x.consumerKey,
		ConsumerSecret: x.consumerSecret,
		CallbackURL:    x.redirectURI,
		Endpoint: oauth1.Endpoint{
			RequestTokenURL: "https://api.twitter.com/oauth/request_token",
			AuthorizeURL:    "https://api.twitter.com/oauth/authorize",
			AccessTokenURL:  "https://api.twitter.com/oauth/access_token",
		},
		HTTPClient: &http.Client{Transport: recorder, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
	}, recorder
}

func (x *XAdapter) GenerateAuthURLWithIntent(userID, workspaceID, executionIntent string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), xSignInTimeout)
	defer cancel()
	config, recorder := x.signInConfig(ctx)
	requestToken, requestSecret, err := config.RequestToken()
	if err != nil {
		if refusesApp(recorder.status) {
			return "", fmt.Errorf("x oauth1 request token failed: %w: %w", ErrAppRefused, recorder.failure())
		}
		return "", fmt.Errorf("x oauth1 request token failed: %w", recorder.failure())
	}
	meta := XRequestMeta{
		Secret:          requestSecret,
		WorkspaceID:     workspaceID,
		UserID:          userID,
		ExecutionIntent: executionIntent,
		CreatedAt:       time.Now().UTC(),
	}
	if x.requestStore != nil {
		if saveErr := x.requestStore.Save(requestToken, meta.Secret, meta.WorkspaceID, meta.UserID, meta.ExecutionIntent, meta.CreatedAt); saveErr != nil {
			return "", fmt.Errorf("x oauth1 request token persist failed: %w", saveErr)
		}
	} else {
		x.rememberRequest(requestToken, meta)
	}

	authURL, err := config.AuthorizationURL(requestToken)
	if err != nil {
		return "", fmt.Errorf("x oauth1 authorization url failed: %w", err)
	}

	return authURL.String(), nil
}

func (x *XAdapter) GetWorkspaceIDForRequestToken(requestToken string) (string, bool) {
	meta, ok := x.GetRequestMetaForRequestToken(requestToken)
	return meta.WorkspaceID, ok
}

func (x *XAdapter) GetRequestMetaForRequestToken(requestToken string) (XRequestMeta, bool) {
	if x.requestStore != nil {
		meta, ok, err := x.requestStore.Consume(requestToken, XOAuthRequestLifetime)
		if err != nil || !ok {
			return XRequestMeta{}, false
		}
		// Re-store for subsequent token exchange call in same request path.
		x.rememberRequest(requestToken, meta)
		return meta, true
	}

	return x.pendingRequest(requestToken, false)
}

func (x *XAdapter) ExchangeCode(ctx context.Context, code string, extra map[string]string) (*TokenResult, error) {
	if verifier := extra["code_verifier"]; verifier != "" {
		return x.exchangeOAuth2Code(ctx, code, verifier)
	}
	oauthToken := extra["oauth_token"]
	oauthVerifier := extra["oauth_verifier"]
	if oauthToken == "" || oauthVerifier == "" {
		return nil, fmt.Errorf("missing oauth_token or oauth_verifier for X token exchange")
	}

	if err := ctx.Err(); err != nil {
		return nil, err
	}
	var meta XRequestMeta
	var ok bool
	if x.requestStore != nil {
		var err error
		meta, ok, err = x.requestStore.Consume(oauthToken, XOAuthRequestLifetime)
		if err != nil {
			return nil, fmt.Errorf("x oauth1 request token lookup failed: %w", err)
		}
	}
	if !ok {
		meta, ok = x.pendingRequest(oauthToken, true)
	}
	if !ok {
		return nil, fmt.Errorf("missing request token secret for oauth_token")
	}
	ctx, cancel := context.WithTimeout(ctx, xSignInTimeout)
	defer cancel()
	config, recorder := x.signInConfig(ctx)
	accessToken, accessSecret, err := config.AccessToken(oauthToken, meta.Secret, oauthVerifier)
	if err != nil {
		return nil, fmt.Errorf("x oauth1 access token exchange failed: %w", recorder.failure())
	}

	combined := accessToken + "|" + accessSecret
	resultExtra := map[string]string{}
	if meta.WorkspaceID != "" {
		resultExtra["_workspace_id"] = meta.WorkspaceID
	}
	if meta.UserID != "" {
		resultExtra["_user_id"] = meta.UserID
	}

	return &TokenResult{
		AccessToken: combined,
		TokenType:   XOAuth1TokenType,
		Extra:       resultExtra,
	}, nil
}

func (x *XAdapter) GetProfile(ctx context.Context, accessToken string) (*UserProfile, error) {
	user, err := x.getAuthenticatedUser(ctx, accessToken, true)
	if err != nil {
		// Keep account connection compatible with X API plans that do not
		// return subscription_type. Capability resolution will fail closed.
		user, err = x.getAuthenticatedUser(ctx, accessToken, false)
	}
	if err != nil {
		return nil, err
	}

	return &UserProfile{
		ID:          user.ID,
		Username:    user.Username,
		DisplayName: user.Name,
		AvatarURL:   user.ProfileImageURL,
		CapabilityState: map[string]string{
			XCapabilityStateSubscriptionType: normalizeXSubscriptionType(user.SubscriptionType),
		},
	}, nil
}

type xAuthenticatedUser struct {
	ID               string `json:"id"`
	Name             string `json:"name"`
	Username         string `json:"username"`
	ProfileImageURL  string `json:"profile_image_url"`
	SubscriptionType string `json:"subscription_type"`
}

func (x *XAdapter) getAuthenticatedUser(ctx context.Context, accessToken string, includeSubscription bool) (xAuthenticatedUser, error) {
	fields := "id,name,username,profile_image_url"
	if includeSubscription {
		fields += ",subscription_type"
	}
	endpoint := x.apiURL("/2/users/me") + "?user.fields=" + url.QueryEscape(fields)
	respBody, err := x.doSignedRequest(ctx, accessToken, http.MethodGet, endpoint, nil, nil)
	if err != nil {
		return xAuthenticatedUser{}, err
	}

	var userResp struct {
		Data xAuthenticatedUser `json:"data"`
	}
	if err := json.Unmarshal(respBody, &userResp); err != nil {
		return xAuthenticatedUser{}, fmt.Errorf("decoding X profile: %w", err)
	}
	if strings.TrimSpace(userResp.Data.ID) == "" {
		return xAuthenticatedUser{}, fmt.Errorf("x profile response did not include an account id")
	}
	return userResp.Data, nil
}

func (x *XAdapter) AccountCapabilityKeyInput(AccountCapabilityInput) string { return "" }

func (x *XAdapter) ResolveAccountPublishingCapabilities(ctx context.Context, accessToken string, _ AccountCapabilityInput) (AccountCapabilityResult, error) {
	user, err := x.getAuthenticatedUser(ctx, accessToken, true)
	if err != nil {
		return AccountCapabilityResult{}, fmt.Errorf("checking X subscription: %w", err)
	}
	return XPublishingCapabilities(user.SubscriptionType), nil
}

func XPublishingCapabilities(subscriptionType string) AccountCapabilityResult {
	subscriptionType = normalizeXSubscriptionType(subscriptionType)
	textLimit := XStandardTextLimit
	videoDurationSeconds := XStandardVideoDurationSeconds
	videoSizeBytes := int64(XStandardVideoSizeBytes)
	if XSubscriptionHasPremiumLimits(subscriptionType) {
		textLimit = XPremiumTextLimit
		videoDurationSeconds = XPremiumVideoDurationSeconds
		videoSizeBytes = XPremiumVideoSizeBytes
	}
	return AccountCapabilityResult{
		Revision: xAccountCapabilityRevision,
		Constraints: map[string]interface{}{
			"text_limit":                 textLimit,
			"max_video_duration_seconds": videoDurationSeconds,
			"max_video_size_bytes":       videoSizeBytes,
		},
		State: map[string]string{
			XCapabilityStateSubscriptionType: subscriptionType,
		},
	}
}

func XSubscriptionHasPremiumLimits(subscriptionType string) bool {
	switch normalizeXSubscriptionType(subscriptionType) {
	case XSubscriptionTypeBasic, XSubscriptionTypePremium, XSubscriptionTypePremiumPlus:
		return true
	default:
		return false
	}
}

func XStoredCapabilityHasPremiumLimits(stateJSON string, checkedAt, now time.Time) bool {
	age := now.Sub(checkedAt)
	if checkedAt.IsZero() || age < -5*time.Minute || age > XCapabilityStateFreshness {
		return false
	}
	state := map[string]string{}
	if err := json.Unmarshal([]byte(stateJSON), &state); err != nil {
		return false
	}
	return XSubscriptionHasPremiumLimits(state[XCapabilityStateSubscriptionType])
}

func normalizeXSubscriptionType(subscriptionType string) string {
	switch strings.ToLower(strings.TrimSpace(subscriptionType)) {
	case "none":
		return XSubscriptionTypeNone
	case "basic":
		return XSubscriptionTypeBasic
	case "premium":
		return XSubscriptionTypePremium
	case "premiumplus", "premium_plus", "premium+":
		return XSubscriptionTypePremiumPlus
	default:
		return XSubscriptionTypeUnknown
	}
}

func (x *XAdapter) apiURL(path string) string {
	baseURL := strings.TrimRight(strings.TrimSpace(x.apiBaseURL), "/")
	if baseURL == "" {
		baseURL = xDefaultAPIBaseURL
	}
	return baseURL + "/" + strings.TrimLeft(path, "/")
}

func (x *XAdapter) uploadURL(path string) string {
	baseURL := strings.TrimRight(strings.TrimSpace(x.uploadBaseURL), "/")
	if baseURL == "" {
		baseURL = xDefaultUploadBaseURL
	}
	return baseURL + "/" + strings.TrimLeft(path, "/")
}

func (x *XAdapter) UploadMedia(ctx context.Context, accessToken, _ string, mimeType string, reader io.Reader) (string, error) {
	tempFile, err := os.CreateTemp("", "openpost-x-media-*")
	if err != nil {
		return "", fmt.Errorf("creating temporary X media file: %w", err)
	}
	tempPath := tempFile.Name()
	defer func() {
		_ = tempFile.Close()
		_ = os.Remove(tempPath)
	}()

	totalBytes, err := io.Copy(tempFile, reader)
	if err != nil {
		return "", fmt.Errorf("buffering X media upload: %w", err)
	}
	if _, err := tempFile.Seek(0, io.SeekStart); err != nil {
		return "", fmt.Errorf("rewinding X media upload: %w", err)
	}
	return x.UploadMediaWithMetadata(ctx, accessToken, "", UploadMediaRequest{
		MimeType: mimeType,
		Size:     totalBytes,
		Reader:   tempFile,
	})
}

func (x *XAdapter) UploadMediaWithMetadata(ctx context.Context, accessToken, _ string, req UploadMediaRequest) (string, error) {
	if req.Reader == nil {
		return "", fmt.Errorf("x media reader is required")
	}
	if req.Size <= 0 {
		return "", fmt.Errorf("x media size must be known before upload")
	}

	mimeType := strings.TrimSpace(req.MimeType)
	normalizedMIMEType := strings.ToLower(mimeType)
	isVideo := strings.Contains(normalizedMIMEType, "video")
	isGIF := strings.Contains(normalizedMIMEType, "gif")

	mediaCategory := "tweet_image"
	if isVideo {
		mediaCategory = "tweet_video"
	} else if isGIF {
		mediaCategory = "tweet_gif"
	}

	if req.Size <= xMediaUploadChunkSize && !isVideo && !isGIF {
		data, err := io.ReadAll(io.LimitReader(req.Reader, req.Size+1))
		if err != nil {
			return "", fmt.Errorf("reading X image: %w", err)
		}
		if int64(len(data)) != req.Size {
			return "", fmt.Errorf("x image size changed before upload")
		}
		return x.uploadMediaSimple(ctx, accessToken, data, mediaCategory)
	}

	return x.uploadMediaChunked(ctx, accessToken, mimeType, mediaCategory, req.Reader, req.Size)
}

func (x *XAdapter) uploadMediaSimple(ctx context.Context, token string, data []byte, category string) (string, error) {
	state, err := x.uploadMediaSimpleResult(ctx, token, data, category)
	return state.ProviderMediaID, err
}

func (x *XAdapter) uploadMediaSimpleResult(ctx context.Context, accessToken string, data []byte, mediaCategory string) (ResumableMediaUploadState, error) {
	if isXBearerToken(accessToken) {
		return x.uploadMediaSimpleV2(ctx, accessToken, data, mediaCategory)
	}
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	if err := writer.WriteField("media_category", mediaCategory); err != nil {
		return ResumableMediaUploadState{}, fmt.Errorf("writing media_category: %w", err)
	}
	part, err := writer.CreateFormFile("media", "upload.bin")
	if err != nil {
		return ResumableMediaUploadState{}, fmt.Errorf("creating media form file: %w", err)
	}
	if _, writeErr := part.Write(data); writeErr != nil {
		return ResumableMediaUploadState{}, fmt.Errorf("writing media content: %w", writeErr)
	}
	if closeErr := writer.Close(); closeErr != nil {
		return ResumableMediaUploadState{}, fmt.Errorf("closing multipart writer: %w", closeErr)
	}

	respBody, err := x.doSignedRequest(ctx, accessToken, "POST", x.uploadURL("/1.1/media/upload.json"), &body, map[string]string{
		headerContentType: writer.FormDataContentType(),
	})
	if err != nil {
		return ResumableMediaUploadState{}, err
	}

	var result struct {
		MediaIDString    string `json:"media_id_string"`
		ExpiresAfterSecs int64  `json:"expires_after_secs"`
	}
	if err := json.Unmarshal(respBody, &result); err != nil {
		return ResumableMediaUploadState{}, fmt.Errorf("decoding X media response: %w", err)
	}
	if result.MediaIDString == "" {
		return ResumableMediaUploadState{}, fmt.Errorf("missing media_id_string in X response")
	}
	state := ResumableMediaUploadState{ProviderMediaID: result.MediaIDString, TotalBytes: int64(len(data)), UploadedBytes: int64(len(data)), Status: MediaUploadReady, RetryClassification: MediaRetryNone}
	if result.ExpiresAfterSecs > 0 {
		state.SessionExpiresAt = time.Now().UTC().Add(time.Duration(result.ExpiresAfterSecs) * time.Second)
	}
	return state, nil
}

func (x *XAdapter) uploadMediaChunked(ctx context.Context, accessToken, mimeType, mediaCategory string, reader io.Reader, totalBytes int64) (string, error) {
	return x.uploadMediaChunkedResumable(ctx, accessToken, mimeType, mediaCategory, reader, totalBytes, ResumableMediaUploadState{}, func(ResumableMediaUploadState) error { return nil })
}

func (x *XAdapter) uploadMediaChunkedResumable(ctx context.Context, accessToken, mimeType, mediaCategory string, reader io.Reader, totalBytes int64, state ResumableMediaUploadState, checkpoint MediaUploadCheckpoint) (string, error) {
	switch state.OpaqueState {
	case "finalizing", "processing", "append_started":
		return x.resumeMediaProcessing(ctx, accessToken, state)
	}
	var err error
	if state.ProviderMediaID == "" {
		state, err = x.initChunkedMedia(ctx, accessToken, mimeType, mediaCategory, totalBytes, checkpoint)
		if err != nil {
			return "", err
		}
	}
	state, err = x.appendMediaChunks(ctx, accessToken, reader, state, checkpoint)
	if err != nil {
		return "", err
	}
	mediaID := state.ProviderMediaID

	state.OpaqueState = "finalizing"
	state.Status = MediaUploadUploaded
	state.RetryClassification = MediaRetryReconcile
	if err := checkpoint(state); err != nil {
		return "", err
	}
	processingInfo, err := x.finalizeMedia(ctx, accessToken, mediaID)
	if err != nil {
		return "", err
	}

	state.OpaqueState = "processing"
	if err := checkpoint(state); err != nil {
		return "", err
	}
	if processingInfo != nil {
		if err := x.waitForMediaProcessing(ctx, accessToken, mediaID, processingInfo, state.SessionExpiresAt); err != nil {
			return "", err
		}
	}

	return mediaID, nil
}

func (x *XAdapter) finalizeMedia(ctx context.Context, accessToken, mediaID string) (*xMediaProcessingInfo, error) {
	if isXBearerToken(accessToken) {
		return x.finalizeMediaV2(ctx, accessToken, mediaID)
	}
	finalizeValues := url.Values{}
	finalizeValues.Set("command", "FINALIZE")
	finalizeValues.Set("media_id", mediaID)
	respBody, err := x.doSignedRequest(ctx, accessToken, "POST", x.uploadURL("/1.1/media/upload.json"), strings.NewReader(finalizeValues.Encode()), map[string]string{
		headerContentType: contentTypeForm,
	})
	if err != nil {
		return nil, fmt.Errorf("x FINALIZE: %w", err)
	}
	var finalizeResp struct {
		ProcessingInfo *xMediaProcessingInfo `json:"processing_info"`
	}
	if err := json.Unmarshal(respBody, &finalizeResp); err != nil {
		return nil, fmt.Errorf("decoding X FINALIZE: %w", err)
	}
	return finalizeResp.ProcessingInfo, nil
}

type xMediaProcessingInfo struct {
	State           string                 `json:"state"`
	CheckAfterSecs  int                    `json:"check_after_secs"`
	ProgressPercent int                    `json:"progress_percent"`
	Error           *xMediaProcessingError `json:"error,omitempty"`
}

type xMediaProcessingError struct {
	Message string `json:"message"`
}

func (x *XAdapter) waitForMediaProcessing(ctx context.Context, accessToken, mediaID string, info *xMediaProcessingInfo, expiresAt time.Time) error {
	deadline := time.Now().Add(xMediaProcessingWindow)
	if !expiresAt.IsZero() && expiresAt.Before(deadline) {
		deadline = expiresAt
	}
	parent := ctx
	ctx, cancel := context.WithDeadline(ctx, deadline)
	defer cancel()
	for attempt := 0; attempt < xMediaProcessingMaxPolls && (info.State == "pending" || info.State == "in_progress"); attempt++ {
		timer := time.NewTimer(xMediaProcessingDelay(info.CheckAfterSecs))
		select {
		case <-ctx.Done():
			timer.Stop()
			return xMediaProcessingInterrupted(parent, expiresAt)
		case <-timer.C:
		}

		next, err := x.mediaProcessingStatus(ctx, accessToken, mediaID)
		if err != nil {
			if ctx.Err() != nil {
				return xMediaProcessingInterrupted(parent, expiresAt)
			}
			return err
		}

		if next == nil {
			return &MediaUploadError{RetryClassification: MediaRetryReconcile, Err: fmt.Errorf("x media processing status is missing")}
		}
		*info = *next
	}

	return xMediaProcessingOutcome(parent, expiresAt, info)
}

func xMediaProcessingOutcome(ctx context.Context, expiresAt time.Time, info *xMediaProcessingInfo) error {
	if !expiresAt.IsZero() && !time.Now().Before(expiresAt) {
		return xMediaProcessingInterrupted(ctx, expiresAt)
	}
	switch info.State {
	case "succeeded":
		return nil
	case "failed":
		return xTerminalMediaProcessingError(info)
	case "pending", "in_progress":
		return xMediaProcessingInterrupted(ctx, expiresAt)
	default:
		return fmt.Errorf("x media processing unexpected state: %s", info.State)
	}
}

func xMediaProcessingInterrupted(ctx context.Context, expiresAt time.Time) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if !expiresAt.IsZero() && !time.Now().Before(expiresAt) {
		return &MediaUploadError{RetryClassification: MediaRetryTerminal, Err: fmt.Errorf("x media upload expired")}
	}
	return &MediaUploadError{RetryClassification: MediaRetryReconcile, Err: fmt.Errorf("x media processing is still pending")}
}

func xMediaProcessingDelay(checkAfterSecs int) time.Duration {
	delay := time.Duration(checkAfterSecs) * time.Second
	if delay < xMediaProcessingMinDelay {
		return xMediaProcessingMinDelay
	}
	return delay
}

func xTerminalMediaProcessingError(info *xMediaProcessingInfo) error {
	message := "provider rejected the media"
	if info != nil && info.Error != nil && strings.TrimSpace(info.Error.Message) != "" {
		message = strings.TrimSpace(info.Error.Message)
	}
	return &MediaUploadError{
		RetryClassification: MediaRetryTerminal,
		Err:                 fmt.Errorf("x media processing failed: %s", message),
	}
}

func (x *XAdapter) Publish(ctx context.Context, accessToken, _ string, req *PublishRequest) (PublishResult, error) {
	body, err := x.preparePost(ctx, accessToken, req)
	if err != nil {
		return PublishResult{}, err
	}
	return executePublishWrite(req, "create_tweet", func() (string, error) {
		return x.createPost(ctx, accessToken, body)
	})
}

// preparePost does everything that can fail before the post itself is sent.
func (x *XAdapter) preparePost(ctx context.Context, accessToken string, req *PublishRequest) ([]byte, error) {
	if !isXBearerToken(accessToken) {
		if _, _, err := splitXCombinedToken(accessToken); err != nil {
			return nil, err
		}
	}
	payload, err := buildXTweetPayload(req)
	if err != nil {
		return nil, err
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, fmt.Errorf("marshaling X tweet payload: %w", err)
	}
	// Set alt text for each media before posting
	for i, mediaID := range req.PlatformMediaIDs {
		altText := ""
		if i < len(req.MediaAltTexts) {
			altText = req.MediaAltTexts[i]
		}
		if altText != "" {
			if err := x.setMediaAltText(ctx, accessToken, mediaID, altText); err != nil {
				return nil, fmt.Errorf("setting X media alt text: %w", err)
			}
		}
	}
	return body, nil
}

func (x *XAdapter) createPost(ctx context.Context, accessToken string, body []byte) (string, error) {
	respBody, err := x.doSignedRequest(ctx, accessToken, "POST", x.apiURL("/2/tweets"), bytes.NewReader(body), map[string]string{
		headerContentType: contentTypeJSON,
	})
	if err != nil {
		return "", fmt.Errorf("posting to X: %w", err)
	}

	var result struct {
		Data struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if err := json.Unmarshal(respBody, &result); err != nil {
		return "", fmt.Errorf("decoding X post response: %w", err)
	}

	return result.Data.ID, nil
}

func (x *XAdapter) setMediaAltText(ctx context.Context, accessToken, mediaID, altText string) error {
	if isXBearerToken(accessToken) {
		return x.setMediaAltTextV2(ctx, accessToken, mediaID, altText)
	}
	metaBody, err := json.Marshal(map[string]interface{}{
		"media_id": mediaID,
		"alt_text": map[string]string{jsonFieldText: altText},
	})
	if err != nil {
		return fmt.Errorf("marshaling X media metadata: %w", err)
	}
	_, err = x.doSignedRequest(ctx, accessToken, "POST", x.uploadURL("/1.1/media/metadata/create.json"), bytes.NewReader(metaBody), map[string]string{
		headerContentType: contentTypeJSON,
	})
	return err
}

func (x *XAdapter) Repost(ctx context.Context, accessToken, targetAccountID string, req RepostRequest) (RepostResult, error) {
	if strings.TrimSpace(targetAccountID) == "" || strings.TrimSpace(req.ExternalID) == "" {
		return RepostResult{}, fmt.Errorf("x repost requires a target account and source post id")
	}
	body, err := json.Marshal(map[string]string{"tweet_id": req.ExternalID})
	if err != nil {
		return RepostResult{}, fmt.Errorf("marshaling X repost: %w", err)
	}
	_, err = x.doSignedRequest(
		ctx,
		accessToken,
		http.MethodPost,
		x.apiURL("/2/users/"+url.PathEscape(targetAccountID)+"/retweets"),
		bytes.NewReader(body),
		map[string]string{headerContentType: contentTypeJSON},
	)
	if err != nil {
		return RepostResult{}, fmt.Errorf("reposting on X: %w", err)
	}
	return RepostResult{ExternalID: req.ExternalID, ExternalURL: req.ExternalURL}, nil
}

func (x *XAdapter) Unrepost(ctx context.Context, accessToken, targetAccountID string, req UnrepostRequest) error {
	sourceID := strings.TrimSpace(req.SourceExternalID)
	if strings.TrimSpace(targetAccountID) == "" || sourceID == "" {
		return fmt.Errorf("x unrepost requires a target account and source post id")
	}
	_, err := x.doSignedRequest(ctx, accessToken, http.MethodDelete,
		x.apiURL("/2/users/"+url.PathEscape(targetAccountID)+"/retweets/"+url.PathEscape(sourceID)), nil, nil)
	if err == nil {
		return nil
	}
	var httpErr *HTTPError
	if errors.As(err, &httpErr) && (httpErr.StatusCode == http.StatusNotFound || httpErr.StatusCode == http.StatusGone) {
		return nil
	}
	return fmt.Errorf("unreposting on X: %w", err)
}

//nolint:gocyclo // X payload fields have independent provider constraints that must fail closed here.
func buildXTweetPayload(req *PublishRequest) (map[string]interface{}, error) {
	text := ContentWithSettingURL(req.Content, req.Settings)
	if err := validateXTweetText(text); err != nil {
		return nil, err
	}
	payload := map[string]interface{}{
		jsonFieldText: text,
	}

	attachmentKinds := 0
	if len(req.PlatformMediaIDs) > 0 {
		attachmentKinds++
		payload["media"] = map[string]interface{}{
			"media_ids": req.PlatformMediaIDs,
		}
	}
	quoteTweetID, err := xQuoteTweetID(req.Settings)
	if err != nil {
		return nil, err
	}
	if quoteTweetID != "" {
		attachmentKinds++
		payload["quote_tweet_id"] = quoteTweetID
	}
	if poll := xPollPayload(req.Settings); poll != nil {
		attachmentKinds++
		payload["poll"] = poll
	}
	if attachmentKinds > 1 {
		return nil, fmt.Errorf("x post can include only one of media, poll, or quote tweet")
	}

	if req.ReplyToID != "" {
		payload["reply"] = map[string]interface{}{
			"in_reply_to_tweet_id": req.ReplyToID,
		}
	}
	if replySettings := settingString(req.Settings, "reply_settings"); replySettings != "" {
		if !validXReplySettings(replySettings) {
			return nil, fmt.Errorf("x reply_settings %q is not supported", replySettings)
		}
		payload["reply_settings"] = replySettings
	}
	if communityID := settingString(req.Settings, "community_id"); communityID != "" {
		payload["community_id"] = communityID
	}
	if locationID := settingString(req.Settings, "location_id"); locationID != "" {
		payload["geo"] = map[string]interface{}{"place_id": locationID}
	}
	if taggedUserIDs := XTaggedUserEntries(req.MediaSettings); len(taggedUserIDs) > 0 {
		if len(taggedUserIDs) > xMaxTaggedUsers {
			return nil, fmt.Errorf("x posts tag at most %d users, got %d", xMaxTaggedUsers, len(taggedUserIDs))
		}
		for _, taggedUser := range taggedUserIDs {
			if !IsXUserID(taggedUser) {
				return nil, fmt.Errorf("x tagged user %q must be an X user ID or a handle OpenPost can resolve", taggedUser)
			}
		}
		mediaPayload, ok := payload["media"].(map[string]interface{})
		if !ok {
			return nil, fmt.Errorf("x tagged users require media")
		}
		if !xHasPhotoAttachment(req) {
			return nil, fmt.Errorf("x tagged users require a photo attachment")
		}
		mediaPayload["tagged_user_ids"] = taggedUserIDs
	}
	if settingBool(req.Settings, "paid_partnership") {
		payload["paid_partnership"] = true
	}
	if settingBool(req.Settings, "made_with_ai") {
		payload["made_with_ai"] = true
	}
	return payload, nil
}

func xQuoteTweetID(settings map[string]interface{}) (string, error) {
	if legacyID := settingString(settings, "quote_tweet_id"); legacyID != "" {
		return legacyID, nil
	}
	raw := settingString(settings, "quote_url")
	if raw == "" {
		return "", nil
	}
	parsed, err := url.Parse(raw)
	if err != nil {
		return "", fmt.Errorf("x quote_url is invalid")
	}
	host := strings.ToLower(parsed.Hostname())
	if host != "x.com" && host != "twitter.com" && host != "www.x.com" && host != "www.twitter.com" {
		return "", fmt.Errorf("x quote_url must be an X post URL")
	}
	parts := strings.Split(strings.Trim(parsed.Path, "/"), "/")
	for index := 0; index+1 < len(parts); index++ {
		if parts[index] != "status" {
			continue
		}
		if _, err := strconv.ParseUint(parts[index+1], 10, 64); err != nil {
			return "", fmt.Errorf("x quote_url contains an invalid post id")
		}
		return parts[index+1], nil
	}
	return "", fmt.Errorf("x quote_url must contain a status id")
}

// XTaggedUserEntries returns the authored tagged-user entries collected from
// per-media settings, split on commas, spaces and newlines and deduplicated
// in authored order. X accepts numeric user IDs only; handles must be
// resolved to IDs before dispatch.
func XTaggedUserEntries(mediaSettings []map[string]interface{}) []string {
	seen := map[string]struct{}{}
	result := []string{}
	for _, settings := range mediaSettings {
		raw := settingString(settings, "tagged_users")
		for _, value := range strings.FieldsFunc(raw, func(r rune) bool {
			return r == ',' || r == '\n' || r == ' '
		}) {
			value = strings.TrimSpace(value)
			if value == "" {
				continue
			}
			if _, exists := seen[value]; exists {
				continue
			}
			seen[value] = struct{}{}
			result = append(result, value)
		}
	}
	return result
}

// IsXUserID reports whether value is a numeric X user ID, the only form X
// accepts in media tagged_user_ids (pattern ^[0-9]{1,19}$).
func IsXUserID(value string) bool {
	if len(value) == 0 || len(value) > 19 {
		return false
	}
	for _, r := range value {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

// xHasPhotoAttachment reports whether any dispatched media attachment is a
// photo. X applies media tagging to photos only, not videos or GIFs, and
// req.Media aligns with req.PlatformMediaIDs by index.
func xHasPhotoAttachment(req *PublishRequest) bool {
	for index := range req.PlatformMediaIDs {
		if index >= len(req.Media) {
			continue
		}
		mimeType := strings.ToLower(strings.TrimSpace(req.Media[index].MimeType))
		if strings.HasPrefix(mimeType, "image/") && mimeType != "image/gif" {
			return true
		}
	}
	return false
}

// NormalizeXHandle trims an X handle, strips its leading @ and lowercases it
// for matching. It does not change anything else.
func NormalizeXHandle(value string) string {
	return strings.ToLower(strings.TrimPrefix(strings.TrimSpace(value), "@"))
}

// ResolveTaggedUsernames resolves X handles to numeric user IDs through
// GET /2/users/by, which X documents with OAuth 1.0a user context support.
// Handles are normalized (trimmed, @-stripped, lowercased) and the returned
// map is keyed by the normalized handle. A handle X does not return fails the
// whole lookup with an error naming it.
func (x *XAdapter) ResolveTaggedUsernames(ctx context.Context, accessToken string, handles []string) (map[string]string, error) {
	normalized := make([]string, 0, len(handles))
	seen := make(map[string]struct{}, len(handles))
	for _, handle := range handles {
		value := NormalizeXHandle(handle)
		if value == "" {
			continue
		}
		if _, exists := seen[value]; exists {
			continue
		}
		seen[value] = struct{}{}
		normalized = append(normalized, value)
	}
	resolved := make(map[string]string, len(normalized))
	if len(normalized) == 0 {
		return resolved, nil
	}
	if len(normalized) > xUserLookupMaxUsernames {
		return nil, fmt.Errorf("x user lookup accepts at most %d usernames", xUserLookupMaxUsernames)
	}
	query := url.Values{"usernames": []string{strings.Join(normalized, ",")}}
	respBody, err := x.doSignedRequest(ctx, accessToken, http.MethodGet, x.apiURL("/2/users/by?"+query.Encode()), nil, nil)
	if err != nil {
		return nil, fmt.Errorf("looking up X users: %w", err)
	}
	var result struct {
		Data []struct {
			ID       string `json:"id"`
			Username string `json:"username"`
		} `json:"data"`
	}
	if err := json.Unmarshal(respBody, &result); err != nil {
		return nil, fmt.Errorf("decoding X user lookup response: %w", err)
	}
	for _, user := range result.Data {
		if user.ID == "" || user.Username == "" {
			continue
		}
		resolved[NormalizeXHandle(user.Username)] = user.ID
	}
	for _, handle := range normalized {
		if _, ok := resolved[handle]; !ok {
			return nil, fmt.Errorf("x user @%s could not be found", handle)
		}
	}
	return resolved, nil
}

func xPollPayload(settings map[string]interface{}) map[string]interface{} {
	options := xPollOptions(settings)
	if len(options) == 0 {
		return nil
	}
	duration := settingInt(settings, "poll_duration_minutes")
	if duration <= 0 {
		duration = 1440
	}
	return map[string]interface{}{
		"options":          options,
		"duration_minutes": duration,
	}
}

func xPollOptions(settings map[string]interface{}) []string {
	raw := settingString(settings, "poll_options")
	if raw == "" {
		return nil
	}
	parts := strings.FieldsFunc(raw, func(r rune) bool {
		return r == '\n'
	})
	options := []string{}
	for _, part := range parts {
		if option := strings.TrimSpace(part); option != "" {
			options = append(options, option)
		}
	}
	return options
}

// validateXTweetText rejects characters X never accepts in post text:
// U+FFFE, U+FEFF, U+FFFF, the U+FDD0-U+FDEF noncharacters, and every
// supplementary-plane noncharacter (U+nFFFE/U+nFFFF). It fails here before
// any upload or mutation is dispatched.
func validateXTweetText(text string) error {
	for _, codePoint := range text {
		if codePoint == '\uFFFE' || codePoint == '\uFEFF' || codePoint == '\uFFFF' ||
			(codePoint >= 0xFDD0 && codePoint <= 0xFDEF) ||
			(codePoint >= 0x10000 && (codePoint&0xFFFF) >= 0xFFFE) {
			return fmt.Errorf("x post text contains characters X does not accept")
		}
	}
	return nil
}

func validXReplySettings(value string) bool {
	switch value {
	case "following", "mentionedUsers", "subscribers", "verified":
		return true
	default:
		return false
	}
}

func (x *XAdapter) doSignedRequest(ctx context.Context, combinedAccessToken, method, requestURL string, body io.Reader, headers map[string]string) ([]byte, error) {
	return x.doSignedRequestObserved(ctx, combinedAccessToken, method, requestURL, body, headers, nil)
}

// doSignedRequestObserved authenticates with the stored credential's own
// protocol: Bearer for OAuth 2.0 tokens, an OAuth 1.0a signature otherwise.
func (x *XAdapter) doSignedRequestObserved(ctx context.Context, combinedAccessToken, method, requestURL string, body io.Reader, headers map[string]string, observe func(int, http.Header) error) ([]byte, error) {
	if isXBearerToken(combinedAccessToken) {
		return x.doBearerRequest(ctx, combinedAccessToken, method, requestURL, body, headers, observe)
	}
	accessToken, accessSecret, err := splitXCombinedToken(combinedAccessToken)
	if err != nil {
		return nil, err
	}

	config := oauth1.NewConfig(x.consumerKey, x.consumerSecret)
	token := oauth1.NewToken(accessToken, accessSecret)
	client := config.Client(ctx, token)
	client.Timeout = 30 * time.Second
	if strings.HasPrefix(headers[headerContentType], "multipart/") {
		client = mediaHTTPClient(client)
	}
	if observe != nil {
		client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	}

	req, err := http.NewRequestWithContext(ctx, method, requestURL, body)
	if err != nil {
		return nil, fmt.Errorf("creating request: %w", err)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}

	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("request failed: %w", sanitizeTransportError(err))
	}
	defer resp.Body.Close()
	if observe != nil {
		if err := observe(resp.StatusCode, resp.Header); err != nil {
			return nil, err
		}
	}
	return readXResponse(resp)
}

func splitXCombinedToken(combined string) (string, string, error) {
	parts := strings.SplitN(combined, "|", 2)
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return "", "", fmt.Errorf("x account requires OAuth 1.0a reconnect for media support")
	}
	return parts[0], parts[1], nil
}
