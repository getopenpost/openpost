package platform

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/openpost/backend/internal/textutil"

	"github.com/openpost/backend/internal/providerlimits"
)

const (
	tiktokAuthURL                = "https://www.tiktok.com/v2/auth/authorize/"
	tiktokTokenURL               = "https://open.tiktokapis.com/v2/oauth/token/"
	tiktokUserInfoURL            = "https://open.tiktokapis.com/v2/user/info/?fields=open_id,union_id,avatar_url,display_name,username"
	tiktokUserInfoBasicURL       = "https://open.tiktokapis.com/v2/user/info/?fields=open_id,union_id,avatar_url,display_name"
	tiktokCreatorInfoURL         = "https://open.tiktokapis.com/v2/post/publish/creator_info/query/"
	tiktokVideoInitURL           = "https://open.tiktokapis.com/v2/post/publish/video/init/"
	tiktokVideoInboxInitURL      = "https://open.tiktokapis.com/v2/post/publish/inbox/video/init/"
	tiktokContentInitURL         = "https://open.tiktokapis.com/v2/post/publish/content/init/"
	tiktokPublishStatusURL       = "https://open.tiktokapis.com/v2/post/publish/status/fetch/"
	tiktokVideoListURL           = "https://open.tiktokapis.com/v2/video/list/?fields=id,create_time,title,video_description,share_url,like_count,comment_count,share_count,view_count"
	tiktokMaxChunkSize           = 64 * 1024 * 1024
	tiktokChunkUploadMaxAttempts = 4
	tiktokChunkMaxRetryAfter     = 30 * time.Second
)

var tiktokChunkRetryDelay = 2 * time.Second

type TikTokAdapter struct {
	clientKey    string
	clientSecret string
	redirectURI  string
	scopes       []string
	capabilities TikTokScopeCapabilities
}

func NewTikTokAdapter(clientKey, clientSecret, redirectURI string) *TikTokAdapter {
	return NewTikTokAdapterWithCapabilities(clientKey, clientSecret, redirectURI, TikTokDefaultScopeCapabilities())
}

// NewTikTokAdapterWithCapabilities builds an adapter for the installation's
// enabled capability families. Direct Post and inbox upload are independent;
// a set with neither posting mode cannot publish, so it falls back to both.
func NewTikTokAdapterWithCapabilities(clientKey, clientSecret, redirectURI string, capabilities TikTokScopeCapabilities) *TikTokAdapter {
	if !capabilities.DirectPost && !capabilities.InboxUpload {
		capabilities.DirectPost = true
		capabilities.InboxUpload = true
	}
	return &TikTokAdapter{
		clientKey:    clientKey,
		clientSecret: clientSecret,
		redirectURI:  redirectURI,
		scopes:       capabilities.Scopes(),
		capabilities: capabilities,
	}
}

// RequestedScopes returns the installation-enabled OAuth scope set this
// adapter requests. It is built from TikTokScopeCapabilities, never from a
// free-form scope string.
func (t *TikTokAdapter) RequestedScopes() []string {
	return append([]string(nil), t.scopes...)
}

// ScopeCapabilities returns the capability set backing RequestedScopes.
func (t *TikTokAdapter) ScopeCapabilities() TikTokScopeCapabilities {
	return t.capabilities
}

func (t *TikTokAdapter) AuthorizationGrantDescriptor() AuthorizationGrantDescriptor {
	return AuthorizationGrantDescriptor{
		ProjectID:     t.clientKey,
		ExecutionMode: "oauth2",
		Evidence:      map[string]string{"protocol": "oauth2", "exchange": "authorization_code"},
	}
}

func (t *TikTokAdapter) GenerateAuthURL(state string) (string, map[string]string) {
	params := url.Values{}
	params.Set("client_key", t.clientKey)
	params.Set(oauthParamRedirectURI, t.redirectURI)
	params.Set("response_type", oauthResponseType)
	params.Set("scope", strings.Join(t.RequestedScopes(), ","))
	params.Set("state", state)
	return tiktokAuthURL + "?" + params.Encode(), nil
}

// GenerateAuthURLWithCapabilities builds the OAuth authorization URL from a
// capability set instead of a fixed scope union, so installations whose
// TikTok app lacks Display API approval request only what TikTok can grant.
func (t *TikTokAdapter) GenerateAuthURLWithCapabilities(state string, capabilities TikTokScopeCapabilities) (string, map[string]string) {
	params := url.Values{}
	params.Set("client_key", t.clientKey)
	params.Set(oauthParamRedirectURI, t.redirectURI)
	params.Set("response_type", oauthResponseType)
	params.Set("scope", strings.Join(capabilities.Scopes(), ","))
	params.Set("state", state)
	return tiktokAuthURL + "?" + params.Encode(), nil
}

func (t *TikTokAdapter) ExchangeCode(ctx context.Context, code string, _ map[string]string) (*TokenResult, error) {
	values := map[string]string{
		"client_key":           t.clientKey,
		oauthParamClientSecret: t.clientSecret,
		oauthParamCode:         code,
		grantType:              oauthGrantAuthCode,
		oauthParamRedirectURI:  t.redirectURI,
	}
	tokenResp, err := t.exchangeToken(ctx, values, "tiktok token exchange")
	if err != nil {
		return nil, err
	}
	return tokenResp, nil
}

func (t *TikTokAdapter) RefreshCapability() RefreshCapability {
	return RefreshCapability{
		Supported:        true,
		CredentialSource: RefreshCredentialRefreshToken,
	}
}

func (t *TikTokAdapter) RefreshToken(ctx context.Context, input RefreshTokenInput) (*TokenResult, error) {
	if input.RefreshToken == "" {
		return nil, fmt.Errorf("tiktok refresh requires a refresh token")
	}
	values := map[string]string{
		"client_key":                          t.clientKey,
		oauthParamClientSecret:                t.clientSecret,
		grantType:                             oauthGrantRefresh,
		string(RefreshCredentialRefreshToken): input.RefreshToken,
	}
	token, err := t.exchangeToken(ctx, values, "tiktok token refresh")
	if err != nil {
		return nil, err
	}
	if openID := token.Extra["open_id"]; openID != "" && input.Subject != "" && openID != input.Subject {
		return nil, fmt.Errorf("tiktok token refresh: %w", ErrIdentityMismatch)
	}
	return token, nil
}

