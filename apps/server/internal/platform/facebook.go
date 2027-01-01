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

	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/textutil"
)

const (
	defaultMetaGraphAPIVersion  = "v25.0"
	facebookOAuthBaseURL        = "https://www.facebook.com"
	facebookGraphBaseURL        = "https://graph.facebook.com"
	metaBusinessManagementScope = "business_management"
	facebookRuploadHost         = "rupload.facebook.com"
	facebookVideoUploadMaxPolls = 60
)

var facebookVideoUploadPollDelay = 5 * time.Second

// ErrNoFacebookPages reports that Meta returned no Page the user can publish to.
var ErrNoFacebookPages = errors.New("facebook account has no manageable pages")

type FacebookAdapter struct {
	clientID        string
	clientSecret    string
	redirectURI     string
	graphVersion    string
	disableInsights bool
}

func NewFacebookAdapter(clientID, clientSecret, redirectURI string) *FacebookAdapter {
	return &FacebookAdapter{
		clientID:     clientID,
		clientSecret: clientSecret,
		redirectURI:  redirectURI,
		graphVersion: metaGraphAPIVersion(),
	}
}

func (f *FacebookAdapter) AuthorizationGrantDescriptor() AuthorizationGrantDescriptor {
	return AuthorizationGrantDescriptor{
		ProjectID:     f.clientID,
		ExecutionMode: "oauth2",
		Evidence:      map[string]string{"protocol": "oauth2", "exchange": "authorization_code", "graph_version": f.graphVersion},
	}
}

func metaGraphAPIVersion() string {
	if version := strings.TrimSpace(os.Getenv("META_GRAPH_API_VERSION")); version != "" {
		return strings.TrimPrefix(version, "/")
	}
	return defaultMetaGraphAPIVersion
}

func (f *FacebookAdapter) graphURL(path string) string {
	return facebookGraphBaseURL + "/" + f.graphVersion + "/" + strings.TrimPrefix(path, "/")
}

func (f *FacebookAdapter) GenerateAuthURL(state string) (string, map[string]string) {
	params := url.Values{}
	params.Set(oauthParamClientID, f.clientID)
	params.Set(oauthParamRedirectURI, f.redirectURI)
	params.Set("response_type", oauthResponseType)
	params.Set("scope", strings.Join(f.facebookScopes(), ","))
	params.Set("state", state)
	params.Set("auth_type", "rerequest")
	return facebookOAuthBaseURL + "/" + f.graphVersion + "/dialog/oauth?" + params.Encode(), nil
}

func (f *FacebookAdapter) ExchangeCode(ctx context.Context, code string, _ map[string]string) (*TokenResult, error) {
	token, err := exchangeMetaAuthCode(ctx, f.graphURL, f.clientID, f.clientSecret, f.redirectURI, "facebook", code)
	if err != nil {
		return nil, err
	}
	scopes, err := fetchMetaGrantedScopes(ctx, f.graphURL, token.AccessToken)
	if err != nil {
		return nil, fmt.Errorf("facebook granted permissions: %w", err)
	}
	return tokenWithGrantedScopes(token, scopes), nil
}

func exchangeMetaAuthCode(ctx context.Context, graphURL func(string) string, clientID, clientSecret, redirectURI, providerName, code string) (*TokenResult, error) {
	token, err := exchangeMetaCode(ctx, graphURL, clientID, clientSecret, redirectURI, providerName, code)
	if err != nil {
		return nil, err
	}
	return exchangeMetaLongLivedToken(ctx, graphURL, clientID, clientSecret, providerName, token.AccessToken)
}

// exchangeMetaCode redeems an authorization code without converting the
// resulting token into a long-lived one.
func exchangeMetaCode(ctx context.Context, graphURL func(string) string, clientID, clientSecret, redirectURI, providerName, code string) (*TokenResult, error) {
	params := url.Values{}
	params.Set(oauthParamClientID, clientID)
	params.Set(oauthParamClientSecret, clientSecret)
	params.Set(oauthParamRedirectURI, redirectURI)
	params.Set(oauthParamCode, code)

	label := providerName + " token exchange"
	respBody, err := doMetaRequest(ctx, http.MethodPost, graphURL("oauth/access_token"), strings.NewReader(params.Encode()), map[string]string{headerContentType: contentTypeForm})
	if err != nil {
		return nil, &OAuthStepError{Step: OAuthStepCodeExchange, Err: fmt.Errorf("%s: %w", label, err)}
	}
	token, err := decodeFacebookToken(label, respBody)
	if err != nil {
		return nil, &OAuthStepError{Step: OAuthStepCodeExchange, Err: err}
	}
	return token, nil
}

func exchangeMetaLongLivedToken(ctx context.Context, graphURL func(string) string, clientID, clientSecret, providerName, accessToken string) (*TokenResult, error) {
	params := url.Values{}
	params.Set(grantType, "fb_exchange_token")
	params.Set(oauthParamClientID, clientID)
	params.Set(oauthParamClientSecret, clientSecret)
	params.Set("fb_exchange_token", accessToken)

	label := providerName + " long-lived token exchange"
	respBody, err := doMetaRequest(ctx, http.MethodPost, graphURL("oauth/access_token"), strings.NewReader(params.Encode()), map[string]string{headerContentType: contentTypeForm})
	if err != nil {
		return nil, &OAuthStepError{Step: OAuthStepLongLivedTokenExchange, Err: fmt.Errorf("%s: %w", label, err)}
	}
	token, err := decodeFacebookToken(label, respBody)
	if err != nil {
		return nil, &OAuthStepError{Step: OAuthStepLongLivedTokenExchange, Err: err}
	}
	return token, nil
}

// metaShortLivedTokenLifetime separates short-lived user tokens, which last
// about an hour, from tokens that already last for days or never expire.
const metaShortLivedTokenLifetime = 24 * time.Hour

func metaTokenIsShortLived(token *TokenResult) bool {
	return token.ExpiresIn > 0 && time.Duration(token.ExpiresIn)*time.Second < metaShortLivedTokenLifetime
}

func decodeFacebookToken(label string, respBody []byte) (*TokenResult, error) {
	var tokenResp struct {
		AccessToken string `json:"access_token"`
		TokenType   string `json:"token_type"`
		ExpiresIn   int    `json:"expires_in"`
		Error       struct {
			Message string `json:"message"`
			Type    string `json:"type"`
			Code    int    `json:"code"`
		} `json:"error"`
	}
	if err := json.Unmarshal(respBody, &tokenResp); err != nil {
		return nil, fmt.Errorf("decoding %s: %w", label, err)
	}
	if tokenResp.Error.Message != "" {
		return nil, fmt.Errorf("%s: %s", label, tokenResp.Error.Message)
	}
	if tokenResp.AccessToken == "" {
		return nil, fmt.Errorf("%s: missing access token", label)
	}
	return &TokenResult{
		AccessToken: tokenResp.AccessToken,
		ExpiresIn:   tokenResp.ExpiresIn,
		TokenType:   textutil.FirstNonEmpty(tokenResp.TokenType, tokenTypeBearer),
	}, nil
}

func tokenWithGrantedScopes(token *TokenResult, scopes []string) *TokenResult {
	if token == nil {
		return nil
	}
	if token.Extra == nil {
		token.Extra = map[string]string{}
	}
	token.Extra["scope"] = strings.Join(scopes, " ")
	return token
}