func (t *TikTokAdapter) exchangeToken(ctx context.Context, values map[string]string, label string) (*TokenResult, error) {
	respBody, err := DoFormURLEncoded(ctx, "POST", tiktokTokenURL, values, nil)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", label, err)
	}

	var tokenResp struct {
		AccessToken      string `json:"access_token"`
		RefreshToken     string `json:"refresh_token"`
		ExpiresIn        int    `json:"expires_in"`
		RefreshExpiresIn int    `json:"refresh_expires_in"`
		TokenType        string `json:"token_type"`
		Scope            string `json:"scope"`
		OpenID           string `json:"open_id"`
		Error            string `json:"error"`
		Description      string `json:"error_description"`
	}
	if err := json.Unmarshal(respBody, &tokenResp); err != nil {
		return nil, fmt.Errorf("decoding %s: %w", label, err)
	}
	if tokenResp.Error != "" {
		return nil, tiktokAPIError{Code: tokenResp.Error}.err(label)
	}
	if tokenResp.AccessToken == "" {
		return nil, fmt.Errorf("%s: missing access token", label)
	}

	extra := map[string]string{}
	if tokenResp.OpenID != "" {
		extra["open_id"] = tokenResp.OpenID
	}
	if tokenResp.Scope != "" {
		extra["scope"] = tokenResp.Scope
	}

	return &TokenResult{
		AccessToken:      tokenResp.AccessToken,
		RefreshToken:     tokenResp.RefreshToken,
		ExpiresIn:        tokenResp.ExpiresIn,
		RefreshExpiresIn: tokenResp.RefreshExpiresIn,
		TokenType:        textutil.FirstNonEmpty(tokenResp.TokenType, tokenTypeBearer),
		Extra:            extra,
	}, nil
}

func (t *TikTokAdapter) GetProfile(ctx context.Context, accessToken string) (*UserProfile, error) {
	endpoint := tiktokUserInfoBasicURL
	if t.capabilities.Profile {
		endpoint = tiktokUserInfoURL
	}
	profile, apiCode, err := t.fetchTikTokProfile(ctx, accessToken, endpoint)
	// Username enrichment is optional even when the installation requests it.
	// Retry only scope denials, never expired tokens or other provider failures.
	if err != nil && endpoint == tiktokUserInfoURL && isTikTokScopeDeniedCode(apiCode) {
		endpoint = tiktokUserInfoBasicURL
		profile, _, err = t.fetchTikTokProfile(ctx, accessToken, endpoint)
	}
	if err != nil {
		return nil, err
	}
	if endpoint == tiktokUserInfoBasicURL {
		profile.CapabilityState = map[string]string{tiktokCapabilityStateDisplayProfile: "unavailable"}
	}
	return profile, nil
}

func (t *TikTokAdapter) fetchTikTokProfile(ctx context.Context, accessToken, endpoint string) (*UserProfile, string, error) {
	respBody, err := DoRequest(ctx, "GET", endpoint, nil, map[string]string{
		headerAuthorization: bearerPrefix + accessToken,
	})
	if err != nil {
		var providerErr *HTTPError
		if errors.As(err, &providerErr) {
			return nil, providerErr.Code, fmt.Errorf("tiktok profile: %w", err)
		}
		return nil, "", fmt.Errorf("tiktok profile: %w", err)
	}

	var profileResp struct {
		Data struct {
			User struct {
				OpenID      string `json:"open_id"`
				DisplayName string `json:"display_name"`
				Username    string `json:"username"`
				AvatarURL   string `json:"avatar_url"`
			} `json:"user"`
		} `json:"data"`
		Error tiktokAPIError `json:"error"`
	}
	if err := json.Unmarshal(respBody, &profileResp); err != nil {
		return nil, "", fmt.Errorf("decoding tiktok profile: %w", err)
	}
	if code := strings.TrimSpace(profileResp.Error.Code); code != "" && code != "ok" {
		return nil, code, profileResp.Error.err("tiktok profile")
	}
	if profileResp.Data.User.OpenID == "" {
		return nil, "", fmt.Errorf("tiktok profile: missing open_id")
	}

	username := textutil.FirstNonEmpty(profileResp.Data.User.Username, profileResp.Data.User.DisplayName)
	return &UserProfile{
		ID:          profileResp.Data.User.OpenID,
		Username:    username,
		DisplayName: profileResp.Data.User.DisplayName,
		AvatarURL:   profileResp.Data.User.AvatarURL,
	}, "", nil
}

func (t *TikTokAdapter) UploadMedia(_ context.Context, _ string, _ string, _ string, _ io.Reader) (string, error) {
	return "", fmt.Errorf("tiktok direct post requires publicly accessible HTTPS media URLs")
}