func fetchMetaGrantedScopes(ctx context.Context, graphURL func(string) string, accessToken string) ([]string, error) {
	endpoint := graphURL("me/permissions") + "?" + url.Values{
		oauthParamAccessToken: {accessToken},
	}.Encode()
	body, err := doMetaRequest(ctx, http.MethodGet, endpoint, nil, nil)
	if err != nil {
		return nil, err
	}
	var response struct {
		Data []struct {
			Permission string `json:"permission"`
			Status     string `json:"status"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &response); err != nil {
		return nil, fmt.Errorf("decoding granted permissions: %w", err)
	}
	scopes := make([]string, 0, len(response.Data))
	for _, permission := range response.Data {
		if permission.Status == "granted" && permission.Permission != "" {
			scopes = append(scopes, permission.Permission)
		}
	}
	return scopes, nil
}

func (f *FacebookAdapter) RefreshCapability() RefreshCapability {
	return RefreshCapability{}
}

func (f *FacebookAdapter) RefreshToken(_ context.Context, _ RefreshTokenInput) (*TokenResult, error) {
	return nil, fmt.Errorf("facebook page tokens do not support OpenPost refresh yet")
}

func (f *FacebookAdapter) GetProfile(ctx context.Context, accessToken string) (*UserProfile, error) {
	respBody, err := doMetaRequest(ctx, http.MethodGet, f.graphURL("me?fields=id,name&access_token="+url.QueryEscape(accessToken)), nil, nil)
	if err != nil {
		return nil, fmt.Errorf("facebook profile: %w", err)
	}

	var profile struct {
		ID    string `json:"id"`
		Name  string `json:"name"`
		Error struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(respBody, &profile); err != nil {
		return nil, fmt.Errorf("decoding facebook profile: %w", err)
	}
	if profile.Error.Message != "" {
		return nil, fmt.Errorf("facebook profile: %s", profile.Error.Message)
	}
	if profile.ID == "" {
		return nil, fmt.Errorf("facebook profile: missing id")
	}

	return &UserProfile{
		ID:          profile.ID,
		Username:    profile.Name,
		DisplayName: profile.Name,
	}, nil
}

func (f *FacebookAdapter) RefreshAccountMetadata(ctx context.Context, accessToken string, _ AccountMetadataRequest) (*UserProfile, error) {
	endpoint := f.graphURL("me?fields=id,name,username,picture.type(square)&access_token=" + url.QueryEscape(accessToken))
	respBody, err := doMetaRequest(ctx, http.MethodGet, endpoint, nil, nil)
	if err != nil {
		return nil, fmt.Errorf("facebook page profile: %w", err)
	}
	var page facebookPage
	if err := json.Unmarshal(respBody, &page); err != nil {
		return nil, fmt.Errorf("decoding facebook page profile: %w", err)
	}
	if strings.TrimSpace(page.ID) == "" {
		return nil, fmt.Errorf("facebook page profile returned no id")
	}
	return &UserProfile{
		ID: page.ID, Username: textutil.FirstNonEmpty(page.Username, page.Name),
		DisplayName: page.Name, AvatarURL: page.Picture.Data.URL,
	}, nil
}

func (f *FacebookAdapter) ListAccountSelections(ctx context.Context, token *TokenResult) ([]AccountSelectionOption, error) {
	pages, err := f.listPages(ctx, token)
	if err != nil {
		return nil, err
	}
	options := make([]AccountSelectionOption, 0, len(pages))
	for _, page := range pages {
		options = append(options, AccountSelectionOption{
			ID:          page.ID,
			Username:    textutil.FirstNonEmpty(page.Username, page.Name),
			DisplayName: page.Name,
			AvatarURL:   page.Picture.Data.URL,
			Kind:        "page",
			Extra: map[string]string{
				"page_id": page.ID,
			},
		})
	}
	return options, nil
}

func (f *FacebookAdapter) SelectAccount(ctx context.Context, token *TokenResult, selectionID string) (*SelectedAccount, error) {
	pages, err := f.listPages(ctx, token)
	if err != nil {
		return nil, err
	}
	for _, page := range pages {
		if page.ID != selectionID {
			continue
		}
		if page.AccessToken == "" {
			return nil, fmt.Errorf("facebook page %s did not include a page access token", page.ID)
		}
		pageToken := *token
		pageToken.AccessToken = page.AccessToken
		pageToken.RefreshToken = ""
		pageToken.ExpiresIn = 0
		pageToken.Extra = map[string]string{}
		for key, value := range token.Extra {
			pageToken.Extra[key] = value
		}
		pageToken.Extra["page_id"] = page.ID
		pageToken.Extra["page_name"] = page.Name

		return &SelectedAccount{
			AccountID:        page.ID,
			AccountUsername:  textutil.FirstNonEmpty(page.Username, page.Name),
			AccountAvatarURL: page.Picture.Data.URL,
			Token:            &pageToken,
		}, nil
	}
	return nil, fmt.Errorf("facebook page selection %s was not found", selectionID)
}

func (f *FacebookAdapter) listPages(ctx context.Context, token *TokenResult) ([]facebookPage, error) {
	fields := "id,name,username,access_token,picture.type(square)"
	pages, err := listMetaManagedPages(ctx, f.graphURL, token, fields, "facebook")
	if err != nil {
		return nil, fmt.Errorf("facebook pages: %w", err)
	}
	if len(pages) == 0 {
		return nil, ErrNoFacebookPages
	}
	return pages, nil
}

func (f *FacebookAdapter) UploadMedia(_ context.Context, _ string, _ string, _ string, _ io.Reader) (string, error) {
	return "", errors.New("facebook media must be uploaded with the post")
}

func (f *FacebookAdapter) Publish(ctx context.Context, accessToken, pageID string, req *PublishRequest) (PublishResult, error) {
	return f.PublishWithMedia(ctx, accessToken, pageID, req, nil)
}

func (f *FacebookAdapter) PublishWithMedia(ctx context.Context, accessToken, pageID string, req *PublishRequest, uploads []UploadMediaRequest) (PublishResult, error) {
	media, err := facebookPublishMedia(req, uploads)
	if err != nil {
		return PublishResult{}, err
	}
	result, err := executePublishWrite(req, "publish_graph_object", func() (string, error) {
		return f.publish(ctx, accessToken, pageID, req, media)
	})
	var pending *facebookPendingError
	if errors.As(err, &pending) {
		return pending.result, nil
	}
	var failure *facebookPublishFailure
	if errors.As(err, &failure) {
		return failure.result, failure.err
	}
	return result, normalizeMetaPublishError(err)
}

func facebookIsStory(req *PublishRequest) bool {
	return req.Profile == "story" || req.OutputProfile == "facebook.story"
}

func (f *FacebookAdapter) publish(ctx context.Context, accessToken, pageID string, req *PublishRequest, media []facebookMedia) (string, error) {
	if req.ReplyToID != "" {
		return f.publishCommentReply(ctx, accessToken, req.ReplyToID, req.Content)
	}
	switch len(media) {
	case 0:
		return f.publishFeedPost(ctx, accessToken, pageID, req)
	case 1:
		if media[0].video {
			if facebookIsStory(req) || req.OutputProfile == "facebook.reel" || req.Profile == "short_video" {
				return f.publishPhasedVideo(ctx, accessToken, pageID, req, media[0])
			}
			return f.publishVideo(ctx, accessToken, pageID, req, media[0])
		}
		if facebookIsStory(req) {
			return f.publishPhotoStory(ctx, accessToken, pageID, req, media[0])
		}
		return f.uploadPhoto(ctx, accessToken, pageID, req, media[0], 0, true)
	default:
		return f.publishMultiPhoto(ctx, accessToken, pageID, req, media)
	}
}

func (f *FacebookAdapter) publishPhasedVideo(ctx context.Context, accessToken, pageID string, req *PublishRequest, media facebookMedia) (string, error) {
	edge, label, finishValues := facebookVideoFinishRequest(req)
	startResponse, err := DoFormURLEncoded(ctx, http.MethodPost, f.graphURL(pageID+"/"+edge), map[string]string{
		"upload_phase":        "start",
		oauthParamAccessToken: accessToken,
	}, nil)
	if err != nil {
		return "", facebookNotSent(fmt.Errorf("%s upload start: %w", label, err))
	}
	var start struct {
		VideoID   string `json:"video_id"`
		UploadURL string `json:"upload_url"`
	}
	if err := json.Unmarshal(startResponse, &start); err != nil {
		return "", facebookNotSent(fmt.Errorf("decoding %s upload start: %w", label, err))
	}
	if !safeContentID.MatchString(start.VideoID) || strings.Contains(start.VideoID, ":") || start.UploadURL == "" {
		return "", facebookNotSent(fmt.Errorf("%s upload start did not return a video id and upload URL", label))
	}
	if err := validateFacebookUploadURL(start.UploadURL); err != nil {
		return "", facebookNotSent(err)
	}
	if err := req.Checkpoint(pendingFacebookVideo("transfer", start.VideoID)); err != nil {
		return "", err
	}
	uploadResponse, err := doFacebookRupload(ctx, start.UploadURL, accessToken, media)
	if err != nil {
		return "", facebookUploadFailure("transfer", start.VideoID, fmt.Errorf("%s transfer: %w", label, err))
	}
	if err := confirmFacebookTransfer(uploadResponse); err != nil {
		return "", facebookUploadFailure("transfer", start.VideoID, err)
	}
	if err := req.Checkpoint(pendingFacebookVideo("processing", start.VideoID)); err != nil {
		return "", err
	}
	if err := f.waitForFacebookVideoUpload(ctx, accessToken, start.VideoID); err != nil {
		return "", facebookUploadFailure("processing", start.VideoID, fmt.Errorf("%s processing: %w", label, err))
	}
	return f.finishFacebookVideo(ctx, accessToken, pageID, edge, label, start.VideoID, finishValues, req)
}

func confirmFacebookTransfer(uploadResponse []byte) error {
	var uploaded struct {
		Success *bool `json:"success"`
	}
	if err := json.Unmarshal(uploadResponse, &uploaded); err != nil || uploaded.Success == nil {
		return errors.New("missing Facebook video transfer confirmation")
	}
	if !*uploaded.Success {
		return &HTTPError{StatusCode: http.StatusBadRequest, Code: "facebook_video_transfer_rejected"}
	}
	return nil
}

// https://developers.facebook.com/docs/video-api/guides/reels-publishing/
// https://developers.facebook.com/docs/page-stories-api/
func doFacebookRupload(ctx context.Context, uploadURL, accessToken string, media facebookMedia) ([]byte, error) {
	var body io.Reader
	if media.upload != nil {
		body = io.LimitReader(media.upload.Reader, media.upload.Size)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, uploadURL, body)
	if err != nil {
		return nil, fmt.Errorf("creating request: %w", err)
	}
	req.Header.Set(headerAuthorization, "OAuth "+accessToken)
	if media.upload != nil {
		req.ContentLength = media.upload.Size
		req.Header.Set(headerContentType, contentTypeOctet)
		req.Header.Set("offset", "0")
		req.Header.Set("file_size", strconv.FormatInt(media.upload.Size, 10))
	} else {
		req.Header.Set("file_url", media.url)
	}
	return doFacebookUpload(req)
}

func doFacebookUpload(req *http.Request) ([]byte, error) {
	client := mediaHTTPClient(httpClient)
	client.CheckRedirect = func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, sanitizeTransportError(err)
	}
	defer resp.Body.Close()

	respBody, err := readProviderBody(resp)
	if err != nil {
		if isResponseTooLarge(err) {
			return nil, err
		}
		return nil, fmt.Errorf("reading response: %w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		httpErr := NewHTTPError(resp.StatusCode, resp.Header, respBody)
		if isMetaRobotsBlockedMediaError(respBody) {
			if providerErr, ok := httpErr.(*HTTPError); ok {
				providerErr.Code = "meta:media_url_blocked_by_robots"
				return nil, providerErr
			}
		}
		return nil, normalizeMetaPublishError(httpErr)
	}
	return respBody, nil
}

// isMetaRobotsBlockedMediaError inspects bounded rupload JSON diagnostics for
// Meta's FileUrlProcessingError / robots.txt block without retaining response text.
func isMetaRobotsBlockedMediaError(body []byte) bool {
	if len(body) == 0 || len(body) > 256*1024 {
		return false
	}
	var payload struct {
		DebugInfo struct {
			Type    string `json:"type"`
			Message string `json:"message"`
		} `json:"debug_info"`
		Error struct {
			Type    string `json:"type"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if json.Unmarshal(body, &payload) != nil {
		return false
	}
	combined := strings.ToLower(payload.DebugInfo.Type + " " + payload.DebugInfo.Message + " " + payload.Error.Type + " " + payload.Error.Message)
	return strings.Contains(combined, "fileurlprocessingerror") && strings.Contains(combined, "robots.txt")
}

func (f *FacebookAdapter) finishFacebookVideo(ctx context.Context, accessToken, pageID, edge, label, videoID string, finishValues map[string]string, req *PublishRequest) (string, error) {
	if err := req.Checkpoint(pendingFacebookVideo("publishing", videoID)); err != nil {
		// The finish call was not made. The stage that was really saved decides
		// whether a later look may make it, so this result names none.
		unsaved := PublishResult{SubmissionState: PublishSubmissionPending, RetrySafety: PublishRetryReconcileOnly, ReconcileAfter: time.Minute}
		return "", &facebookPublishFailure{result: unsaved, err: err}
	}
	finishValues["upload_phase"] = "finish"
	finishValues["video_id"] = videoID
	finishValues[oauthParamAccessToken] = accessToken
	finishResponse, err := DoFormURLEncoded(ctx, http.MethodPost, f.graphURL(pageID+"/"+edge), finishValues, nil)
	if err != nil {
		return "", facebookFinishFailure(videoID, fmt.Errorf("%s publish: %w", label, err))
	}
	var acknowledgement struct {
		Success *bool `json:"success"`
	}
	if json.Unmarshal(finishResponse, &acknowledgement) == nil && acknowledgement.Success != nil && !*acknowledgement.Success {
		return "", facebookFinishFailure(videoID, &HTTPError{StatusCode: http.StatusBadRequest, Code: "facebook_video_publish_rejected"})
	}
	finishedID, err := facebookPublishedID(label+" publish", finishResponse)
	if err != nil && !strings.Contains(err.Error(), "missing published id") {
		return "", facebookFinishFailure(videoID, err)
	}
	pending := pendingFacebookVideo("publishing", videoID)
	if finishedID != "" && finishedID != videoID {
		pending.ProviderReference += ":" + finishedID
	}
	if err := req.Checkpoint(pending); err != nil {
		return "", &facebookPublishFailure{result: pending, err: err}
	}
	return "", &facebookPendingError{result: pending}
}

func validateFacebookUploadURL(rawURL string) error {
	uploadURL, err := url.Parse(rawURL)
	if err != nil || uploadURL.Scheme != "https" || uploadURL.Hostname() != facebookRuploadHost ||
		uploadURL.Port() != "" || uploadURL.User != nil {
		return fmt.Errorf("facebook returned an invalid upload URL")
	}
	return nil
}

func (f *FacebookAdapter) waitForFacebookVideoUpload(ctx context.Context, accessToken, videoID string) error {
	for attempt := 0; attempt < facebookVideoUploadMaxPolls; attempt++ {
		if attempt > 0 && facebookVideoUploadPollDelay > 0 {
			timer := time.NewTimer(facebookVideoUploadPollDelay)
			select {
			case <-ctx.Done():
				timer.Stop()
				return ctx.Err()
			case <-timer.C:
			}
		}
		query := url.Values{
			"fields":              {"status"},
			oauthParamAccessToken: {accessToken},
		}
		response, err := doMetaRequest(ctx, http.MethodGet, f.graphURL(videoID)+"?"+query.Encode(), nil, nil)
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if isTransientFacebookVideoPollError(err) {
				continue
			}
			return NotAboutWrite(err)
		}
		var statusResponse struct {
			Status facebookVideoStatus `json:"status"`
		}
		if err := json.Unmarshal(response, &statusResponse); err != nil {
			return fmt.Errorf("decoding Facebook video status: %w", err)
		}
		if statusResponse.Status.failed() {
			return &HTTPError{StatusCode: http.StatusBadRequest, Code: facebookVideoProcessingFailed}
		}
		if statusResponse.Status.uploadComplete() {
			return nil
		}
	}
	return fmt.Errorf("facebook timed out while processing the video")
}

type facebookVideoStatus struct {
	VideoStatus     string             `json:"video_status"`
	UploadingPhase  facebookVideoPhase `json:"uploading_phase"`
	ProcessingPhase facebookVideoPhase `json:"processing_phase"`
	PublishingPhase facebookVideoPhase `json:"publishing_phase"`
}

type facebookVideoPhase struct {
	Status string `json:"status"`
	Error  struct {
		Message string `json:"message"`
	} `json:"error"`
}

func facebookVideoFailed(status string) bool {
	switch status {
	case "error", "expired", "failed", "upload_failed", "processing_failed", "publishing_failed", "publish_failed":
		return true
	}
	return false
}

func (phase facebookVideoPhase) complete() bool {
	return phase.Status == "complete" || phase.Status == "completed"
}

func (s facebookVideoStatus) failed() bool {
	for _, phase := range []facebookVideoPhase{s.UploadingPhase, s.ProcessingPhase, s.PublishingPhase} {
		if phase.Error.Message != "" || facebookVideoFailed(phase.Status) {
			return true
		}
	}
	return facebookVideoFailed(s.VideoStatus)
}

// published wins over a failure of any other phase, because the video is live.
func (s facebookVideoStatus) published() bool {
	if s.PublishingPhase.Error.Message != "" || facebookVideoFailed(s.PublishingPhase.Status) {
		return false
	}
	return s.PublishingPhase.complete() || s.VideoStatus == "published" || s.VideoStatus == "publish_complete"
}

func (s facebookVideoStatus) uploadComplete() bool {
	// Finish starts provider processing, so upload readiness cannot wait for it.
	return !s.failed() && (s.UploadingPhase.complete() || s.VideoStatus == "upload_complete" || s.VideoStatus == "upload_completed" || s.VideoStatus == "ready")
}

func isTransientFacebookVideoPollError(err error) bool {
	var transportErr *TransportError
	if errors.As(err, &transportErr) {
		return transportErr.Kind != TransportFailureCanceled
	}
	var providerErr *HTTPError
	return errors.As(err, &providerErr) && (providerErr.StatusCode == http.StatusRequestTimeout ||
		providerErr.StatusCode == http.StatusTooManyRequests || providerErr.StatusCode >= http.StatusInternalServerError)
}

func (f *FacebookAdapter) publishFeedPost(ctx context.Context, accessToken, pageID string, req *PublishRequest) (string, error) {
	linkURL := facebookFeedLink(req)
	publish := func(link string) (string, error) {
		values := map[string]string{
			"message":             strings.TrimSpace(req.Content),
			oauthParamAccessToken: accessToken,
		}
		if link != "" {
			values["link"] = link
		}
		if preset := settingString(req.Settings, "text_format_preset_id"); preset != "" {
			values["text_format_preset_id"] = preset
		}
		respBody, err := DoFormURLEncoded(ctx, http.MethodPost, f.graphURL(pageID+"/feed"), values, nil)
		if err != nil {
			return "", fmt.Errorf("facebook feed publish: %w", err)
		}
		id, err := facebookPublishedID("facebook feed publish", respBody)
		if err != nil {
			return "", err
		}
		return id, nil
	}
	id, err := publish(linkURL)
	if linkURL != "" && isFacebookLinkScrapeFailure(err) && ErrorProvesRefusal(err) {
		// Sending the post again is safe only because Facebook refused it.
		return publish("")
	}
	return id, err
}

// uploadUnpublishedPhoto stores a photo for a later write. The Page does not
// show it, so a failure here leaves the post unsent.
func (f *FacebookAdapter) uploadUnpublishedPhoto(ctx context.Context, accessToken, pageID string, req *PublishRequest, media facebookMedia, index int) (string, error) {
	photoID, err := f.uploadPhoto(ctx, accessToken, pageID, req, media, index, false)
	if err != nil {
		return "", facebookNotSent(err)
	}
	return photoID, nil
}

func (f *FacebookAdapter) uploadPhoto(ctx context.Context, accessToken, pageID string, req *PublishRequest, media facebookMedia, index int, published bool) (string, error) {
	values := map[string]string{
		"published":           strconv.FormatBool(published),
		oauthParamAccessToken: accessToken,
	}
	if published {
		values["caption"] = strings.TrimSpace(req.Content)
	}
	if altText := mediaAltTextAt(req, index); altText != "" {
		values["alt_text_custom"] = altText
	}
	respBody, err := media.post(ctx, f.graphURL(pageID+"/photos"), "url", values)
	if err != nil {
		return "", fmt.Errorf("facebook photo upload: %w", err)
	}
	return facebookPublishedID("facebook photo upload", respBody)
}

func (f *FacebookAdapter) publishVideo(ctx context.Context, accessToken, pageID string, req *PublishRequest, media facebookMedia) (string, error) {
	values := map[string]string{
		"description":         facebookVideoDescription(req),
		oauthParamAccessToken: accessToken,
	}
	if title := facebookVideoTitle(req); title != "" {
		values["title"] = title
	}
	endpoint := f.graphURL(pageID + "/videos")
	if media.upload != nil {
		endpoint = "https://graph-video.facebook.com/" + f.graphVersion + "/" + pageID + "/videos"
	}
	respBody, err := media.post(ctx, endpoint, "file_url", values)
	if err != nil {
		return "", fmt.Errorf("facebook video publish: %w", err)
	}
	// Comments, insights and preferred thumbnails all use the video ID.
	return facebookPublishedObjectID("facebook video publish", respBody, true)
}

// facebookVideoTitle is only the title written for Facebook. req.Title falls
// back to the name the post has inside OpenPost, which nobody meant to publish.
func facebookVideoTitle(req *PublishRequest) string {
	return strings.TrimSpace(settingString(req.Settings, "video_title"))
}

func facebookVideoDescription(req *PublishRequest) string {
	// Caption annotations distinguish an authored empty caption from legacy inheritance.
	if req.Settings["caption_mentions"] != nil {
		if caption, ok := req.Settings["video_description"].(string); ok {
			return strings.TrimSpace(caption)
		}
	}
	return strings.TrimSpace(textutil.FirstNonEmpty(settingString(req.Settings, "video_description"), req.Description, req.Content))
}

func (f *FacebookAdapter) publishMultiPhoto(ctx context.Context, accessToken, pageID string, req *PublishRequest, media []facebookMedia) (string, error) {
	values := map[string]string{
		"message":             strings.TrimSpace(req.Content),
		oauthParamAccessToken: accessToken,
	}
	for index, item := range media {
		photoID, err := f.uploadUnpublishedPhoto(ctx, accessToken, pageID, req, item, index)
		if err != nil {
			return "", err
		}
		values[fmt.Sprintf("attached_media[%d]", index)] = fmt.Sprintf(`{"media_fbid":"%s"}`, photoID)
	}
	respBody, err := DoFormURLEncoded(ctx, http.MethodPost, f.graphURL(pageID+"/feed"), values, nil)
	if err != nil {
		return "", fmt.Errorf("facebook multi-photo publish: %w", err)
	}
	return facebookPublishedID("facebook multi-photo publish", respBody)
}

func (f *FacebookAdapter) publishPhotoStory(ctx context.Context, accessToken, pageID string, req *PublishRequest, media facebookMedia) (string, error) {
	photoID, err := f.uploadUnpublishedPhoto(ctx, accessToken, pageID, req, media, 0)
	if err != nil {
		return "", err
	}
	respBody, err := DoFormURLEncoded(ctx, http.MethodPost, f.graphURL(pageID+"/photo_stories"), map[string]string{
		"photo_id": photoID, oauthParamAccessToken: accessToken,
	}, nil)
	if err != nil {
		return "", fmt.Errorf("facebook story publish: %w", err)
	}
	return facebookPublishedID("facebook story publish", respBody)
}

func (f *FacebookAdapter) publishCommentReply(ctx context.Context, accessToken, objectID, message string) (string, error) {
	values := map[string]string{
		"message":             strings.TrimSpace(message),
		oauthParamAccessToken: accessToken,
	}
	respBody, err := DoFormURLEncoded(ctx, http.MethodPost, f.graphURL(objectID+"/comments"), values, nil)
	if err != nil {
		return "", fmt.Errorf("facebook comment reply: %w", err)
	}
	return facebookPublishedID("facebook comment reply", respBody)
}

type facebookGraphAttachment struct {
	Type   string `json:"type"`
	Title  string `json:"title"`
	URL    string `json:"url"`
	Target struct {
		URL string `json:"url"`
	} `json:"target"`
	Media struct {
		Image struct {
			Src string `json:"src"`
		} `json:"image"`
		Source string `json:"source"`
	} `json:"media"`
}

type facebookGraphComment struct {
	ID          string `json:"id"`
	Message     string `json:"message"`
	CreatedTime string `json:"created_time"`
	IsHidden    bool   `json:"is_hidden"`
	CanHide     bool   `json:"can_hide"`
	CanComment  bool   `json:"can_comment"`
	CanRemove   *bool  `json:"can_remove"`
	From        struct {
		ID      string `json:"id"`
		Name    string `json:"name"`
		Picture struct {
			Data struct {
				URL string `json:"url"`
			} `json:"data"`
		} `json:"picture"`
	} `json:"from"`
	Parent struct {
		ID string `json:"id"`
	} `json:"parent"`
	Attachment facebookGraphAttachment                   `json:"attachment"`
	Comments   metaGraphCollection[facebookGraphComment] `json:"comments"`
}

// facebookCommentAttachments keeps the media a comment carries. Graph returns
// an image under attachment.media.image, while attachment.url is the stable
// photo or video page that outlives the signed CDN image.
func facebookCommentAttachments(item facebookGraphComment) []CommentAttachment {
	attachment := item.Attachment
	image := strings.TrimSpace(attachment.Media.Image.Src)
	permalink := textutil.FirstNonEmpty(attachment.URL, attachment.Target.URL)
	link := textutil.FirstNonEmpty(permalink, image, strings.TrimSpace(attachment.Media.Source))
	if link == "" {
		return nil
	}
	kind := strings.ToLower(strings.TrimSpace(attachment.Type))
	switch kind {
	case "photo":
		kind = "image"
	case "animated_image":
		kind = "video"
	case "", "share":
		kind = "link"
	}
	return []CommentAttachment{{
		Type:      kind,
		URL:       link,
		Name:      strings.TrimSpace(attachment.Title),
		Thumbnail: image,
	}}
}

func facebookCommentFromGraph(item facebookGraphComment, pageID, parentID, conversationID string) Comment {
	if parentID == "" {
		parentID = item.Parent.ID
	}
	authorID := strings.TrimSpace(item.From.ID)
	avatarURL := ""
	if candidate := strings.TrimSpace(item.From.Picture.Data.URL); IsSafeContentURL(candidate) {
		avatarURL = candidate
	}
	canDelete := true
	if item.CanRemove != nil {
		canDelete = *item.CanRemove
	}
	return Comment{
		ID:              item.ID,
		ParentID:        parentID,
		ConversationID:  conversationID,
		AuthorID:        authorID,
		AuthorName:      item.From.Name,
		AuthorAvatarURL: avatarURL,
		Text:            item.Message,
		CreatedAt:       item.CreatedTime,
		Hidden:          item.IsHidden,
		IsOurs:          pageID != "" && authorID == pageID,
		CanReply:        item.CanComment,
		CanHide:         item.CanHide,
		CanDelete:       canDelete,
		Attachments:     facebookCommentAttachments(item),
	}
}

func collectFacebookComments(ctx context.Context, origin string, items []facebookGraphComment, pageID, fallbackParent, conversationID string, budget *metaGraphBudget) ([]Comment, error) {
	comments := make([]Comment, 0, len(items))
	for _, item := range items {
		parentID := item.Parent.ID
		if parentID == "" {
			parentID = fallbackParent
		}
		comments = append(comments, facebookCommentFromGraph(item, pageID, parentID, conversationID))
		replies, err := fetchMetaGraphRemaining(ctx, origin, item.Comments, "facebook replies", budget)
		if err != nil {
			return nil, err
		}
		nested, err := collectFacebookComments(ctx, origin, replies, pageID, item.ID, conversationID, budget)
		if err != nil {
			return nil, err
		}
		comments = append(comments, nested...)
	}
	return comments, nil
}

// Comments can carry their own attachment. The current Comment reference
// omits the field, but Graph still returns it for photo, video, and link
// comments.
const facebookCommentFields = "id,from,message,created_time,is_hidden,can_hide,can_comment,can_remove,attachment"

func (f *FacebookAdapter) ListComments(ctx context.Context, accessToken, pageID string, externalID string) ([]Comment, error) {
	// The comments edge lists top-level comments only. Replies live on each
	// comment's comments edge; nest that expansion two levels so one poll
	// also requests a reply-to-a-reply. Keep reverse_chronological so a busy
	// post still shows its newest comments.
	replyFields := facebookCommentFields + ",parent"
	fields := facebookCommentFields + ",comments.order(reverse_chronological){" + replyFields + ",comments.order(reverse_chronological){" + replyFields + "}}"
	endpoint := f.graphURL(externalID+"/comments") + "?fields=" + url.QueryEscape(fields) + "&order=reverse_chronological&access_token=" + url.QueryEscape(accessToken)
	budget := &metaGraphBudget{}
	items, err := fetchMetaGraphEdge[facebookGraphComment](ctx, endpoint, "facebook comments", budget)
	if err = metaCommentReadError(err); err != nil {
		return nil, err
	}
	comments, err := collectFacebookComments(ctx, endpoint, items, pageID, "", externalID, budget)
	if err = metaCommentReadError(err); err != nil {
		return nil, err
	}
	return mergeCollectedComments(comments), nil
}

func resolveMetaContentURL(
	ctx context.Context,
	graphURL func(string) string,
	accessToken string,
	externalID string,
	field string,
	providerName string,
) (string, error) {
	query := url.Values{
		"fields":              {field},
		oauthParamAccessToken: {accessToken},
	}
	body, err := doMetaRequest(ctx, http.MethodGet, graphURL(externalID)+"?"+query.Encode(), nil, nil)
	if err != nil {
		return "", fmt.Errorf("%s post permalink: %w", providerName, err)
	}
	var response map[string]string
	if err := json.Unmarshal(body, &response); err != nil {
		return "", fmt.Errorf("decoding %s post permalink: %w", providerName, err)
	}
	permalink := strings.TrimSpace(response[field])
	if permalink == "" {
		return "", fmt.Errorf("%s post permalink is missing", providerName)
	}
	return permalink, nil
}

func (f *FacebookAdapter) ResolveContentURL(ctx context.Context, accessToken, _ string, externalID string) (string, error) {
	return resolveMetaContentURL(ctx, f.graphURL, accessToken, externalID, "permalink_url", "facebook")
}

func (f *FacebookAdapter) ReplyToComment(ctx context.Context, accessToken, _ string, commentID, message string) (string, error) {
	return f.publishCommentReply(ctx, accessToken, commentID, message)
}

func (f *FacebookAdapter) HideComment(ctx context.Context, accessToken, _ string, commentID string) error {
	_, err := DoFormURLEncoded(ctx, http.MethodPost, f.graphURL(commentID), map[string]string{
		"is_hidden":           "true",
		oauthParamAccessToken: accessToken,
	}, nil)
	if err != nil {
		return fmt.Errorf("facebook hide comment: %w", err)
	}
	return nil
}

func (f *FacebookAdapter) DeleteComment(ctx context.Context, accessToken, _ string, commentID string) error {
	endpoint := f.graphURL(commentID) + "?access_token=" + url.QueryEscape(accessToken)
	if _, err := doMetaRequest(ctx, http.MethodDelete, endpoint, nil, nil); err != nil {
		return fmt.Errorf("facebook delete comment: %w", err)
	}
	return nil
}

func facebookPublishedID(label string, respBody []byte) (string, error) {
	return facebookPublishedObjectID(label, respBody, false)
}

func facebookPublishedObjectID(label string, respBody []byte, preferVideoID bool) (string, error) {
	var publishResp struct {
		ID     string `json:"id"`
		PostID string `json:"post_id"`
		Error  struct {
			Message string `json:"message"`
			Code    any    `json:"code"`
		} `json:"error"`
	}
	if err := json.Unmarshal(respBody, &publishResp); err != nil {
		return "", fmt.Errorf("decoding %s: %w", label, err)
	}
	id := textutil.FirstNonEmpty(publishResp.PostID, publishResp.ID)
	if preferVideoID {
		id = textutil.FirstNonEmpty(publishResp.ID, publishResp.PostID)
	}
	if id != "" {
		// An id names an object Facebook created, even beside an error.
		return id, nil
	}
	if publishResp.Error.Message != "" || firstSafeProviderCode([]any{publishResp.Error.Code}) != "" {
		// Same embedded-error handling as Instagram: classify the embedded
		// {code, subcode} and never retain the message.
		err := NewHTTPError(http.StatusBadRequest, nil, respBody)
		var providerErr *HTTPError
		if errors.As(err, &providerErr) && providerErr.Code == "" {
			providerErr.Code = "facebook_publish_error"
		}
		return "", normalizeMetaPublishError(err)
	}
	return "", fmt.Errorf("%s: missing published id", label)
}

const facebookInsightsScope = "read_insights"

func (f *FacebookAdapter) facebookScopes() []string {
	scopes := []string{
		metaBusinessManagementScope,
		"pages_show_list",
		"pages_read_engagement",
		"pages_read_user_content",
		"pages_manage_engagement",
		"pages_manage_metadata",
		"pages_manage_posts",
		"pages_messaging",
	}
	if !f.disableInsights {
		scopes = append(scopes, facebookInsightsScope)
	}
	return scopes
}

func pendingFacebookVideo(stage, videoID string) PublishResult {
	return PublishResult{SubmissionState: PublishSubmissionPending, ProviderState: "facebook_video_" + stage, ProviderReference: "fb1:" + stage + ":" + videoID, RetrySafety: PublishRetryReconcileOnly, ReconcileAfter: time.Minute}
}

func (f *FacebookAdapter) ResumePublish(ctx context.Context, token, pageID string, req *PublishRequest, reference string) (PublishResult, error) {
	if req == nil {
		return PublishResult{}, fmt.Errorf("missing Facebook publish request")
	}
	stage, videoID, publishedID, err := parseFacebookVideoCheckpoint(reference)
	if err != nil {
		return UnreadableCheckpointResult(err)
	}
	pending := pendingFacebookVideo(stage, videoID)
	pending.ProviderReference = reference
	body, err := doMetaRequest(ctx, http.MethodGet, f.graphURL(videoID)+"?fields=status&access_token="+url.QueryEscape(token), nil, nil)
	if err != nil {
		// A failed read says nothing about the video.
		return pending, NotAboutWrite(normalizeMetaPublishError(err))
	}
	var response struct {
		Status facebookVideoStatus `json:"status"`
	}
	if err := json.Unmarshal(body, &response); err != nil {
		return pending, err
	}
	status := response.Status
	if status.published() {
		// Reel comments and video insights use the upload's video ID. The
		// finish response may instead identify its associated feed post.
		if !facebookIsStory(req) {
			publishedID = videoID
		}
		result := AcceptedPublishResult(publishedID)
		result.ProviderReference = reference
		return result, nil
	}
	if status.failed() {
		failure := &HTTPError{StatusCode: http.StatusBadRequest, Code: facebookVideoProcessingFailed}
		if stage == "publishing" {
			return ReportedFailureResult(pending), failure
		}
		return NotSentResult(pending), failure
	}
	if stage == "publishing" {
		return pending, nil
	}
	if !status.uploadComplete() {
		return pending, nil
	}
	edge, label, values := facebookVideoFinishRequest(req)
	// finishFacebookVideo reports success as pending confirmation, never as nil,
	// and every failure with its own result.
	_, err = f.finishFacebookVideo(ctx, token, pageID, edge, label, videoID, values, req)
	var waiting *facebookPendingError
	if errors.As(err, &waiting) {
		return waiting.result, nil
	}
	var failure *facebookPublishFailure
	if errors.As(err, &failure) {
		return failure.result, failure.err
	}
	return pendingFacebookVideo("publishing", videoID), err
}

type facebookPendingError struct{ result PublishResult }

func (e *facebookPendingError) Error() string {
	return "Facebook video publication is pending confirmation"
}

const facebookVideoProcessingFailed = "facebook_video_processing_failed"

// facebookPublishFailure carries a classified result out of publish paths that
// return only an id.
type facebookPublishFailure struct {
	result PublishResult
	err    error
}

func (e *facebookPublishFailure) Error() string { return e.err.Error() }
func (e *facebookPublishFailure) Unwrap() error { return e.err }

// facebookNotSent settles a failure before anything could reach the Page.
func facebookNotSent(err error) error {
	return &facebookPublishFailure{result: NotSentResult(PublishResult{}), err: normalizeMetaPublishError(err)}
}

// facebookUploadFailure reports a failure between the start of a video upload
// and its finish call. Nothing is published yet. A refusal or a changed file
// ends the upload, and an unclear answer leaves it to be resumed.
func facebookUploadFailure(stage, videoID string, err error) error {
	failure := &facebookPublishFailure{result: pendingFacebookVideo(stage, videoID), err: normalizeMetaPublishError(err)}
	if ErrorProvesRefusal(failure.err) || errors.Is(err, mediastore.ErrObjectChanged) {
		failure.result = NotSentResult(failure.result)
	}
	return failure
}

// facebookFinishFailure reports a failed finish call, which publishes the
// video. Meta publishes behind some of its rate-limit answers, and the video id
// can still tell, so those wait for a look.
func facebookFinishFailure(videoID string, err error) error {
	failure := &facebookPublishFailure{result: pendingFacebookVideo("publishing", videoID), err: normalizeMetaPublishError(err)}
	var answer *HTTPError
	if ErrorProvesRefusal(failure.err) && errors.As(failure.err, &answer) && !answer.metaRateLimited() {
		failure.result = RefusedResult(failure.result)
	}
	return failure
}

func facebookVideoFinishRequest(req *PublishRequest) (string, string, map[string]string) {
	if facebookIsStory(req) {
		return "video_stories", "facebook story", map[string]string{}
	}
	finishValues := map[string]string{
		"video_state": "PUBLISHED",
		"description": facebookVideoDescription(req),
	}
	if title := facebookVideoTitle(req); title != "" {
		finishValues["title"] = title
	}
	if _, exists := req.Settings["share_to_feed"]; exists {
		finishValues["share_to_feed"] = strconv.FormatBool(settingBool(req.Settings, "share_to_feed"))
	}
	if settingBool(req.Settings, "is_ai_generated") {
		finishValues["is_ai_generated"] = "true"
	}
	return "video_reels", "facebook reel", finishValues
}

func parseFacebookVideoCheckpoint(reference string) (string, string, string, error) {
	parts := strings.Split(reference, ":")
	if (len(parts) != 3 && len(parts) != 4) || parts[0] != "fb1" || !safeContentID.MatchString(parts[2]) {
		return "", "", "", fmt.Errorf("invalid Facebook video checkpoint")
	}
	stage, videoID := parts[1], parts[2]
	publishedID := videoID
	if len(parts) == 4 {
		if !safeContentID.MatchString(parts[3]) {
			return "", "", "", fmt.Errorf("invalid Facebook publication identity")
		}
		publishedID = parts[3]
	}

	switch stage {
	case "transfer", "processing", "publishing":
		return stage, videoID, publishedID, nil
	default:
		return "", "", "", fmt.Errorf("unsupported Facebook video checkpoint")
	}
}