func (t *TikTokAdapter) UploadMediaWithMetadata(ctx context.Context, accessToken, _ string, req UploadMediaRequest) (string, error) {
	if !providerlimits.IsTikTokUploadMode(req.Settings) {
		return "", fmt.Errorf("tiktok file upload is available for Upload/Inbox mode only")
	}
	if reason := t.postingModeUnavailableReason(req.Settings); reason != "" {
		return "", fmt.Errorf("tiktok: %s", reason)
	}
	if !isVideoMime(req.MimeType) {
		return "", fmt.Errorf("tiktok file upload supports video attachments only")
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	reader, err := openMediaSource(req)
	if err != nil {
		return "", err
	}
	defer reader.Close()
	req.Reader = tiktokVideoReader{ctx, reader}
	// Stored media has a known size. Only spool unmeasured input, because
	// TikTok requires the total and chunk plan before accepting the first byte.
	if req.Size <= 0 {
		file, err := os.CreateTemp("", "openpost-tiktok-*")
		if err != nil {
			return "", fmt.Errorf("creating tiktok upload file: %w", err)
		}
		defer os.Remove(file.Name())
		defer file.Close()
		req.Size, err = io.Copy(file, io.LimitReader(req.Reader, providerlimits.TikTokVideoMaxBytes+1))
		if err != nil {
			return "", fmt.Errorf("reading tiktok upload media: %w", err)
		}
		req.Reader = io.NewSectionReader(file, 0, req.Size)
	}
	if req.Size == 0 {
		return "", fmt.Errorf("tiktok file upload requires non-empty media")
	}
	if req.Size > providerlimits.TikTokVideoMaxBytes {
		return "", fmt.Errorf("tiktok video exceeds upload size limit")
	}
	return t.uploadVideoFileToInbox(ctx, accessToken, req)
}

func (t *TikTokAdapter) Publish(ctx context.Context, accessToken, _ string, req *PublishRequest) (PublishResult, error) {
	publishID, err := t.submit(ctx, accessToken, req)
	if err != nil {
		return tiktokSubmission(""), err
	}
	submitted := pendingTikTokResult(publishID, "processing")
	submitted.ReconcileAfter = 30 * time.Second
	if err := req.Checkpoint(submitted); err != nil {
		return submitted, err
	}
	result, err := t.ReconcilePublishRequest(ctx, accessToken, "", req, publishID)
	if err != nil || result.SubmissionState != PublishSubmissionAccepted {
		return result, err
	}
	return result, req.Checkpoint(result)
}

// tiktokSubmission describes a submission TikTok has not confirmed. The fence
// is entered with it right before the call that submits the post, so failures
// of the checks and lookups before that call are known to have sent nothing.
func tiktokSubmission(publishID string) PublishResult {
	return PublishResult{ProviderState: "submit_post", ProviderReference: publishID, RetrySafety: PublishRetryNever}
}

// submit hands the post to TikTok and returns its publish id.
func (t *TikTokAdapter) submit(ctx context.Context, accessToken string, req *PublishRequest) (string, error) {
	if len(req.PlatformMediaIDs) == 0 || len(req.PlatformMediaIDs) != len(req.Media) {
		return "", fmt.Errorf("tiktok publishing requires media URLs and metadata")
	}
	if reason := t.postingModeUnavailableReason(req.Settings); reason != "" {
		return "", fmt.Errorf("tiktok: %s", reason)
	}
	if !providerlimits.IsTikTokUploadMode(req.Settings) || req.Profile == "carousel" || allTikTokMediaImages(req.Media) {
		if err := validateTikTokPublicMediaURLs(req.PlatformMediaIDs); err != nil {
			return "", err
		}
	}
	if req.Profile == "carousel" || allTikTokMediaImages(req.Media) {
		return t.publishPhotoPost(ctx, accessToken, req)
	}
	if len(req.Media) != 1 || !isVideoMime(req.Media[0].MimeType) {
		return "", fmt.Errorf("tiktok video publishing requires exactly one video attachment")
	}
	postingMethod, err := tiktokPostingMethod(req.Settings)
	if err != nil {
		return "", err
	}
	if postingMethod == "UPLOAD" {
		return t.publishInboxVideo(ctx, accessToken, req)
	}
	return t.publishDirectVideoFromURL(ctx, accessToken, req)
}

func (t *TikTokAdapter) publishInboxVideo(ctx context.Context, accessToken string, req *PublishRequest) (string, error) {
	mediaRef := strings.TrimSpace(req.PlatformMediaIDs[0])
	if mediaRef == "" {
		return "", fmt.Errorf("tiktok inbox upload requires a video URL or publish_id")
	}
	if strings.Contains(mediaRef, "://") {
		if err := validateTikTokPublicMediaURLs([]string{mediaRef}); err != nil {
			return "", err
		}
		if err := req.BeginWrite(tiktokSubmission("")); err != nil {
			return "", err
		}
		return t.initInboxVideoFromURL(ctx, accessToken, mediaRef)
	}
	if strings.ContainsAny(mediaRef, " \t\r\n") {
		return "", fmt.Errorf("tiktok requires a publicly-accessible HTTPS media URL. Set OPENPOST_MEDIA_URL to your public media base URL")
	}
	// Video was already uploaded via FILE_UPLOAD in UploadMediaWithMetadata;
	// mediaRef is the TikTok publish_id. Its outcome is looked up instead of
	// re-initializing it or rejecting it as a missing public URL.
	return mediaRef, req.BeginWrite(tiktokSubmission(mediaRef))
}

func (t *TikTokAdapter) publishDirectVideoFromURL(ctx context.Context, accessToken string, req *PublishRequest) (string, error) {
	if settingInt(req.Settings, "cover_timestamp_ms") < 0 {
		return "", fmt.Errorf("tiktok cover timestamp must be non-negative")
	}
	privacyLevel, err := t.privacyLevel(ctx, accessToken, req.Settings)
	if err != nil {
		return "", err
	}

	payload := map[string]any{
		"post_info": map[string]any{
			"title":                tiktokTitle(req.Content),
			"privacy_level":        privacyLevel,
			"disable_duet":         !settingBool(req.Settings, "duet"),
			"disable_comment":      !settingBool(req.Settings, "comment"),
			"disable_stitch":       !settingBool(req.Settings, "stitch"),
			"brand_content_toggle": settingBool(req.Settings, "brand_content_toggle"),
			"brand_organic_toggle": settingBool(req.Settings, "brand_organic_toggle"),
			"is_aigc":              settingBool(req.Settings, "is_aigc"),
		},
		"source_info": map[string]any{
			"source":    "PULL_FROM_URL",
			"video_url": req.PlatformMediaIDs[0],
		},
		"post_mode": "DIRECT_POST",
	}
	if settingString(req.Settings, "cover_timestamp_ms") != "" {
		coverTimestamp := settingInt(req.Settings, "cover_timestamp_ms")
		payload["post_info"].(map[string]any)["video_cover_timestamp_ms"] = coverTimestamp
	}

	if err := req.BeginWrite(tiktokSubmission("")); err != nil {
		return "", err
	}
	respBody, err := DoJSON(ctx, "POST", tiktokVideoInitURL, payload, map[string]string{
		headerAuthorization: bearerPrefix + accessToken,
	})
	if err != nil {
		return "", fmt.Errorf("tiktok video init: %w", err)
	}

	var initResp struct {
		Data struct {
			PublishID string `json:"publish_id"`
		} `json:"data"`
		Error tiktokAPIError `json:"error"`
	}
	if err := json.Unmarshal(respBody, &initResp); err != nil {
		return "", fmt.Errorf("decoding tiktok video init: %w", err)
	}
	if err := initResp.Error.err("tiktok video init"); err != nil {
		return "", err
	}
	if initResp.Data.PublishID == "" {
		return "", fmt.Errorf("tiktok video init: missing publish_id")
	}
	return initResp.Data.PublishID, nil
}

func validateTikTokPublicMediaURLs(mediaURLs []string) error {
	for _, mediaURL := range mediaURLs {
		parsed, err := url.Parse(mediaURL)
		if err != nil || parsed.Scheme != "https" || parsed.Host == "" || parsed.User != nil || parsed.Fragment != "" {
			return fmt.Errorf("tiktok requires a publicly-accessible HTTPS media URL. Set OPENPOST_MEDIA_URL to your public media base URL")
		}
	}
	return nil
}

func (t *TikTokAdapter) initInboxVideoFromURL(ctx context.Context, accessToken, mediaURL string) (string, error) {
	payload := map[string]any{
		"source_info": map[string]any{
			"source":    "PULL_FROM_URL",
			"video_url": mediaURL,
		},
	}
	publishID, _, err := t.initInboxVideoUpload(ctx, accessToken, payload)
	return publishID, err
}

type tiktokVideoReader struct {
	ctx    context.Context
	source io.Reader
}

func (r tiktokVideoReader) Read(data []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.source.Read(data)
}

func (t *TikTokAdapter) uploadVideoFileToInbox(ctx context.Context, accessToken string, req UploadMediaRequest) (string, error) {
	videoSize := req.Size
	chunkSize, totalChunks := tiktokUploadChunks(videoSize)
	payload := map[string]any{
		"source_info": map[string]any{
			"source":            "FILE_UPLOAD",
			"video_size":        videoSize,
			"chunk_size":        chunkSize,
			"total_chunk_count": totalChunks,
		},
	}

	if err := checkUploadWrite(ctx, req); err != nil {
		return "", err
	}
	publishID, uploadURL, err := t.initInboxVideoUpload(ctx, accessToken, payload)
	if err != nil {
		return "", err
	}
	if uploadURL == "" {
		return "", fmt.Errorf("tiktok inbox video init: missing upload_url")
	}
	target, err := parseTikTokUploadTarget(uploadURL)
	if err != nil {
		return "", fmt.Errorf("tiktok inbox video init: %w", err)
	}
	chunkFile, copyBuf, closeSpool, err := openTikTokChunkSpool(req)
	if err != nil {
		return "", err
	}
	defer closeSpool()
	for index := range totalChunks {
		start := index * chunkSize
		end := min(start+chunkSize, videoSize)
		if index == totalChunks-1 {
			end = videoSize
		}
		chunkLen := end - start
		openChunk, err := prepareTikTokChunkOpener(req, chunkFile, copyBuf, start, chunkLen, end == videoSize)
		if err != nil {
			return "", err
		}
		headers := map[string]string{
			headerContentType: req.MimeType,
			"Content-Length":  strconv.FormatInt(chunkLen, 10),
			"Content-Range":   fmt.Sprintf("bytes %d-%d/%d", start, end-1, videoSize),
		}
		if answerLost, err := uploadTikTokChunk(ctx, target, openChunk, chunkLen, headers, req); err != nil {
			if answerLost && end == videoSize && t.inboxUploadMayHaveArrived(ctx, accessToken, publishID, videoSize) {
				return publishID, nil
			}
			return "", fmt.Errorf("tiktok video chunk upload: %w", err)
		}
	}
	if _, err := t.waitForPublishID(ctx, accessToken, publishID, nil); err != nil {
		if isTikTokPublishFailure(err) {
			return "", err
		}
	}
	// All chunks have already been delivered to TikTok for publishID. Always
	// return the original publishID (never a resolved public post ID) so
	// Publish checkpoints publishID and resolves the final outcome cleanly.
	return publishID, nil
}

func openTikTokChunkSpool(req UploadMediaRequest) (*os.File, []byte, func(), error) {
	if req.OpenReaderAt != nil {
		return nil, nil, func() {}, nil
	}
	chunkFile, err := os.CreateTemp("", "openpost-tiktok-chunk-*")
	if err != nil {
		return nil, nil, nil, fmt.Errorf("creating tiktok chunk buffer: %w", err)
	}
	cleanup := func() {
		_ = chunkFile.Close()
		_ = os.Remove(chunkFile.Name())
	}
	return chunkFile, make([]byte, 32*1024), cleanup, nil
}

func isTikTokPublishFailure(err error) bool {
	var providerErr *HTTPError
	return errors.As(err, &providerErr) && strings.HasPrefix(providerErr.Code, "tiktok_publish_failed:")
}

// A stored file that no longer matches its declared size stops a send before
// TikTok has the whole range. An answer that is cut off also ends early, so
// these never share io.ErrUnexpectedEOF with the connection.
var (
	errTikTokVideoExceedsDeclaredSize = errors.New("tiktok video exceeds declared size")
	errTikTokVideoEndsEarly           = errors.New("tiktok video ends before its declared size")
)

func prepareTikTokChunkOpener(
	req UploadMediaRequest,
	chunkFile *os.File,
	copyBuf []byte,
	start, chunkLen int64,
	last bool,
) (func() (io.ReadCloser, error), error) {
	if req.OpenReaderAt != nil {
		return func() (io.ReadCloser, error) {
			r, err := req.OpenReaderAt(start)
			if err != nil {
				return nil, err
			}
			if last {
				return &exactTailReader{r: r, remaining: chunkLen}, nil
			}
			return struct {
				io.Reader
				io.Closer
			}{io.LimitReader(r, chunkLen), r}, nil
		}, nil
	}
	if err := spoolTikTokChunk(chunkFile, req.Reader, chunkLen, last, copyBuf); err != nil {
		return nil, err
	}
	return func() (io.ReadCloser, error) {
		return io.NopCloser(io.NewSectionReader(chunkFile, 0, chunkLen)), nil
	}, nil
}

// exactTailReader streams exactly remaining bytes from r and checks for EOF
// after the last byte without opening a second range at offset == size (which
// S3 rejects with 416 Range Not Satisfiable).
type exactTailReader struct {
	r         io.ReadCloser
	remaining int64
}

func (e *exactTailReader) Read(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	if e.remaining <= 0 {
		return 0, io.EOF
	}
	if int64(len(p)) > e.remaining {
		p = p[:e.remaining]
	}
	n, err := e.r.Read(p)
	e.remaining -= int64(n)
	if err != nil {
		if errors.Is(err, io.EOF) && e.remaining > 0 {
			return n, errTikTokVideoEndsEarly
		}
		return n, err
	}
	if e.remaining == 0 {
		var extra [1]byte
		extraN, extraErr := e.r.Read(extra[:])
		if extraN > 0 {
			return 0, errTikTokVideoExceedsDeclaredSize
		}
		if extraErr != nil && !errors.Is(extraErr, io.EOF) {
			return 0, extraErr
		}
		return n, io.EOF
	}
	return n, nil
}

func (e *exactTailReader) Close() error {
	return e.r.Close()
}

// spoolTikTokChunk copies one range to a reusable temporary file for retries
// without holding a 64 MiB chunk in memory. It checks EOF before the last
// range is sent, so a size mismatch cannot publish a prefix.
func spoolTikTokChunk(file *os.File, reader io.Reader, size int64, last bool, copyBuf []byte) error {
	if err := file.Truncate(0); err != nil {
		return fmt.Errorf("preparing tiktok chunk file: %w", err)
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return fmt.Errorf("seeking tiktok chunk file: %w", err)
	}
	written, err := io.CopyBuffer(file, io.LimitReader(reader, size), copyBuf)
	if err != nil {
		return fmt.Errorf("reading tiktok upload media: %w", err)
	}
	if written != size {
		return fmt.Errorf("reading tiktok upload media: %w", io.ErrUnexpectedEOF)
	}
	if !last {
		return nil
	}
	var extra [1]byte
	if _, err := io.ReadFull(reader, extra[:]); err == nil {
		return fmt.Errorf("tiktok video exceeds declared size")
	} else if err != io.EOF {
		return fmt.Errorf("checking tiktok upload length: %w", err)
	}
	return nil
}

// inboxUploadMayHaveArrived reports whether TikTok may hold the whole video
// although its answer to the last range was lost. The author can already have
// it in the inbox then, so uploading again could deliver it twice. Publish
// keeps looking the returned id up.
func (t *TikTokAdapter) inboxUploadMayHaveArrived(ctx context.Context, accessToken, publishID string, videoSize int64) bool {
	response, err := t.publishStatus(ctx, accessToken, publishID)
	if err != nil {
		return true
	}
	switch response.Data.Status {
	case platformStatusFailed:
		return false
	case "PROCESSING_UPLOAD":
		return response.Data.UploadedBytes >= videoSize
	default:
		return true
	}
}

// uploadTikTokChunk uploads one video byte range and retries transient 429,
// 5xx, and transport failures using a fresh reader and identical Content-Range.
// It never retries non-429 4xx responses or re-initializes the upload.
// answerLost reports that TikTok may have taken the range in one of the failed
// attempts. A later refusal does not undo that: TikTok also refuses a range it
// already has. It stays false when this worker may no longer act.
func uploadTikTokChunk(ctx context.Context, target uploadTarget, openChunk func() (io.ReadCloser, error), chunkSize int64, headers map[string]string, req UploadMediaRequest) (answerLost bool, err error) {
	for attempt := range tiktokChunkUploadMaxAttempts {
		if err := checkUploadWrite(ctx, req); err != nil {
			return false, err
		}
		reader, openErr := openChunk()
		if openErr != nil {
			return answerLost, fmt.Errorf("opening tiktok upload chunk: %w", openErr)
		}
		body := &mediaBody{ReadCloser: reader, size: chunkSize}
		_, err = doUploadTargetRequest(ctx, http.MethodPut, target, body, headers)
		_ = body.Close()
		if err == nil {
			return false, nil
		}
		if ctx.Err() != nil {
			return false, err
		}
		for _, cause := range []error{errTikTokVideoExceedsDeclaredSize, errTikTokVideoEndsEarly} {
			if errors.Is(err, cause) {
				return answerLost, cause
			}
		}
		answerLost = answerLost || !ErrorProvesRefusal(err)
		if !isRetryableTikTokChunkError(ctx, err) || attempt == tiktokChunkUploadMaxAttempts-1 {
			return answerLost, err
		}
		delay := tiktokChunkRetryWait(err, attempt)
		// Hand long cooldowns back to the durable job instead of retrying early.
		if delay > tiktokChunkMaxRetryAfter {
			return answerLost, err
		}
		if delay > 0 {
			timer := time.NewTimer(delay)
			select {
			case <-ctx.Done():
				timer.Stop()
				return false, ctx.Err()
			case <-timer.C:
			}
		}
	}
	return answerLost, err
}

func isRetryableTikTokChunkError(ctx context.Context, err error) bool {
	if ctx.Err() != nil {
		return false
	}
	var providerErr *HTTPError
	if errors.As(err, &providerErr) {
		return providerErr.StatusCode == http.StatusTooManyRequests || providerErr.StatusCode >= http.StatusInternalServerError
	}
	return !isResponseTooLarge(err)
}

func tiktokChunkRetryWait(err error, attempt int) time.Duration {
	var providerErr *HTTPError
	if errors.As(err, &providerErr) && providerErr.RetryAfter > 0 {
		return providerErr.RetryAfter
	}
	if tiktokChunkRetryDelay <= 0 {
		return 0
	}
	delay := tiktokChunkRetryDelay * time.Duration(1<<attempt)
	if delay > tiktokChunkMaxRetryAfter {
		return tiktokChunkMaxRetryAfter
	}
	return delay
}

// tiktokUploadChunks splits a FILE_UPLOAD the way TikTok's Media Transfer
// Guide requires: total_chunk_count is video_size / chunk_size rounded down,
// the final chunk carries the trailing bytes, and a video over the chunk
// limit goes in several chunks. Spreading the bytes evenly over the fewest
// chunks keeps every chunk within the limit and the remainder smaller than
// the chunk count, so it never forms a chunk of its own.
func tiktokUploadChunks(videoSize int64) (chunkSize, totalChunks int64) {
	totalChunks = (videoSize + tiktokMaxChunkSize - 1) / tiktokMaxChunkSize
	return videoSize / totalChunks, totalChunks
}

func (t *TikTokAdapter) initInboxVideoUpload(ctx context.Context, accessToken string, payload map[string]any) (string, string, error) {
	respBody, err := DoJSON(ctx, http.MethodPost, tiktokVideoInboxInitURL, payload, map[string]string{
		headerAuthorization: bearerPrefix + accessToken,
	})
	if err != nil {
		return "", "", fmt.Errorf("tiktok inbox video init: %w", err)
	}
	var initResp struct {
		Data struct {
			PublishID string `json:"publish_id"`
			UploadURL string `json:"upload_url"`
		} `json:"data"`
		Error tiktokAPIError `json:"error"`
	}
	if err := json.Unmarshal(respBody, &initResp); err != nil {
		return "", "", fmt.Errorf("decoding tiktok inbox video init: %w", err)
	}
	if err := initResp.Error.err("tiktok inbox video init"); err != nil {
		return "", "", err
	}
	if initResp.Data.PublishID == "" {
		return "", "", fmt.Errorf("tiktok inbox video init: missing publish_id")
	}
	return initResp.Data.PublishID, initResp.Data.UploadURL, nil
}

func (t *TikTokAdapter) publishPhotoPost(ctx context.Context, accessToken string, req *PublishRequest) (string, error) {
	postingMethod, title, description, err := validateTikTokPhotoPost(req)
	if err != nil {
		return "", err
	}
	postInfo := map[string]any{
		"title":       title,
		"description": description,
	}
	payload := map[string]any{
		"post_info": postInfo,
		"source_info": map[string]any{
			"source":       "PULL_FROM_URL",
			"photo_images": req.PlatformMediaIDs,
		},
		"post_mode":  "DIRECT_POST",
		"media_type": "PHOTO",
	}
	if coverIndex := settingInt(req.Settings, "cover_index"); coverIndex >= 0 {
		payload["source_info"].(map[string]any)["photo_cover_index"] = coverIndex
	}
	if postingMethod == "UPLOAD" {
		payload["post_mode"] = "MEDIA_UPLOAD"
	} else {
		privacyLevel, err := t.privacyLevel(ctx, accessToken, req.Settings)
		if err != nil {
			return "", err
		}
		postInfo["privacy_level"] = privacyLevel
		postInfo["disable_comment"] = !settingBool(req.Settings, "comment")
		postInfo["auto_add_music"] = settingBool(req.Settings, "auto_add_music")
		postInfo["brand_content_toggle"] = settingBool(req.Settings, "brand_content_toggle")
		postInfo["brand_organic_toggle"] = settingBool(req.Settings, "brand_organic_toggle")
	}
	if err := req.BeginWrite(tiktokSubmission("")); err != nil {
		return "", err
	}
	respBody, err := DoJSON(ctx, "POST", tiktokContentInitURL, payload, map[string]string{
		headerAuthorization: bearerPrefix + accessToken,
	})
	if err != nil {
		return "", fmt.Errorf("tiktok photo init: %w", err)
	}
	var initResp struct {
		Data struct {
			PublishID string `json:"publish_id"`
		} `json:"data"`
		Error tiktokAPIError `json:"error"`
	}
	if err := json.Unmarshal(respBody, &initResp); err != nil {
		return "", fmt.Errorf("decoding tiktok photo init: %w", err)
	}
	if err := initResp.Error.err("tiktok photo init"); err != nil {
		return "", err
	}
	if initResp.Data.PublishID == "" {
		return "", fmt.Errorf("tiktok photo init: missing publish_id")
	}
	return initResp.Data.PublishID, nil
}

func validateTikTokPhotoPost(req *PublishRequest) (postingMethod, title, description string, err error) {
	if len(req.PlatformMediaIDs) < 1 || len(req.PlatformMediaIDs) > 35 {
		return "", "", "", fmt.Errorf("tiktok photo posts require 1-35 images")
	}
	if !allTikTokPhotoImages(req.Media) {
		return "", "", "", fmt.Errorf("tiktok photo posts support JPEG or WebP images only")
	}
	if err := validateTikTokMedia(req.Media); err != nil {
		return "", "", "", err
	}
	postingMethod, err = tiktokPostingMethod(req.Settings)
	if err != nil {
		return "", "", "", err
	}
	title = settingString(req.Settings, "photo_title")
	description = strings.TrimSpace(req.Content)
	if providerlimits.UTF16Length(title) > providerlimits.TikTokPhotoTitleMaxUTF16 {
		return "", "", "", fmt.Errorf("tiktok photo titles support at most %d UTF-16 code units", providerlimits.TikTokPhotoTitleMaxUTF16)
	}
	if providerlimits.UTF16Length(description) > providerlimits.TikTokPhotoDescriptionMaxUTF16 {
		return "", "", "", fmt.Errorf("tiktok photo descriptions support at most %d UTF-16 code units", providerlimits.TikTokPhotoDescriptionMaxUTF16)
	}
	return postingMethod, title, description, nil
}

func (t *TikTokAdapter) ReconcilePublish(ctx context.Context, accessToken, accountID, reference string) (PublishResult, error) {
	return t.ReconcilePublishRequest(ctx, accessToken, accountID, nil, reference)
}

func (t *TikTokAdapter) ReconcilePublishRequest(ctx context.Context, accessToken, _ string, req *PublishRequest, reference string) (PublishResult, error) {
	reference = strings.TrimSpace(reference)
	if reference == "" {
		return UnreadableCheckpointResult(errors.New("tiktok publish reconciliation requires a publish id"))
	}
	id, err := t.waitForPublishID(ctx, accessToken, reference, req)
	var pending *tiktokPendingError
	if errors.As(err, &pending) {
		return pending.result, nil
	}
	if err != nil {
		result := pendingTikTokResult(reference, "processing")
		var providerErr *HTTPError
		if errors.As(err, &providerErr) && strings.HasPrefix(providerErr.Code, "tiktok_publish_failed:") {
			result.ProviderState = "failed"
			return ReportedFailureResult(result), err
		}
		return result, NotAboutWrite(err)
	}
	result := AcceptedPublishResult(id)
	result.ProviderState = "complete"
	result.ProviderReference = reference
	return result, nil
}

type tiktokPendingError struct{ result PublishResult }

func (e *tiktokPendingError) Error() string {
	return "TikTok publication awaits " + e.result.ProviderState
}

// pendingTikTokResult asks for a check in a minute. Authors usually finish an
// inbox post right after the notification; providerwrite spaces the checks out
// for the ones that take hours or days.
func pendingTikTokResult(reference, state string) PublishResult {
	return PublishResult{SubmissionState: PublishSubmissionPending, ProviderState: state, ProviderReference: reference, RetrySafety: PublishRetryReconcileOnly, ReconcileAfter: time.Minute}
}

func pendingTikTokPublication(req *PublishRequest, reference, state string) (string, error) {
	result := pendingTikTokResult(reference, state)
	if err := req.Checkpoint(result); err != nil {
		return "", err
	}
	return "", &tiktokPendingError{result: result}
}

func (t *TikTokAdapter) privacyLevel(ctx context.Context, accessToken string, settings map[string]interface{}) (string, error) {
	requested := settingString(settings, "privacy_level")
	if requested == "" {
		return "", fmt.Errorf("tiktok creator info: privacy_level must be selected explicitly")
	}
	creatorInfo, err := t.loadCreatorInfo(ctx, accessToken)
	if err != nil {
		return "", err
	}
	for _, option := range creatorInfo.PrivacyLevelOptions {
		if option == requested {
			return requested, nil
		}
	}
	return "", fmt.Errorf("tiktok creator info: privacy level %s is not available for this creator", requested)
}

type tiktokCreatorInfo struct {
	CreatorNickname     string   `json:"creator_nickname"`
	PrivacyLevelOptions []string `json:"privacy_level_options"`
	MaxVideoDurationSec int      `json:"max_video_post_duration_sec"`
	DuetDisabled        bool     `json:"duet_disabled"`
	StitchDisabled      bool     `json:"stitch_disabled"`
	CommentDisabled     bool     `json:"comment_disabled"`
}

func (t *TikTokAdapter) loadCreatorInfo(ctx context.Context, accessToken string) (tiktokCreatorInfo, error) {
	respBody, err := DoJSON(ctx, "POST", tiktokCreatorInfoURL, map[string]any{}, map[string]string{
		headerAuthorization: bearerPrefix + accessToken,
	})
	if err != nil {
		return tiktokCreatorInfo{}, fmt.Errorf("tiktok creator info: %w", err)
	}

	var creatorResp struct {
		Data  tiktokCreatorInfo `json:"data"`
		Error tiktokAPIError    `json:"error"`
	}
	if err := json.Unmarshal(respBody, &creatorResp); err != nil {
		return tiktokCreatorInfo{}, fmt.Errorf("decoding tiktok creator info: %w", err)
	}
	if err := creatorResp.Error.err("tiktok creator info"); err != nil {
		return tiktokCreatorInfo{}, err
	}
	return creatorResp.Data, nil
}

// tiktokPostingMethodSetting is the composer setting that selects Direct Post
// or inbox upload.
const tiktokPostingMethodSetting = "content_posting_method"

// postingMethods lists the composer posting methods this installation's
// TikTok scopes allow, in catalogue order.
func (t *TikTokAdapter) postingMethods() []string {
	methods := make([]string, 0, 2)
	if t.capabilities.DirectPost {
		methods = append(methods, "DIRECT_POST")
	}
	if t.capabilities.InboxUpload {
		methods = append(methods, "UPLOAD")
	}
	return methods
}

// postingModeUnavailableReason explains why the selected posting method
// cannot run on this installation, or returns "" when it can. A missing
// method is left to the explicit posting method check.
func (t *TikTokAdapter) postingModeUnavailableReason(settings map[string]interface{}) string {
	method, err := tiktokPostingMethod(settings)
	if err != nil {
		return ""
	}
	switch {
	case method == "UPLOAD" && !t.capabilities.InboxUpload:
		return "Upload to TikTok inbox is turned off for this OpenPost installation. Choose Direct Post."
	case method == "DIRECT_POST" && !t.capabilities.DirectPost:
		return "Direct Post to TikTok is turned off for this OpenPost installation. Choose Upload to inbox."
	default:
		return ""
	}
}

func (t *TikTokAdapter) AccountCapabilityKeyInput(input AccountCapabilityInput) string {
	mode := "direct"
	if providerlimits.IsTikTokUploadMode(input.Settings) {
		mode = "upload"
	}
	return mode + "|" + strings.Join(t.postingMethods(), ",")
}

func (t *TikTokAdapter) ResolveAccountPublishingCapabilities(ctx context.Context, accessToken string, input AccountCapabilityInput) (AccountCapabilityResult, error) {
	settingOptions := map[string][]string{tiktokPostingMethodSetting: t.postingMethods()}
	if reason := t.postingModeUnavailableReason(input.Settings); reason != "" {
		return AccountCapabilityResult{
			Revision:          "tiktok-posting-mode-v1",
			UnavailableReason: reason,
			SettingOptions:    settingOptions,
		}, nil
	}
	if providerlimits.IsTikTokUploadMode(input.Settings) {
		return AccountCapabilityResult{
			Revision:       "tiktok-upload-v1",
			SettingOptions: settingOptions,
		}, nil
	}
	info, err := t.loadCreatorInfo(ctx, accessToken)
	if reason := tiktokPostingPausedReason(err); reason != "" {
		// TikTok's guidelines require stopping the attempt and asking the
		// creator to try later, rather than reporting a generic failure.
		return AccountCapabilityResult{Revision: "tiktok-creator-info-v2", UnavailableReason: reason, SettingOptions: settingOptions}, nil
	}
	if err != nil {
		return AccountCapabilityResult{}, err
	}
	privacy := make([]DestinationOption, 0, len(info.PrivacyLevelOptions))
	for _, option := range info.PrivacyLevelOptions {
		privacy = append(privacy, DestinationOption{Value: option, Label: tiktokPrivacyLabel(option)})
	}
	return AccountCapabilityResult{
		Revision:  "tiktok-creator-info-v2",
		PostingAs: strings.TrimSpace(info.CreatorNickname),
		Options: map[string][]DestinationOption{
			"tiktok_privacy_levels": privacy,
		},
		CompleteOptionSources: []string{"tiktok_privacy_levels"},
		Constraints: map[string]interface{}{
			"max_video_duration_seconds": info.MaxVideoDurationSec,
		},
		AvailableFeatures: map[string]bool{
			"duet":    !info.DuetDisabled,
			"stitch":  !info.StitchDisabled,
			"comment": !info.CommentDisabled,
		},
		SettingOptions: settingOptions,
	}, nil
}

// tiktokPostingPausedReason recognizes creator_info answers that mean this
// creator cannot post through the API right now.
func tiktokPostingPausedReason(err error) string {
	var providerErr *HTTPError
	if !errors.As(err, &providerErr) {
		return ""
	}
	switch providerErr.Code {
	case "spam_risk_too_many_posts":
		return "This TikTok account reached its daily post limit. Try again after the limit resets."
	case "reached_active_user_cap":
		return "This app reached TikTok’s daily limit on creators. Try again tomorrow."
	case "spam_risk_user_banned_from_posting":
		return "TikTok isn't letting this account post right now. Check the account in the TikTok app, then try again later."
	default:
		return ""
	}
}

// tiktokPrivacyLabel uses the names TikTok shows creators for each
// privacy_level_options value.
func tiktokPrivacyLabel(option string) string {
	switch option {
	case "PUBLIC_TO_EVERYONE":
		return "Everyone"
	case "MUTUAL_FOLLOW_FRIENDS":
		return "Friends"
	case "FOLLOWER_OF_CREATOR":
		return "Followers"
	case "SELF_ONLY":
		return "Only me"
	default:
		label := strings.ReplaceAll(strings.ToLower(option), "_", " ")
		if label == "" {
			return option
		}
		return strings.ToUpper(label[:1]) + label[1:]
	}
}

func allTikTokMediaImages(media []MediaItem) bool {
	if len(media) == 0 {
		return false
	}
	for _, item := range media {
		if !strings.HasPrefix(strings.ToLower(item.MimeType), "image/") {
			return false
		}
	}
	return true
}

func (t *TikTokAdapter) publishStatus(ctx context.Context, accessToken, publishID string) (tiktokPublishStatusResponse, error) {
	var response tiktokPublishStatusResponse
	body, err := DoJSON(ctx, http.MethodPost, tiktokPublishStatusURL, map[string]any{"publish_id": publishID}, map[string]string{headerAuthorization: bearerPrefix + accessToken})
	if err != nil {
		return response, fmt.Errorf("tiktok publish status: %w", err)
	}
	if err := json.Unmarshal(body, &response); err != nil {
		return response, fmt.Errorf("decoding tiktok publish status: %w", err)
	}
	return response, response.Error.err("tiktok publish status")
}

func (t *TikTokAdapter) waitForPublishID(ctx context.Context, accessToken, publishID string, req *PublishRequest) (string, error) {
	response, err := t.publishStatus(ctx, accessToken, publishID)
	if err != nil {
		return "", err
	}
	switch response.Data.Status {
	case "PUBLISH_COMPLETE":
		return t.completedPublishID(publishID, req, response)
	case "SEND_TO_USER_INBOX":
		return pendingTikTokPublication(req, publishID, "inbox_delivered")
	case platformStatusFailed:
		code := firstSafeProviderCode([]any{response.Data.FailReason})
		if code == "" {
			code = "unknown"
		}
		return "", &HTTPError{StatusCode: http.StatusBadRequest, Code: "tiktok_publish_failed:" + code}
	default:
		return pendingTikTokPublication(req, publishID, "processing")
	}
}

// TikTok documents numeric int64 IDs but also returns string IDs. Decode each
// directly, without a floating-point conversion that could change the post ID.
type tiktokPostIDs []string

func (ids *tiktokPostIDs) UnmarshalJSON(data []byte) error {
	var values []json.RawMessage
	if err := json.Unmarshal(data, &values); err != nil {
		return err
	}
	decoded := make(tiktokPostIDs, 0, len(values))
	for _, value := range values {
		var id string
		if len(value) > 0 && value[0] == '"' {
			if err := json.Unmarshal(value, &id); err != nil {
				return err
			}
		} else {
			if string(value) == "null" {
				return fmt.Errorf("tiktok public post ID cannot be null")
			}
			var number int64
			if err := json.Unmarshal(value, &number); err != nil {
				return err
			}
			id = strconv.FormatInt(number, 10)
		}
		decoded = append(decoded, id)
	}
	*ids = decoded
	return nil
}

type tiktokPublishStatusResponse struct {
	Data struct {
		Status                   string        `json:"status"`
		PubliclyAvailablePostID  tiktokPostIDs `json:"publicly_available_post_id"`
		PublicalyAvailablePostID tiktokPostIDs `json:"publicaly_available_post_id"` //nolint:misspell
		FailReason               string        `json:"fail_reason"`
		UploadedBytes            int64         `json:"uploaded_bytes"`
	} `json:"data"`
	Error tiktokAPIError `json:"error"`
}

// Public identities must come from TikTok's publish-status receipt. Captions
// and nearby timestamps cannot prove which public post belongs to this upload.
func (t *TikTokAdapter) completedPublishID(publishID string, req *PublishRequest, statusResp tiktokPublishStatusResponse) (string, error) {
	if ids := firstNonEmptyStringSlice(statusResp.Data.PubliclyAvailablePostID, statusResp.Data.PublicalyAvailablePostID); len(ids) > 0 {
		return ids[0], nil
	}
	if req != nil && settingString(req.Settings, "privacy_level") == "SELF_ONLY" {
		return publishID, nil
	}
	return pendingTikTokPublication(req, publishID, "published_unresolved")
}

func validateTikTokMedia(media []MediaItem) error {
	if len(media) == 0 {
		return errors.New("tiktok publishing requires media")
	}
	if len(media) == 1 && isVideoMime(media[0].MimeType) {
		if isTikTokVideoMime(media[0].MimeType) {
			return nil
		}
		return errors.New("tiktok video publishing supports MP4, MOV, or WebM video")
	}
	if allTikTokMediaImages(media) {
		if len(media) > 35 {
			return errors.New("tiktok photo posts support 1-35 images")
		}
		for _, item := range media {
			if !isTikTokPhotoMime(item.MimeType) {
				return errors.New("tiktok photo posts support JPEG or WebP images only")
			}
			if item.Width > 0 && item.Height > 0 && min(item.Width, item.Height) > providerlimits.TikTokPhotoMaxShortSidePixels {
				return fmt.Errorf("tiktok photo posts support at most %d pixels on the shorter side; this image is %dx%d", providerlimits.TikTokPhotoMaxShortSidePixels, item.Width, item.Height)
			}
		}
		return nil
	}
	if !isVideoMime(media[0].MimeType) {
		return errors.New("tiktok publishing supports one video or an image photo post")
	}
	return errors.New("tiktok publishing supports one MP4, MOV, or WebM video, or 1-35 JPEG or WebP images")
}

func allTikTokPhotoImages(media []MediaItem) bool {
	if len(media) == 0 {
		return false
	}
	for _, item := range media {
		if !isTikTokPhotoMime(item.MimeType) {
			return false
		}
	}
	return true
}

func isTikTokPhotoMime(mimeType string) bool {
	switch strings.ToLower(strings.TrimSpace(mimeType)) {
	case "image/jpeg", "image/webp":
		return true
	default:
		return false
	}
}

func isTikTokVideoMime(mimeType string) bool {
	switch strings.ToLower(strings.TrimSpace(mimeType)) {
	case videoTypeMP4, "video/quicktime", "video/webm":
		return true
	default:
		return false
	}
}

// TikTok OAuth scope names. The Login Kit identity scope and the Content
// Posting scopes are required for publishing; the Display API scopes are
// optional and degrade gracefully when the TikTok app lacks approval.
const (
	tiktokScopeUserInfoBasic   = "user.info.basic"
	tiktokScopeUserInfoProfile = "user.info.profile"
	tiktokScopeUserInfoStats   = "user.info.stats"
	tiktokScopeVideoList       = "video.list"
	tiktokScopeVideoPublish    = "video.publish"
	tiktokScopeVideoUpload     = "video.upload"
)

// TikTokScopeCapabilities selects which TikTok capability families an
// installation authorizes. Publishing needs the identity scope plus the
// Content Posting scope of every enabled posting mode; the Display API
// families (profile enrichment, analytics, discovery) are optional. Apps
// without Display API approval use the minimal publishing set to connect
// and publish.
type TikTokScopeCapabilities struct {
	DirectPost  bool
	InboxUpload bool
	Profile     bool
	Analytics   bool
	Discovery   bool
}

// TikTokDefaultScopeCapabilities enables every TikTok capability family. It
// preserves the historical authorization request for installations whose
// TikTok app already holds Display API approval.
func TikTokDefaultScopeCapabilities() TikTokScopeCapabilities {
	return TikTokScopeCapabilities{
		DirectPost:  true,
		InboxUpload: true,
		Profile:     true,
		Analytics:   true,
		Discovery:   true,
	}
}

// WithoutDisplayAPI clears the Display API families while keeping
// publishing intact, for TikTok apps without Display API approval.
func (c TikTokScopeCapabilities) WithoutDisplayAPI() TikTokScopeCapabilities {
	c.Profile = false
	c.Analytics = false
	c.Discovery = false
	return c
}

// Scopes builds the deterministic OAuth scope list for the capability set.
func (c TikTokScopeCapabilities) Scopes() []string {
	scopes := []string{tiktokScopeUserInfoBasic}
	if c.Profile {
		scopes = append(scopes, tiktokScopeUserInfoProfile)
	}
	if c.Analytics {
		scopes = append(scopes, tiktokScopeUserInfoStats)
	}
	if c.Analytics || c.Discovery {
		scopes = append(scopes, tiktokScopeVideoList)
	}
	if c.DirectPost {
		scopes = append(scopes, tiktokScopeVideoPublish)
	}
	if c.InboxUpload {
		scopes = append(scopes, tiktokScopeVideoUpload)
	}
	return scopes
}

type tiktokAPIError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	LogID   string `json:"log_id"`
}

func (e tiktokAPIError) err(label string) error {
	if e.Code == "" || e.Code == "ok" {
		return nil
	}
	status := http.StatusBadRequest
	switch e.Code {
	case "server_error", "temporarily_unavailable", "internal_error":
		status = http.StatusServiceUnavailable
	case "rate_limit_exceeded":
		status = http.StatusTooManyRequests
	case "invalid_grant", "access_token_invalid", "invalid_token":
		status = http.StatusUnauthorized
	case "scope_not_authorized", "scope_permission_missed", "invalid_client":
		status = http.StatusForbidden
	}
	code := firstSafeProviderCode([]any{e.Code})
	if code == "" {
		code = "tiktok_error"
	}
	return fmt.Errorf("%s: %w", label, &HTTPError{StatusCode: status, Code: code, TraceID: firstSafeProviderCode([]any{e.LogID})})
}

// tiktokCapabilityStateDisplayProfile marks a connected account whose TikTok
// grant lacks the Display API profile scope. The username stays empty while
// connect, publish, and preflight continue on the Login Kit identity scope.
const tiktokCapabilityStateDisplayProfile = "tiktok_display_profile"

// isTikTokScopeDeniedCode reports the TikTok Content Posting API codes for a
// missing grant. A publish-time 401 with these codes is a scope gap, not a
// dead token, and must stay a degradable failure.
func isTikTokScopeDeniedCode(code string) bool {
	switch strings.ToLower(strings.TrimSpace(code)) {
	case "scope_not_authorized", "scope_permission_missed":
		return true
	default:
		return false
	}
}

func tiktokTitle(content string) string {
	return providerlimits.TruncateUTF16(strings.TrimSpace(content), providerlimits.TikTokCaptionMaxUTF16)
}

func tiktokPostingMethod(settings map[string]interface{}) (string, error) {
	method, ok := providerlimits.TikTokPostingMethod(settings)
	if !ok {
		return "", fmt.Errorf("tiktok publishing requires an explicit posting method")
	}
	return method, nil
}

func truncateRunes(value string, max int) string {
	runes := []rune(value)
	if len(runes) <= max {
		return value
	}
	return string(runes[:max])
}

func firstNonEmptyStringSlice(values ...[]string) []string {
	for _, value := range values {
		if len(value) > 0 {
			return value
		}
	}
	return nil
}
