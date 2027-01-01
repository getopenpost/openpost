package platform

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/openpost/backend/internal/providerlimits"
	"github.com/openpost/backend/internal/textutil"
)

const (
	instagramCheckpointPrefix           = "ig1:"
	instagramCheckpointFinalKind        = "f"
	instagramCheckpointPublishKind      = "p"
	instagramCheckpointCarouselKind     = "c"
	instagramCheckpointChildPostKind    = "d"
	instagramCheckpointParentPostKind   = "a"
	instagramCheckpointStoryKind        = "s"
	instagramCheckpointStoryMakeKind    = "u"
	instagramCheckpointStoryPostKind    = "t"
	instagramFinalProviderState         = "instagram:v1:final_container"
	instagramPublishProviderState       = "instagram:v1:publish_started"
	instagramCarouselProviderState      = "instagram:v1:carousel_children"
	instagramChildPostProviderState     = "instagram:v1:carousel_child_create_started"
	instagramParentPostProviderState    = "instagram:v1:carousel_parent_create_started"
	instagramStoryProviderState         = "instagram:v1:story_sequence"
	instagramStoryMakeProviderState     = "instagram:v1:story_container_create_started"
	instagramStoryPostProviderState     = "instagram:v1:story_publish_started"
	instagramPublishedProviderState     = "instagram:v1:published"
	instagramCheckpointReconcileDelay   = time.Minute
	instagramRateLimitMinReconcileDelay = 15 * time.Minute
	instagramRateLimitMaxReconcileDelay = 60 * time.Minute
	instagramCheckpointMissingValue     = "-"
	instagramUnknownPublishedIDPrefix   = "~"
	instagramCheckpointIDMaxLength      = 48
)

// ErrNoInstagramProfessionalAccount means Meta returned no professional account
// linked to a Facebook Page the connecting user can manage.
var ErrNoInstagramProfessionalAccount = errors.New("instagram has no Page-linked professional account")

type InstagramAdapter struct {
	clientID       string
	clientSecret   string
	redirectURI    string
	graphVersion   string
	instagramLogin bool
	configID       string
}

func NewInstagramAdapter(clientID, clientSecret, redirectURI string) *InstagramAdapter {
	return &InstagramAdapter{
		clientID:     clientID,
		clientSecret: clientSecret,
		redirectURI:  redirectURI,
		graphVersion: metaGraphAPIVersion(),
	}
}

func (i *InstagramAdapter) AuthorizationGrantDescriptor() AuthorizationGrantDescriptor {
	executionMode := "oauth2"
	evidence := map[string]string{
		"protocol":      "oauth2",
		"exchange":      "authorization_code",
		"graph_version": i.graphVersion,
	}
	if i.instagramLogin {
		executionMode = "oauth2:instagram_login"
		evidence["connection_type"] = "instagram_login"
	}
	return AuthorizationGrantDescriptor{
		ProjectID:     i.clientID,
		ExecutionMode: executionMode,
		Evidence:      evidence,
	}
}

func (i *InstagramAdapter) graphURL(path string) string {
	if i.instagramLogin {
		return "https://graph.instagram.com/" + i.graphVersion + "/" + strings.TrimPrefix(path, "/")
	}
	return facebookGraphBaseURL + "/" + i.graphVersion + "/" + strings.TrimPrefix(path, "/")
}

func (i *InstagramAdapter) SearchPublishingOptions(ctx context.Context, accessToken string, input PublishingOptionsInput) (PublishingOptionsPage, error) {
	if i.instagramLogin {
		return PublishingOptionsPage{}, fmt.Errorf("instagram option search requires Facebook Login or Unified Login")
	}
	if input.Source == InstagramProfessionalAccounts {
		return i.discoverProfessionalAccount(ctx, accessToken, input)
	}
	if input.Source != "instagram_locations" {
		return PublishingOptionsPage{}, fmt.Errorf("instagram publishing option source %q is not supported", input.Source)
	}
	search := strings.TrimSpace(input.Search)
	if search == "" {
		return PublishingOptionsPage{}, nil
	}
	query := url.Values{
		"q":                   {search},
		"fields":              {"id,name,location"},
		oauthParamAccessToken: {accessToken},
	}
	if input.Cursor != "" {
		query.Set("after", input.Cursor)
	}
	limit := input.Limit
	if limit <= 0 || limit > 100 {
		limit = 25
	}
	query.Set("limit", strconv.Itoa(limit))
	body, err := doMetaRequest(ctx, http.MethodGet, i.graphURL("pages/search")+"?"+query.Encode(), nil, nil)
	if err != nil {
		return PublishingOptionsPage{}, fmt.Errorf("searching Instagram locations: %w", err)
	}
	var response struct {
		Data []struct {
			ID       string `json:"id"`
			Name     string `json:"name"`
			Location *struct {
				City    string `json:"city"`
				Country string `json:"country"`
			} `json:"location"`
		} `json:"data"`
		Paging struct {
			Cursors struct {
				After string `json:"after"`
			} `json:"cursors"`
		} `json:"paging"`
	}
	if err := json.Unmarshal(body, &response); err != nil {
		return PublishingOptionsPage{}, fmt.Errorf("decoding Instagram locations: %w", err)
	}
	page := PublishingOptionsPage{NextCursor: response.Paging.Cursors.After}
	for _, location := range response.Data {
		if location.Location == nil {
			continue
		}
		detail := strings.Trim(strings.Join([]string{location.Location.City, location.Location.Country}, ", "), ", ")
		label := location.Name
		if detail != "" {
			label += " · " + detail
		}
		page.Options = append(page.Options, DestinationOption{Value: location.ID, Label: label})
	}
	return page, nil
}

func (i *InstagramAdapter) GenerateAuthURL(state string) (string, map[string]string) {
	if i.instagramLogin {
		return i.instagramLoginAuthURL(state), nil
	}
	params := url.Values{}
	params.Set(oauthParamClientID, i.clientID)
	params.Set(oauthParamRedirectURI, i.redirectURI)
	params.Set("response_type", oauthResponseType)
	params.Set("state", state)
	if i.configID != "" {
		// Meta forces newer apps onto Facebook Login for Business
		// configurations: the configuration's config_id replaces the
		// scope list in the dialog, and auth_type has no meaning there.
		// The code exchange stays the shared oauth/access_token endpoint.
		// System-user configurations default to another response type,
		// so Meta only honours response_type=code with the override.
		params.Set("config_id", i.configID)
		params.Set("override_default_response_type", "true")
		return facebookOAuthBaseURL + "/" + i.graphVersion + "/dialog/oauth?" + params.Encode(), nil
	}
	params.Set("scope", strings.Join(instagramScopes(), ","))
	params.Set("auth_type", "rerequest")
	return facebookOAuthBaseURL + "/" + i.graphVersion + "/dialog/oauth?" + params.Encode(), nil
}

func (i *InstagramAdapter) ExchangeCode(ctx context.Context, code string, _ map[string]string) (*TokenResult, error) {
	if i.instagramLogin {
		return i.exchangeInstagramLoginCode(ctx, code)
	}
	token, err := exchangeMetaCode(ctx, i.graphURL, i.clientID, i.clientSecret, i.redirectURI, "instagram", code)
	if err != nil {
		return nil, err
	}
	// A Unified Login configuration can issue a business integration
	// system-user token, which never expires or lasts 60 days. Meta documents
	// fb_exchange_token only for short-lived user tokens and expiring system
	// users, so only those are upgraded.
	if i.configID == "" || metaTokenIsShortLived(token) {
		token, err = exchangeMetaLongLivedToken(ctx, i.graphURL, i.clientID, i.clientSecret, "instagram", token.AccessToken)
		if err != nil {
			return nil, err
		}
	}
	scopes, err := fetchMetaGrantedScopes(ctx, i.graphURL, token.AccessToken)
	if err != nil {
		return nil, fmt.Errorf("instagram granted permissions: %w", err)
	}
	token = tokenWithGrantedScopes(token, scopes)
	if i.configID != "" {
		connectionType, err := i.configuredLoginConnectionType(ctx, token.AccessToken)
		if err != nil {
			return nil, err
		}
		token.Extra["connection_type"] = connectionType
	}
	return token, nil
}

func (i *InstagramAdapter) RefreshCapability() RefreshCapability {
	if i.instagramLogin {
		return RefreshCapability{Supported: true, CredentialSource: RefreshCredentialAccessToken}
	}
	return RefreshCapability{}
}

func (i *InstagramAdapter) RefreshToken(ctx context.Context, input RefreshTokenInput) (*TokenResult, error) {
	if i.instagramLogin {
		return i.refreshInstagramLoginToken(ctx, input)
	}
	return nil, fmt.Errorf("instagram page tokens do not support OpenPost refresh yet")
}

func (i *InstagramAdapter) GetProfile(ctx context.Context, accessToken string) (*UserProfile, error) {
	if i.instagramLogin {
		return i.instagramLoginProfile(ctx, accessToken)
	}
	respBody, err := doMetaRequest(ctx, http.MethodGet, i.graphURL("me?fields=id,name&access_token="+url.QueryEscape(accessToken)), nil, nil)
	if err != nil {
		return nil, fmt.Errorf("instagram facebook profile: %w", err)
	}
	var profile struct {
		ID    string `json:"id"`
		Name  string `json:"name"`
		Error struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(respBody, &profile); err != nil {
		return nil, fmt.Errorf("decoding instagram facebook profile: %w", err)
	}
	if profile.Error.Message != "" {
		return nil, fmt.Errorf("instagram facebook profile: %s", profile.Error.Message)
	}
	return &UserProfile{ID: profile.ID, Username: profile.Name, DisplayName: profile.Name}, nil
}

func (i *InstagramAdapter) RefreshAccountMetadata(ctx context.Context, accessToken string, input AccountMetadataRequest) (*UserProfile, error) {
	if i.instagramLogin {
		profile, err := i.instagramLoginProfile(ctx, accessToken)
		if err == nil && profile.ID != input.AccountID {
			return nil, fmt.Errorf("instagram account identity mismatch")
		}
		return profile, err
	}
	accountID := strings.TrimSpace(input.AccountID)
	if accountID == "" {
		return nil, fmt.Errorf("instagram account id is required")
	}
	endpoint := i.graphURL(url.PathEscape(accountID) + "?fields=id,username,name,profile_picture_url&access_token=" + url.QueryEscape(accessToken))
	respBody, err := doMetaRequest(ctx, http.MethodGet, endpoint, nil, nil)
	if err != nil {
		return nil, fmt.Errorf("instagram profile: %w", err)
	}
	var profile struct {
		ID                string `json:"id"`
		Username          string `json:"username"`
		Name              string `json:"name"`
		ProfilePictureURL string `json:"profile_picture_url"`
	}
	if err := json.Unmarshal(respBody, &profile); err != nil {
		return nil, fmt.Errorf("decoding instagram profile: %w", err)
	}
	if strings.TrimSpace(profile.ID) == "" {
		return nil, fmt.Errorf("instagram profile returned no id")
	}
	return &UserProfile{
		ID: profile.ID, Username: textutil.FirstNonEmpty(profile.Username, profile.Name),
		DisplayName: profile.Name, AvatarURL: profile.ProfilePictureURL,
	}, nil
}

func (i *InstagramAdapter) ListAccountSelections(ctx context.Context, token *TokenResult) ([]AccountSelectionOption, error) {
	if i.usesUnifiedLogin(token) {
		return i.listUnifiedInstagramSelections(ctx, token)
	}

	pages, err := i.listInstagramPages(ctx, token)
	if err != nil {
		return nil, err
	}
	options := make([]AccountSelectionOption, 0, len(pages))
	for _, page := range pages {
		ig := page.InstagramBusinessAccount
		options = append(options, AccountSelectionOption{
			ID:          ig.ID,
			Username:    textutil.FirstNonEmpty(ig.Username, ig.Name, page.Name),
			DisplayName: textutil.FirstNonEmpty(ig.Name, ig.Username, page.Name),
			AvatarURL:   textutil.FirstNonEmpty(ig.ProfilePictureURL, page.Picture.Data.URL),
			Kind:        "Instagram professional",
			Description: textutil.FirstNonEmpty(ig.AccountType, "Business or Creator account"),
			Extra: map[string]string{
				"page_id":      page.ID,
				"account_type": strings.ToLower(ig.AccountType),
			},
		})
	}
	return options, nil
}

func (i *InstagramAdapter) SelectAccount(ctx context.Context, token *TokenResult, selectionID string) (*SelectedAccount, error) {
	if i.usesUnifiedLogin(token) {
		return i.selectUnifiedInstagramAccount(ctx, token, selectionID)
	}

	pages, err := i.listInstagramPages(ctx, token)
	if err != nil {
		return nil, err
	}
	for _, page := range pages {
		ig := page.InstagramBusinessAccount
		if ig.ID != selectionID {
			continue
		}
		if page.AccessToken == "" {
			return nil, fmt.Errorf("instagram page %s did not include a page access token", page.ID)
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
		pageToken.Extra["instagram_business_account_id"] = ig.ID

		return &SelectedAccount{
			AccountID:        ig.ID,
			AccountUsername:  textutil.FirstNonEmpty(ig.Username, ig.Name, page.Name),
			AccountAvatarURL: textutil.FirstNonEmpty(ig.ProfilePictureURL, page.Picture.Data.URL),
			Token:            &pageToken,
			CapabilityState: map[string]string{
				"instagram_account_type": strings.ToLower(textutil.FirstNonEmpty(ig.AccountType, "professional")),
				"facebook_page_id":       page.ID,
			},
		}, nil
	}
	return nil, fmt.Errorf("instagram account selection %s was not found", selectionID)
}

func (i *InstagramAdapter) listInstagramPages(ctx context.Context, token *TokenResult) ([]instagramPage, error) {
	fields := "id,name,username,access_token,picture.type(square),instagram_business_account{id,username,name,profile_picture_url}"
	managedPages, err := listMetaManagedPages(ctx, i.graphURL, token, fields, "instagram")
	if err != nil {
		return nil, fmt.Errorf("instagram accounts: %w", err)
	}
	pages := make([]instagramPage, 0, len(managedPages))
	for _, page := range managedPages {
		if page.InstagramBusinessAccount.ID != "" {
			pages = append(pages, page)
		}
	}
	if len(pages) == 0 {
		return nil, ErrNoInstagramProfessionalAccount
	}
	return pages, nil
}

func (i *InstagramAdapter) UploadMedia(_ context.Context, _ string, _ string, _ string, _ io.Reader) (string, error) {
	return "", fmt.Errorf("instagram uses publicly accessible HTTPS media URLs for the initial adapter")
}

func (i *InstagramAdapter) Publish(ctx context.Context, accessToken, instagramUserID string, req *PublishRequest) (PublishResult, error) {
	result, err := executePublishWrite(req, "publish_media", func() (string, error) {
		return i.publish(ctx, accessToken, instagramUserID, req)
	})
	var outcome *instagramPublishOutcome
	if errors.As(err, &outcome) {
		return outcome.result, outcome.err
	}
	err = normalizeMetaPublishError(err)
	if req.ReplyToID == "" && instagramRefusalIsFinal(err) {
		// media_publish always reports its own outcome above, so this error
		// comes from preparing a container that never reached the account.
		return NotSentResult(result), err
	}
	return result, err
}

// instagramNotSent settles an operation that failed before media_publish.
func instagramNotSent(err error) error {
	var outcome *instagramPublishOutcome
	if errors.As(err, &outcome) {
		return err
	}
	return &instagramPublishOutcome{result: NotSentResult(PublishResult{}), err: normalizeMetaPublishError(err)}
}

// instagramPublishOutcome carries a classified result out of publish paths
// whose write function returns only a media id. A pending checkpoint recorded
// before the provider call otherwise backfills the empty result on failure and
// hides a definite rejection.
type instagramPublishOutcome struct {
	result PublishResult
	err    error
}

func (e *instagramPublishOutcome) Error() string { return e.err.Error() }
func (e *instagramPublishOutcome) Unwrap() error { return e.err }

func (i *InstagramAdapter) publish(ctx context.Context, accessToken, instagramUserID string, req *PublishRequest) (string, error) {
	if err := i.validatePublishSettings(req); err != nil {
		return "", instagramNotSent(err)
	}
	if req.ReplyToID != "" {
		return i.publishCommentReply(ctx, accessToken, req.ReplyToID, req.Content)
	}
	if len(req.PlatformMediaIDs) == 0 || len(req.PlatformMediaIDs) != len(req.Media) {
		return "", instagramNotSent(fmt.Errorf("instagram publishing requires media attachment metadata"))
	}
	for _, mediaURL := range req.PlatformMediaIDs {
		if !strings.HasPrefix(mediaURL, "https://") {
			return "", instagramNotSent(fmt.Errorf("instagram requires a publicly-accessible HTTPS media URL. Set OPENPOST_MEDIA_URL to your public media base URL"))
		}
	}
	if instagramIsStory(req) {
		return i.publishStories(ctx, accessToken, instagramUserID, req)
	}
	if len(req.PlatformMediaIDs) > 1 {
		return i.publishCarousel(ctx, accessToken, instagramUserID, req)
	}

	containerID, err := i.createMediaContainer(ctx, accessToken, instagramUserID, req.Content, req.PlatformMediaIDs[0], isVideoMime(req.Media[0].MimeType), false, req, mediaSettingsAt(req, 0), mediaAltTextAt(req, 0))
	if err != nil {
		return "", instagramNotSent(err)
	}
	if err := checkpointInstagramFinalContainer(req, containerID); err != nil {
		return "", err
	}
	if err := i.waitForFinalContainer(ctx, accessToken, containerID); err != nil {
		return "", err
	}
	return i.publishFinalContainer(ctx, accessToken, instagramUserID, containerID, req)
}

//nolint:gocyclo
func (i *InstagramAdapter) createMediaContainer(ctx context.Context, accessToken, instagramUserID, caption, mediaURL string, video bool, carouselItem bool, req *PublishRequest, mediaSettings map[string]interface{}, altText string) (string, error) {
	if err := validateInstagramRequestSettings(req); err != nil {
		return "", instagramNotSent(err)
	}
	values := map[string]string{
		"caption":             strings.TrimSpace(caption),
		oauthParamAccessToken: accessToken,
	}
	if video {
		values["video_url"] = mediaURL
		switch {
		case instagramIsStory(req):
			values["media_type"] = "STORIES"
		case carouselItem:
			values["media_type"] = "VIDEO"
		case instagramIsReel(req):
			values["media_type"] = "REELS"
		}
	} else {
		values["image_url"] = mediaURL
		if instagramIsStory(req) {
			values["media_type"] = "STORIES"
		}
	}
	if carouselItem {
		values["is_carousel_item"] = "true"
		delete(values, "caption")
	} else if settingBool(req.Settings, "paid_partnership") {
		values["is_paid_partnership"] = "true"
	}
	if !carouselItem && !instagramIsStory(req) && settingBool(req.Settings, "is_ai_generated") {
		values["is_ai_generated"] = "true"
	}
	if collaborators := settingString(req.Settings, "collaborators"); collaborators != "" && !carouselItem && !instagramIsStory(req) && !settingBool(req.Settings, "is_trial_reel") {
		values["collaborators"] = stringListJSON(collaborators)
	}
	if locationID := settingString(req.Settings, "location_id"); locationID != "" && !carouselItem {
		values["location_id"] = locationID
	}
	if settingBool(req.Settings, "is_trial_reel") && !carouselItem {
		graduation := settingString(req.Settings, "graduation_strategy")
		if graduation != "MANUAL" && graduation != "SS_PERFORMANCE" {
			return "", instagramNotSent(fmt.Errorf("instagram trial reels require a valid graduation strategy"))
		}
		trialParams, _ := json.Marshal(map[string]string{"graduation_strategy": graduation})
		values["trial_params"] = string(trialParams)
	}
	if thumb := settingString(req.Settings, "thumbnail_timestamp_ms"); thumb != "" && video && !carouselItem {
		values["thumb_offset"] = thumb
	}
	if coverURL := settingString(req.Settings, "cover_media_id"); strings.HasPrefix(coverURL, "https://") && video && !carouselItem {
		values["cover_url"] = coverURL
	}
	if settingBool(req.Settings, "share_to_feed") && instagramIsReel(req) && !carouselItem {
		values["share_to_feed"] = "true"
	}
	if altText != "" && !video && !instagramIsStory(req) {
		if err := providerlimits.ValidateInstagramAltText(altText); err != nil {
			return "", instagramNotSent(err)
		}
		values["alt_text"] = altText
	}
	if userTags := settingString(mediaSettings, "user_tags"); userTags != "" {
		normalized, err := instagramMediaTags(userTags, "username", 20, !instagramIsStory(req))
		if err != nil {
			return "", instagramNotSent(err)
		}
		values["user_tags"] = normalized
	}
	if productTags := settingString(mediaSettings, "product_tags"); productTags != "" {
		normalized, err := instagramMediaTags(productTags, "product_id", 5, false)
		if err != nil {
			return "", instagramNotSent(err)
		}
		values["product_tags"] = normalized
	}

	id, err := i.postInstagramContainer(ctx, instagramUserID, values, "instagram media container")
	if err != nil {
		i.logRequestFailure("media_create", instagramUserID, err)
	}
	return id, err
}

// 2207032 can interrupt an unpublished container creation or an irreversible
// media_publish. Only the creation endpoint is safe to repeat.
func instagramProcessingFailure(err *HTTPError) bool {
	return err.Subcode == "2207032" || err.Code == "2207032" || err.Code == "meta:2207032"
}

func (i *InstagramAdapter) postInstagramContainer(ctx context.Context, userID string, values map[string]string, label string) (string, error) {
	return retryMetaPropagation(ctx, func() (string, error) {
		body, err := DoFormURLEncoded(ctx, http.MethodPost, i.graphURL(userID+"/media"), values, nil)
		if err != nil {
			return "", fmt.Errorf("%s: %w", label, err)
		}
		return instagramIDFromResponse(label, body)
	}, func(err *HTTPError) bool {
		return instagramProcessingFailure(err) || (err.StatusCode == http.StatusBadRequest && err.Code == "9004" && err.Subcode == "2207052")
	})
}

func instagramMediaTags(raw, valueKey string, maximum int, coordinatesRequired bool) (string, error) {
	var tags []map[string]interface{}
	if err := json.Unmarshal([]byte(raw), &tags); err != nil {
		return "", fmt.Errorf("instagram %s tags must be a JSON array", valueKey)
	}
	if len(tags) > maximum {
		return "", fmt.Errorf("instagram supports at most %d %s tags", maximum, valueKey)
	}
	for _, tag := range tags {
		if strings.TrimSpace(fmt.Sprint(tag[valueKey])) == "" {
			return "", fmt.Errorf("instagram %s tag is missing %s", valueKey, valueKey)
		}
		for _, coordinate := range []string{"x", "y"} {
			rawCoordinate, exists := tag[coordinate]
			if !exists {
				if coordinatesRequired {
					return "", fmt.Errorf("instagram %s tag is missing %s", valueKey, coordinate)
				}
				continue
			}
			coordinateValue, ok := rawCoordinate.(float64)
			if !ok || coordinateValue < 0 || coordinateValue > 1 {
				return "", fmt.Errorf("instagram %s tag %s must be between 0 and 1", valueKey, coordinate)
			}
		}
	}
	encoded, err := json.Marshal(tags)
	if err != nil {
		return "", fmt.Errorf("encoding instagram %s tags: %w", valueKey, err)
	}
	return string(encoded), nil
}

const instagramCarouselMaxItems = providerlimits.InstagramCarouselMaxItems

func (i *InstagramAdapter) publishCarousel(ctx context.Context, accessToken, instagramUserID string, req *PublishRequest) (string, error) {
	if len(req.PlatformMediaIDs) < 2 || len(req.PlatformMediaIDs) > instagramCarouselMaxItems {
		return "", instagramNotSent(fmt.Errorf("instagram carousel requires 2-%d media items", instagramCarouselMaxItems))
	}
	childIDs := make([]string, 0, len(req.PlatformMediaIDs))
	for index, mediaURL := range req.PlatformMediaIDs {
		if err := req.Checkpoint(pendingInstagramCarouselCreateResult(childIDs)); err != nil {
			return "", err
		}
		childID, err := i.createMediaContainer(ctx, accessToken, instagramUserID, "", mediaURL, isVideoMime(req.Media[index].MimeType), true, req, mediaSettingsAt(req, index), mediaAltTextAt(req, index))
		if err != nil {
			return "", err
		}
		childIDs = append(childIDs, childID)
		if err := req.Checkpoint(pendingInstagramCarouselResult(childIDs)); err != nil {
			return "", err
		}
		if err := i.waitForContainer(ctx, accessToken, childID); err != nil {
			return "", err
		}
	}
	if err := req.Checkpoint(pendingInstagramCarouselParentResult(childIDs)); err != nil {
		return "", err
	}
	containerID, err := i.createCarouselContainer(ctx, accessToken, instagramUserID, req, childIDs)
	if err != nil {
		return "", err
	}
	if err := checkpointInstagramFinalContainer(req, containerID); err != nil {
		return "", err
	}
	if err := i.waitForFinalContainer(ctx, accessToken, containerID); err != nil {
		return "", err
	}
	return i.publishFinalContainer(ctx, accessToken, instagramUserID, containerID, req)
}

func (i *InstagramAdapter) publishStories(ctx context.Context, accessToken, instagramUserID string, req *PublishRequest) (string, error) {
	ids := make([]string, 0, len(req.PlatformMediaIDs))
	for index, mediaURL := range req.PlatformMediaIDs {
		pending := pendingInstagramStoryCreateResult(index, ids)
		if err := req.Checkpoint(pending); err != nil {
			return "", err
		}
		containerID, err := i.createMediaContainer(ctx, accessToken, instagramUserID, "", mediaURL, isVideoMime(req.Media[index].MimeType), false, req, mediaSettingsAt(req, index), mediaAltTextAt(req, index))
		if err != nil {
			return "", instagramStoryFailure(pending, err)
		}
		pending = pendingInstagramStoryResult(index, ids, containerID)
		if err := req.Checkpoint(pending); err != nil {
			return "", err
		}
		if err := i.waitForContainer(ctx, accessToken, containerID); err != nil {
			return "", instagramStoryFailure(pending, err)
		}
		pending = pendingInstagramStoryPublishResult(index, ids, containerID)
		if err := req.Checkpoint(pending); err != nil {
			return "", err
		}
		publishedID, err := i.publishMediaContainer(ctx, accessToken, instagramUserID, containerID, req, pendingInstagramStoryResult(index, ids, containerID))
		if err != nil {
			// The publish intent is already saved. Report it, not the earlier
			// reusable-container reference: a resume that finds the container
			// FINISHED publishes it again from ig1:s, but only waits from ig1:t.
			// A confirmed readiness or rate-limit rejection maps back to ig1:s
			// itself.
			return "", instagramStoryFailure(pending, err)
		}
		ids = append(ids, publishedID)
		if index+1 < len(req.PlatformMediaIDs) {
			if err := req.Checkpoint(pendingInstagramStoryResult(index+1, ids, "")); err != nil {
				return "", err
			}
		}
	}
	return strings.Join(ids, ","), nil
}

func instagramStoryFailure(pending PublishResult, err error) error {
	if errors.Is(err, errInstagramContainerPublished) {
		checkpoint, parseErr := parseInstagramPublishCheckpoint(pending.ProviderReference)
		if parseErr == nil && checkpoint.kind == instagramCheckpointStoryKind {
			pending = pendingInstagramStoryPublishResult(checkpoint.currentIndex, checkpoint.references, checkpoint.containerID)
		}
	}
	result, normalized := instagramPendingOrRejected(pending, err)
	return &instagramPublishOutcome{result: result, err: normalized}
}

func (i *InstagramAdapter) createCarouselContainer(ctx context.Context, accessToken, instagramUserID string, req *PublishRequest, childIDs []string) (string, error) {
	if err := validateInstagramRequestSettings(req); err != nil {
		return "", instagramNotSent(err)
	}
	values := map[string]string{
		"media_type":          "CAROUSEL",
		"children":            strings.Join(childIDs, ","),
		"caption":             strings.TrimSpace(req.Content),
		oauthParamAccessToken: accessToken,
	}
	if settingBool(req.Settings, "paid_partnership") {
		values["is_paid_partnership"] = "true"
	}
	if settingBool(req.Settings, "is_ai_generated") {
		values["is_ai_generated"] = "true"
	}
	if collaborators := settingString(req.Settings, "collaborators"); collaborators != "" {
		values["collaborators"] = stringListJSON(collaborators)
	}
	if locationID := settingString(req.Settings, "location_id"); locationID != "" {
		values["location_id"] = locationID
	}
	return i.postInstagramContainer(ctx, instagramUserID, values, "instagram carousel container")
}

func instagramIsStory(req *PublishRequest) bool {
	return req.Profile == "story" || req.OutputProfile == "instagram.story"
}

func instagramIsReel(req *PublishRequest) bool {
	return req.Profile == "short_video" || req.OutputProfile == "instagram.reel"
}

func mediaSettingsAt(req *PublishRequest, index int) map[string]interface{} {
	if index < 0 || index >= len(req.MediaSettings) {
		return nil
	}
	return req.MediaSettings[index]
}

func mediaAltTextAt(req *PublishRequest, index int) string {
	if index < 0 || index >= len(req.MediaAltTexts) {
		return ""
	}
	return req.MediaAltTexts[index]
}

func validateInstagramRequestSettings(req *PublishRequest) error {
	if req == nil {
		return nil
	}
	profile := req.Profile
	if instagramIsStory(req) {
		profile = "story"
	} else if instagramIsReel(req) {
		profile = "short_video"
	}
	for _, violation := range providerlimits.ValidateInstagramSettings(profile, settingBool(req.Settings, "is_trial_reel"), providerlimits.InstagramCollaborators(settingString(req.Settings, "collaborators"))) {
		return errors.New(violation.Message)
	}
	return nil
}

func stringListJSON(raw string) string {
	clean := instagramCollaborators(raw)
	encoded, _ := json.Marshal(clean)
	return string(encoded)
}

func instagramCollaborators(raw string) []string {
	return providerlimits.InstagramCollaborators(raw)
}

func (i *InstagramAdapter) publishCommentReply(ctx context.Context, accessToken, commentID, message string) (string, error) {
	values := map[string]string{
		"message":             strings.TrimSpace(message),
		oauthParamAccessToken: accessToken,
	}
	respBody, err := DoFormURLEncoded(ctx, http.MethodPost, i.graphURL(commentID+"/replies"), values, nil)
	if err != nil {
		return "", fmt.Errorf("instagram comment reply: %w", err)
	}
	return instagramIDFromResponse("instagram comment reply", respBody)
}

type instagramGraphComment struct {
	ID        string `json:"id"`
	Text      string `json:"text"`
	Timestamp string `json:"timestamp"`
	Username  string `json:"username"`
	Hidden    bool   `json:"hidden"`
	ParentID  string `json:"parent_id"`
	From      struct {
		ID       string `json:"id"`
		Username string `json:"username"`
	} `json:"from"`
	Replies metaGraphCollection[instagramGraphComment] `json:"replies"`
}

func instagramCommentFromGraph(item instagramGraphComment, accountID, parentID string) Comment {
	if parentID == "" {
		parentID = item.ParentID
	}
	authorID := strings.TrimSpace(item.From.ID)
	return Comment{
		ID:         item.ID,
		ParentID:   parentID,
		AuthorID:   authorID,
		AuthorName: textutil.FirstNonEmpty(item.Username, item.From.Username),
		Text:       item.Text,
		CreatedAt:  item.Timestamp,
		Hidden:     item.Hidden,
		IsOurs:     accountID != "" && authorID == accountID,
		CanReply:   true,
		CanHide:    true,
		CanDelete:  true,
	}
}

func (i *InstagramAdapter) ListComments(ctx context.Context, accessToken, accountID string, externalID string) ([]Comment, error) {
	const instagramCommentFields = "id,from,text,timestamp,username,hidden"
	// GET /{ig-media-id}/comments returns only top-level comments. Replies
	// are omitted unless the replies field is expanded. Instagram attaches
	// a reply-to-a-reply to the top-level comment, so one expansion is
	// enough to collect the conversation. Request from so the connected
	// professional account's own comments are marked ours, not incoming.
	fields := instagramCommentFields + ",replies{" + instagramCommentFields + ",parent_id}"
	endpoint := i.graphURL(externalID+"/comments") + "?fields=" + url.QueryEscape(fields) + "&access_token=" + url.QueryEscape(accessToken)
	budget := &metaGraphBudget{}
	items, err := fetchMetaGraphEdge[instagramGraphComment](ctx, endpoint, "instagram comments", budget)
	if err = metaCommentReadError(err); err != nil {
		return nil, err
	}

	accountID = strings.TrimSpace(accountID)
	comments := make([]Comment, 0, len(items))
	for _, item := range items {
		comment := instagramCommentFromGraph(item, accountID, "")
		comment.ConversationID = externalID
		comments = append(comments, comment)
		replies, err := fetchMetaGraphRemaining(ctx, endpoint, item.Replies, "instagram replies", budget)
		if err = metaCommentReadError(err); err != nil {
			return nil, err
		}
		for _, reply := range replies {
			parentID := reply.ParentID
			if parentID == "" {
				parentID = item.ID
			}
			replyComment := instagramCommentFromGraph(reply, accountID, parentID)
			replyComment.ConversationID = externalID
			comments = append(comments, replyComment)
		}
	}
	// Merge duplicates first so a reply returned both at top level (with `from`)
	// and inside `replies` (where Meta sometimes omits `from` and `username`)
	// retains ownership and author identity instead of splitting into two rows.
	merged := mergeCollectedComments(comments)
	i.hydrateAnonymousReplyAuthors(ctx, accessToken, accountID, merged, budget)
	return merged, nil
}

// Nested `replies{...}` expansions on Instagram occasionally omit both `from`
// and `username` even when querying the comment node directly returns them.
// Perform a bounded, best-effort lookup on those replies so own replies are
// recognized and real commenters are not shown as anonymous "User" rows.
func (i *InstagramAdapter) hydrateAnonymousReplyAuthors(
	ctx context.Context,
	accessToken, accountID string,
	comments []Comment,
	budget *metaGraphBudget,
) {
	const maxHydrations = 10
	hydrated := 0
	for index := range comments {
		comment := &comments[index]
		if !needsAnonymousReplyHydration(*comment) {
			continue
		}
		if hydrated >= maxHydrations || budget.requests >= metaPageWalkMaxRequests {
			return
		}
		hydrated++
		budget.requests++
		if stop := i.hydrateReplyAuthor(ctx, accessToken, accountID, comment); stop {
			return
		}
	}
}

func needsAnonymousReplyHydration(comment Comment) bool {
	return comment.ParentID != "" && !comment.IsOurs && comment.AuthorID == "" && comment.AuthorName == ""
}

func (i *InstagramAdapter) hydrateReplyAuthor(ctx context.Context, accessToken, accountID string, comment *Comment) bool {
	nodeURL := i.graphURL(url.PathEscape(comment.ID)) + "?fields=id,from,username"
	body, err := doMetaRequest(ctx, http.MethodGet, nodeURL, nil, map[string]string{
		headerAuthorization: bearerPrefix + accessToken,
	})
	if err != nil {
		return isInstagramHydrationStopError(err)
	}
	var detail instagramGraphComment
	if json.Unmarshal(body, &detail) != nil || (detail.ID != "" && detail.ID != comment.ID) {
		return false
	}
	if authorID := strings.TrimSpace(detail.From.ID); authorID != "" {
		comment.AuthorID = authorID
		if accountID != "" && authorID == accountID {
			comment.IsOurs = true
		}
	}
	if name := textutil.FirstNonEmpty(strings.TrimSpace(detail.Username), strings.TrimSpace(detail.From.Username)); name != "" {
		comment.AuthorName = name
	}
	return false
}

func isInstagramHydrationStopError(err error) bool {
	var providerErr *HTTPError
	if !errors.As(err, &providerErr) {
		return false
	}
	return providerErr.StatusCode == http.StatusUnauthorized ||
		providerErr.StatusCode == http.StatusForbidden ||
		providerErr.StatusCode == http.StatusTooManyRequests
}

func (i *InstagramAdapter) ResolveContentURL(ctx context.Context, accessToken, _ string, externalID string) (string, error) {
	return resolveMetaContentURL(ctx, i.graphURL, accessToken, externalID, "permalink", "instagram")
}

func (i *InstagramAdapter) ReplyToComment(ctx context.Context, accessToken, _ string, commentID, message string) (string, error) {
	return i.publishCommentReply(ctx, accessToken, commentID, message)
}

func (i *InstagramAdapter) HideComment(ctx context.Context, accessToken, _ string, commentID string) error {
	_, err := DoFormURLEncoded(ctx, http.MethodPost, i.graphURL(commentID), map[string]string{
		"hide":                "true",
		oauthParamAccessToken: accessToken,
	}, nil)
	if err != nil {
		return fmt.Errorf("instagram hide comment: %w", err)
	}
	return nil
}

func (i *InstagramAdapter) DeleteComment(ctx context.Context, accessToken, _ string, commentID string) error {
	endpoint := i.graphURL(commentID) + "?access_token=" + url.QueryEscape(accessToken)
	if _, err := doMetaRequest(ctx, http.MethodDelete, endpoint, nil, nil); err != nil {
		return fmt.Errorf("instagram delete comment: %w", err)
	}
	return nil
}

var errInstagramContainerPublished = errors.New("instagram container is already published")

func (i *InstagramAdapter) waitForFinalContainer(ctx context.Context, accessToken, containerID string) error {
	err := i.waitForContainer(ctx, accessToken, containerID)
	if errors.Is(err, errInstagramContainerPublished) {
		return &instagramPublishOutcome{result: pendingInstagramPublishResult(containerID), err: err}
	}
	return err
}

func (i *InstagramAdapter) waitForContainer(ctx context.Context, accessToken, containerID string) error {
	const maxAttempts = 6
	for attempt := 1; attempt <= maxAttempts; attempt++ {
		status, detail, err := i.containerStatus(ctx, accessToken, containerID)
		if err != nil {
			return err
		}
		switch status {
		case "FINISHED":
			return nil
		case "PUBLISHED":
			return errInstagramContainerPublished
		case "ERROR", "EXPIRED":
			return classifyInstagramContainerFailure(detail)
		}
		if attempt < maxAttempts {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(10 * time.Second):
			}
		}
	}
	return fmt.Errorf("instagram container processing timed out")
}

func (i *InstagramAdapter) containerStatus(ctx context.Context, accessToken, containerID string) (status, detail string, err error) {
	defer func() {
		if err != nil {
			i.logRequestFailure("container_status", containerID, err)
		}
	}()
	respBody, err := doMetaRequest(ctx, http.MethodGet, i.graphURL(containerID+"?fields=status_code,status&access_token="+url.QueryEscape(accessToken)), nil, nil)
	if err != nil {
		return "", "", NotAboutWrite(fmt.Errorf("instagram container status: %w", err))
	}
	var statusResp struct {
		StatusCode string `json:"status_code"`
		Status     string `json:"status"`
		Error      struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(respBody, &statusResp); err != nil {
		return "", "", fmt.Errorf("decoding instagram container status: %w", err)
	}
	if statusResp.Error.Message != "" {
		// The poll itself was rejected (expired token, missing
		// permissions). The embedded Graph error carries {code, subcode};
		// classify it like a synchronous publish error.
		return "", "", NotAboutWrite(normalizeMetaPublishError(NewHTTPError(http.StatusBadRequest, nil, respBody)))
	}
	return strings.ToUpper(strings.TrimSpace(statusResp.StatusCode)), statusResp.Status, nil
}

// Instagram checkpoint needles from Postiz #2123. The account is behind a
// Meta login check: the token is still valid, so a refresh cannot help and
// every post fails until the user logs in and reconnects. Matching fixed
// needles and emitting a bounded code retains no raw provider text.
func isInstagramCheckpointDetail(detail string) bool {
	return strings.Contains(detail, "You cannot access the app till you log in to") ||
		strings.Contains(detail, "Session key is malformed")
}

// instagramContainerCodeAllowlist holds the numeric codes the async container
// detail text may carry (Postiz #2137/#2152 handleErrors). Only these codes
// are extracted; anything else stays a generic processing failure.
var instagramContainerCodeAllowlist = map[string]struct{}{
	"200": {}, "2207001": {}, "2207005": {}, "2207009": {}, "2207023": {},
	"2207027": {}, "2207042": {}, "2207051": {}, "2207077": {},
	"2207078": {}, "2207082": {}, "2207085": {}, "36001": {}, "36003": {},
}

// classifyInstagramContainerFailure routes an async container ERROR/EXPIRED
// state through the same {code, subcode} classifier as synchronous Graph
// errors. The detail text is never retained: only an allowlisted numeric code
// or a checkpoint code leaves this function.
func classifyInstagramContainerFailure(detail string) error {
	if isInstagramCheckpointDetail(detail) {
		return &HTTPError{StatusCode: http.StatusUnauthorized, Code: "meta:checkpoint:instagram"}
	}
	if strings.Contains(detail, "(#200)") {
		return normalizeMetaPublishError(&HTTPError{StatusCode: http.StatusForbidden, Code: "200"})
	}
	if code := firstAllowlistedCode(detail, instagramContainerCodeAllowlist); code != "" {
		return normalizeMetaPublishError(&HTTPError{StatusCode: http.StatusBadRequest, Code: code})
	}
	return &HTTPError{StatusCode: http.StatusBadRequest, Code: "instagram_processing_error"}
}

// firstAllowlistedCode returns the first 5-7 digit run in text that is a
// member of the allowlist, or "" when there is none.
func firstAllowlistedCode(text string, allowlist map[string]struct{}) string {
	start := -1
	for index, char := range text {
		if char < '0' || char > '9' {
			if start >= 0 {
				if candidate := text[start:index]; len(candidate) >= 5 && len(candidate) <= 7 {
					if _, ok := allowlist[candidate]; ok {
						return candidate
					}
				}
				start = -1
			}
			continue
		}
		if start < 0 {
			start = index
		}
	}
	if start >= 0 {
		if candidate := text[start:]; len(candidate) >= 5 && len(candidate) <= 7 {
			if _, ok := allowlist[candidate]; ok {
				return candidate
			}
		}
	}
	return ""
}

type instagramPublishCheckpoint struct {
	kind         string
	containerID  string
	references   []string
	currentIndex int
	writeTime    time.Time
}

func checkpointInstagramFinalContainer(req *PublishRequest, containerID string) error {
	return req.Checkpoint(pendingInstagramFinalResult(containerID))
}

func pendingInstagramFinalResult(containerID string) PublishResult {
	return pendingInstagramResult(
		instagramFinalProviderState,
		instagramCheckpointPrefix+instagramCheckpointFinalKind+":"+strings.TrimSpace(containerID),
	)
}

func pendingInstagramPublishResult(containerID string) PublishResult {
	return pendingInstagramResult(
		instagramPublishProviderState,
		instagramCheckpointPrefix+instagramCheckpointPublishKind+":"+strings.TrimSpace(containerID),
	)
}

func pendingInstagramCarouselResult(childIDs []string) PublishResult {
	return pendingInstagramCarouselStageResult(instagramCheckpointCarouselKind, instagramCarouselProviderState, childIDs)
}

func pendingInstagramCarouselCreateResult(childIDs []string) PublishResult {
	return pendingInstagramCarouselStageResult(instagramCheckpointChildPostKind, instagramChildPostProviderState, childIDs)
}

func pendingInstagramCarouselParentResult(childIDs []string) PublishResult {
	return pendingInstagramCarouselStageResult(instagramCheckpointParentPostKind, instagramParentPostProviderState, childIDs)
}

func pendingInstagramCarouselStageResult(kind, providerState string, childIDs []string) PublishResult {
	references := strings.Join(childIDs, ",")
	if references == "" {
		references = instagramCheckpointMissingValue
	}
	return pendingInstagramResult(providerState, instagramCheckpointPrefix+kind+":"+references)
}

func pendingInstagramStoryResult(currentIndex int, publishedIDs []string, containerID string) PublishResult {
	return pendingInstagramStoryStageResult(instagramCheckpointStoryKind, instagramStoryProviderState, currentIndex, publishedIDs, containerID)
}

func pendingInstagramStoryCreateResult(currentIndex int, publishedIDs []string) PublishResult {
	return pendingInstagramStoryStageResult(instagramCheckpointStoryMakeKind, instagramStoryMakeProviderState, currentIndex, publishedIDs, "")
}

func pendingInstagramStoryPublishResult(currentIndex int, publishedIDs []string, containerID string) PublishResult {
	return pendingInstagramStoryStageResult(instagramCheckpointStoryPostKind, instagramStoryPostProviderState, currentIndex, publishedIDs, containerID)
}

func pendingInstagramStoryStageResult(kind, providerState string, currentIndex int, publishedIDs []string, containerID string) PublishResult {
	published := strings.Join(publishedIDs, ",")
	if published == "" {
		published = instagramCheckpointMissingValue
	}
	containerID = strings.TrimSpace(containerID)
	if containerID == "" {
		containerID = instagramCheckpointMissingValue
	}
	return pendingInstagramResult(
		providerState,
		fmt.Sprintf("%s%s:%d:%s:%s", instagramCheckpointPrefix, kind, currentIndex, published, containerID),
	)
}

func pendingInstagramResult(providerState, providerReference string) PublishResult {
	return PublishResult{
		SubmissionState:   PublishSubmissionPending,
		ProviderState:     providerState,
		ProviderReference: providerReference,
		RetrySafety:       PublishRetryReconcileOnly,
		ReconcileAfter:    instagramCheckpointReconcileDelay,
	}
}

func parseInstagramPublishCheckpoint(providerReference string) (instagramPublishCheckpoint, error) {
	providerReference = strings.TrimSpace(providerReference)
	if !strings.HasPrefix(providerReference, instagramCheckpointPrefix) {
		return instagramPublishCheckpoint{}, fmt.Errorf("instagram publish reconciliation requires a versioned checkpoint")
	}
	value := strings.TrimPrefix(providerReference, instagramCheckpointPrefix)
	if !strings.Contains(value, ":") {
		if err := validateInstagramCheckpointID(value); err != nil {
			return instagramPublishCheckpoint{}, err
		}
		return instagramPublishCheckpoint{kind: instagramCheckpointFinalKind, containerID: value}, nil
	}
	kind, payload, _ := strings.Cut(value, ":")
	switch kind {
	case instagramCheckpointFinalKind, instagramCheckpointPublishKind:
		var writeTime time.Time
		if id, timestamp, ok := strings.Cut(payload, ":"); ok && kind == instagramCheckpointPublishKind {
			seconds, err := strconv.ParseInt(timestamp, 10, 64)
			if err != nil || seconds <= 0 {
				return instagramPublishCheckpoint{}, errors.New("invalid instagram publish time")
			}
			writeTime = time.Unix(seconds, 0)
			payload = id
		}
		if err := validateInstagramCheckpointID(payload); err != nil {
			return instagramPublishCheckpoint{}, err
		}
		return instagramPublishCheckpoint{kind: kind, containerID: payload, writeTime: writeTime}, nil
	case instagramCheckpointCarouselKind, instagramCheckpointChildPostKind, instagramCheckpointParentPostKind:
		return parseInstagramCarouselCheckpoint(kind, payload)
	case instagramCheckpointStoryKind, instagramCheckpointStoryMakeKind, instagramCheckpointStoryPostKind:
		return parseInstagramStoryCheckpoint(kind, payload)
	default:
		return instagramPublishCheckpoint{}, fmt.Errorf("instagram publish checkpoint version or stage is unsupported")
	}
}

func parseInstagramCarouselCheckpoint(kind, payload string) (instagramPublishCheckpoint, error) {
	var references []string
	var err error
	if payload != instagramCheckpointMissingValue {
		references, err = parseInstagramCheckpointIDs(payload)
	}
	if err != nil || (kind == instagramCheckpointCarouselKind && len(references) == 0) || len(references) > instagramCarouselMaxItems {
		return instagramPublishCheckpoint{}, fmt.Errorf("instagram carousel checkpoint is invalid")
	}
	return instagramPublishCheckpoint{kind: kind, references: references}, nil
}

func parseInstagramStoryCheckpoint(kind, payload string) (instagramPublishCheckpoint, error) {
	parts := strings.Split(payload, ":")
	if len(parts) != 3 {
		return instagramPublishCheckpoint{}, fmt.Errorf("instagram story checkpoint is invalid")
	}
	currentIndex, err := strconv.Atoi(parts[0])
	if err != nil || currentIndex < 0 || currentIndex > 9 {
		return instagramPublishCheckpoint{}, fmt.Errorf("instagram story checkpoint index is invalid")
	}
	references, err := parseOptionalInstagramCheckpointIDs(parts[1])
	if err != nil {
		return instagramPublishCheckpoint{}, fmt.Errorf("instagram story checkpoint media ids are invalid")
	}
	containerID := ""
	if parts[2] != instagramCheckpointMissingValue {
		containerID = parts[2]
		if err := validateInstagramCheckpointID(containerID); err != nil {
			return instagramPublishCheckpoint{}, err
		}
	}
	return instagramPublishCheckpoint{kind: kind, references: references, currentIndex: currentIndex, containerID: containerID}, nil
}

func parseOptionalInstagramCheckpointIDs(value string) ([]string, error) {
	if value == instagramCheckpointMissingValue {
		return nil, nil
	}
	return parseInstagramCheckpointIDs(value)
}

func parseInstagramCheckpointIDs(value string) ([]string, error) {
	values := strings.Split(value, ",")
	for _, candidate := range values {
		if err := validateInstagramCheckpointID(candidate); err != nil {
			return nil, err
		}
	}
	return values, nil
}

func validateInstagramCheckpointID(value string) error {
	rawValue := strings.TrimPrefix(value, instagramUnknownPublishedIDPrefix)
	if rawValue == "" || len(rawValue) > instagramCheckpointIDMaxLength || strings.ContainsAny(rawValue, ":,/?#\r\n\t") || isAllZeroDigits(rawValue) {
		return fmt.Errorf("instagram publish checkpoint contains an invalid provider id")
	}
	return nil
}

// isAllZeroDigits rejects Meta's sentinel {"id":"0"} responses (for example on
// premature carousel parent creation) so they are never checkpointed as valid
// container or media IDs.
func isAllZeroDigits(value string) bool {
	if value == "" {
		return false
	}
	for i := 0; i < len(value); i++ {
		if value[i] != '0' {
			return false
		}
	}
	return true
}

func (i *InstagramAdapter) ResumePublish(ctx context.Context, accessToken, instagramUserID string, req *PublishRequest, providerReference string) (PublishResult, error) {
	if err := i.validatePublishSettings(req); err != nil {
		return PublishResult{}, err
	}
	checkpoint, err := parseInstagramPublishCheckpoint(providerReference)
	if err != nil {
		return UnreadableCheckpointResult(err)
	}
	switch checkpoint.kind {
	case instagramCheckpointFinalKind, instagramCheckpointPublishKind:
		return i.resumeFinalContainer(ctx, accessToken, instagramUserID, req, checkpoint)
	case instagramCheckpointCarouselKind, instagramCheckpointChildPostKind, instagramCheckpointParentPostKind:
		return i.resumeCarousel(ctx, accessToken, instagramUserID, req, checkpoint)
	case instagramCheckpointStoryKind, instagramCheckpointStoryMakeKind, instagramCheckpointStoryPostKind:
		return i.resumeStorySequence(ctx, accessToken, instagramUserID, req, checkpoint)
	default:
		return UnreadableCheckpointResult(fmt.Errorf("instagram publish checkpoint stage is unsupported"))
	}
}

func (i *InstagramAdapter) resumeFinalContainer(ctx context.Context, accessToken, instagramUserID string, req *PublishRequest, checkpoint instagramPublishCheckpoint) (PublishResult, error) {
	pending := pendingInstagramFinalResult(checkpoint.containerID)
	if checkpoint.kind == instagramCheckpointPublishKind {
		pending = pendingInstagramPublishResult(checkpoint.containerID)
		if !checkpoint.writeTime.IsZero() {
			pending.ProviderReference += ":" + strconv.FormatInt(checkpoint.writeTime.Unix(), 10)
		}
	}
	status, detail, err := i.containerStatus(ctx, accessToken, checkpoint.containerID)
	if checkpoint.kind == instagramCheckpointPublishKind && (err != nil || status == "FINISHED" || status == "") {
		// After a publish intent a container that still reads FINISHED, or does
		// not read at all, proves nothing either way: Meta can publish it and
		// answer with a rate limit. Look for the post itself, and never publish
		// again from here.
		if externalID := i.recoverPublishedMediaID(ctx, accessToken, instagramUserID, req, checkpoint.writeTime); externalID != "" {
			return acceptedInstagramPost(externalID, pending.ProviderReference), nil
		}
		if err == nil {
			return pending, nil
		}
	}
	if err != nil {
		return instagramPendingWithError(pending, err)
	}
	switch status {
	case "FINISHED":
		externalID, publishErr := i.publishFinalContainer(ctx, accessToken, instagramUserID, checkpoint.containerID, req)
		if publishErr != nil {
			return instagramPendingOrRejected(pending, publishErr)
		}
		return acceptedInstagramPost(externalID, pending.ProviderReference), nil
	case "PUBLISHED":
		// Meta published the container, but the media_publish response that
		// carried the published media ID was lost. Recover the ID with an
		// identity check over the account's recent published media so post
		// links and analytics joins survive the ambiguous submission.
		externalID := i.recoverPublishedMediaID(ctx, accessToken, instagramUserID, req, checkpoint.writeTime)
		return acceptedInstagramPost(externalID, pending.ProviderReference), nil
	case "ERROR", "EXPIRED":
		return ReportedFailureResult(PublishResult{
			ProviderState:     instagramFinalProviderState,
			ProviderReference: pending.ProviderReference,
		}), classifyInstagramContainerFailure(detail)
	default:
		return pending, nil
	}
}

func acceptedInstagramPost(externalID, providerReference string) PublishResult {
	result := AcceptedPublishResult(externalID)
	result.ProviderState = instagramPublishedProviderState
	result.ProviderReference = providerReference
	return result
}

// recoverPublishedMediaID resolves the published media ID after an unconfirmed
// media_publish, and returns "" without a certain match. The ID is recovered
// from the account's recent published media with an identity check: the authored caption
// derivation (the trimmed request content sent as the container caption) must
// match one item of the expected type within the original HTTP write window.
// Legacy checkpoints without a write time cannot safely identify a post.
func (i *InstagramAdapter) recoverPublishedMediaID(ctx context.Context, accessToken, instagramUserID string, req *PublishRequest, writeTime time.Time) string {
	if req == nil || len(req.PlatformMediaIDs) == 0 || len(req.Media) != len(req.PlatformMediaIDs) || writeTime.IsZero() {
		return ""
	}
	caption := strings.TrimSpace(req.Content)
	if caption == "" {
		return ""
	}
	expectedType := "IMAGE"
	if len(req.PlatformMediaIDs) > 1 {
		expectedType = "CAROUSEL_ALBUM"
	} else if isVideoMime(req.Media[0].MimeType) {
		expectedType = "VIDEO"
	}
	query := url.Values{
		"fields":              {"id,caption,media_type,timestamp"},
		"limit":               {"10"},
		oauthParamAccessToken: {accessToken},
	}
	respBody, err := doMetaRequest(ctx, http.MethodGet, i.graphURL(instagramUserID+"/media")+"?"+query.Encode(), nil, nil)
	if err != nil {
		return ""
	}
	return instagramMediaIDInWindow(respBody, caption, expectedType, writeTime)
}

func instagramMediaIDInWindow(respBody []byte, caption, expectedType string, writeTime time.Time) string {
	var response struct {
		Data []struct {
			ID        string `json:"id"`
			Caption   string `json:"caption"`
			MediaType string `json:"media_type"`
			Timestamp string `json:"timestamp"`
		} `json:"data"`
	}
	if err := json.Unmarshal(respBody, &response); err != nil {
		return ""
	}
	match, matches := "", 0
	for _, item := range response.Data {
		if item.MediaType != expectedType || item.Caption != caption {
			continue
		}
		at := ProviderTime(item.Timestamp)
		if at.IsZero() {
			return ""
		}
		if at.Before(writeTime) || at.After(writeTime.Add(30*time.Second)) || at.After(time.Now()) {
			continue
		}
		matches++
		match = item.ID
	}
	if matches != 1 || validateInstagramCheckpointID(match) != nil {
		return ""
	}
	return match
}

func (i *InstagramAdapter) resumeCarousel(ctx context.Context, accessToken, instagramUserID string, req *PublishRequest, checkpoint instagramPublishCheckpoint) (PublishResult, error) {
	pending := pendingInstagramCarouselCheckpoint(checkpoint)
	if err := validateInstagramCarouselCheckpoint(req, checkpoint); err != nil {
		return UnreadableCheckpointResult(err)
	}
	for _, childID := range checkpoint.references {
		status, detail, err := i.containerStatus(ctx, accessToken, childID)
		if err != nil {
			return instagramPendingWithError(pending, err)
		}
		switch status {
		case "FINISHED":
		case "ERROR", "EXPIRED":
			return ReportedFailureResult(pending), classifyInstagramContainerFailure(detail)
		case "PUBLISHED":
			return UnreadableCheckpointResult(errors.New("instagram carousel child container is not reusable"))
		default:
			return pending, nil
		}
	}
	// If container creation failed or lost its response at a child or parent
	// create checkpoint, retrying creation is safe because media_publish has
	// never been called and unpublished containers cannot reach the feed.
	if len(checkpoint.references) < len(req.PlatformMediaIDs) {
		index := len(checkpoint.references)
		if err := req.Checkpoint(pendingInstagramCarouselCreateResult(checkpoint.references)); err != nil {
			return pending, err
		}
		pending = pendingInstagramCarouselCreateResult(checkpoint.references)
		childID, err := i.createMediaContainer(ctx, accessToken, instagramUserID, "", req.PlatformMediaIDs[index], isVideoMime(req.Media[index].MimeType), true, req, mediaSettingsAt(req, index), mediaAltTextAt(req, index))
		if err != nil {
			return instagramPendingOrRejected(pending, err)
		}
		return pendingInstagramCarouselResult(append(append([]string(nil), checkpoint.references...), childID)), nil
	}
	if err := req.Checkpoint(pendingInstagramCarouselParentResult(checkpoint.references)); err != nil {
		return pending, err
	}
	pending = pendingInstagramCarouselParentResult(checkpoint.references)
	containerID, err := i.createCarouselContainer(ctx, accessToken, instagramUserID, req, checkpoint.references)
	if err != nil {
		return instagramPendingOrRejected(pending, err)
	}
	return pendingInstagramFinalResult(containerID), nil
}

func pendingInstagramCarouselCheckpoint(checkpoint instagramPublishCheckpoint) PublishResult {
	switch checkpoint.kind {
	case instagramCheckpointChildPostKind:
		return pendingInstagramCarouselCreateResult(checkpoint.references)
	case instagramCheckpointParentPostKind:
		return pendingInstagramCarouselParentResult(checkpoint.references)
	default:
		return pendingInstagramCarouselResult(checkpoint.references)
	}
}

func validateInstagramCarouselCheckpoint(req *PublishRequest, checkpoint instagramPublishCheckpoint) error {
	if req == nil || instagramIsStory(req) || len(req.PlatformMediaIDs) < 2 || len(req.PlatformMediaIDs) > instagramCarouselMaxItems || len(req.Media) != len(req.PlatformMediaIDs) || len(checkpoint.references) > len(req.PlatformMediaIDs) {
		return fmt.Errorf("instagram carousel checkpoint does not match the publish request")
	}
	if checkpoint.kind == instagramCheckpointChildPostKind && len(checkpoint.references) >= len(req.PlatformMediaIDs) {
		return fmt.Errorf("instagram carousel child checkpoint has no remaining child")
	}
	if checkpoint.kind == instagramCheckpointParentPostKind && len(checkpoint.references) != len(req.PlatformMediaIDs) {
		return fmt.Errorf("instagram carousel parent checkpoint is incomplete")
	}
	return nil
}

func (i *InstagramAdapter) resumeStorySequence(ctx context.Context, accessToken, instagramUserID string, req *PublishRequest, checkpoint instagramPublishCheckpoint) (PublishResult, error) {
	pending := pendingInstagramStoryCheckpoint(checkpoint)
	if err := validateInstagramStoryCheckpoint(req, checkpoint); err != nil {
		return UnreadableCheckpointResult(err)
	}
	if checkpoint.kind == instagramCheckpointStoryMakeKind {
		if checkpoint.containerID != "" {
			return UnreadableCheckpointResult(errors.New("instagram story creation checkpoint contains a container"))
		}
		// The create request may have been lost before Meta answered, so no
		// container id was recorded. Retrying container creation is safe:
		// an unpublished duplicate never reaches the Story.
	}
	if checkpoint.containerID == "" {
		index := checkpoint.currentIndex
		if err := req.Checkpoint(pendingInstagramStoryCreateResult(index, checkpoint.references)); err != nil {
			return pending, err
		}
		pending = pendingInstagramStoryCreateResult(index, checkpoint.references)
		containerID, err := i.createMediaContainer(ctx, accessToken, instagramUserID, "", req.PlatformMediaIDs[index], isVideoMime(req.Media[index].MimeType), false, req, mediaSettingsAt(req, index), mediaAltTextAt(req, index))
		if err != nil {
			return instagramPendingOrRejected(pending, err)
		}
		return pendingInstagramStoryResult(index, checkpoint.references, containerID), nil
	}
	status, detail, err := i.containerStatus(ctx, accessToken, checkpoint.containerID)
	if err != nil {
		return instagramPendingWithError(pending, err)
	}
	externalID := ""
	switch status {
	case "FINISHED":
		if checkpoint.kind == instagramCheckpointStoryPostKind {
			return pending, nil
		}
		if err := req.Checkpoint(pendingInstagramStoryPublishResult(checkpoint.currentIndex, checkpoint.references, checkpoint.containerID)); err != nil {
			return pending, err
		}
		pending = pendingInstagramStoryPublishResult(checkpoint.currentIndex, checkpoint.references, checkpoint.containerID)
		externalID, err = i.publishMediaContainer(ctx, accessToken, instagramUserID, checkpoint.containerID, req, pendingInstagramStoryResult(checkpoint.currentIndex, checkpoint.references, checkpoint.containerID))
		if err != nil {
			return instagramPendingOrRejected(pending, err)
		}
	case "PUBLISHED":
		externalID = instagramUnknownPublishedIDPrefix + checkpoint.containerID
	case "ERROR", "EXPIRED":
		return ReportedFailureResult(pending), classifyInstagramContainerFailure(detail)
	default:
		return pending, nil
	}
	publishedIDs := append(append([]string(nil), checkpoint.references...), externalID)
	nextIndex := checkpoint.currentIndex + 1
	if nextIndex == len(req.PlatformMediaIDs) {
		return acceptedInstagramStoryResult(publishedIDs, pending.ProviderReference), nil
	}
	return pendingInstagramStoryResult(nextIndex, publishedIDs, ""), nil
}

func pendingInstagramStoryCheckpoint(checkpoint instagramPublishCheckpoint) PublishResult {
	switch checkpoint.kind {
	case instagramCheckpointStoryMakeKind:
		return pendingInstagramStoryCreateResult(checkpoint.currentIndex, checkpoint.references)
	case instagramCheckpointStoryPostKind:
		return pendingInstagramStoryPublishResult(checkpoint.currentIndex, checkpoint.references, checkpoint.containerID)
	default:
		return pendingInstagramStoryResult(checkpoint.currentIndex, checkpoint.references, checkpoint.containerID)
	}
}

func validateInstagramStoryCheckpoint(req *PublishRequest, checkpoint instagramPublishCheckpoint) error {
	if req == nil || !instagramIsStory(req) || len(req.PlatformMediaIDs) == 0 || len(req.PlatformMediaIDs) != len(req.Media) || checkpoint.currentIndex >= len(req.PlatformMediaIDs) || len(checkpoint.references) != checkpoint.currentIndex {
		return fmt.Errorf("instagram story checkpoint does not match the publish request")
	}
	return nil
}

func acceptedInstagramStoryResult(publishedIDs []string, providerReference string) PublishResult {
	knownIDs := make([]string, 0, len(publishedIDs))
	for _, publishedID := range publishedIDs {
		if !strings.HasPrefix(publishedID, instagramUnknownPublishedIDPrefix) {
			knownIDs = append(knownIDs, publishedID)
		}
	}
	return acceptedInstagramPost(strings.Join(knownIDs, ","), providerReference)
}

func instagramPendingOrRejected(pending PublishResult, err error) (PublishResult, error) {
	var outcome *instagramPublishOutcome
	if errors.As(err, &outcome) {
		if outcome.result.RefusalProof() == RefusalNotSent {
			return instagramRefusal(pending, outcome.err), outcome.err
		}
		return outcome.result, outcome.err
	}
	err = normalizeMetaPublishError(err)
	if instagramNeedsReconciliation(pending, err) {
		return instagramPendingWithError(pending, err)
	}
	if instagramReadinessRefused(err) {
		checkpoint, parseErr := parseInstagramPublishCheckpoint(pending.ProviderReference)
		if parseErr == nil {
			switch checkpoint.kind {
			case instagramCheckpointStoryPostKind:
				pending = pendingInstagramStoryResult(checkpoint.currentIndex, checkpoint.references, checkpoint.containerID)
			case instagramCheckpointStoryKind, instagramCheckpointStoryMakeKind:
				pending = pendingInstagramStoryCheckpoint(checkpoint)
			default:
				pending = pendingInstagramFinalResult(checkpoint.containerID)
			}
		}
		return pending, err
	}
	if reusable, ok := instagramRateLimitRetryCheckpoint(pending, err); ok {
		return instagramPendingWithError(reusable, err)
	}
	if instagramRefusalIsFinal(err) {
		return instagramRefusal(pending, err), err
	}
	return instagramPendingWithError(pending, err)
}

// instagramRefusalIsFinal reports a proven refusal that waiting cannot change.
// A rate-limited container creation is refused too, but its checkpoint can
// repeat it later.
func instagramRefusalIsFinal(err error) bool {
	var providerErr *HTTPError
	return ErrorProvesRefusal(err) && errors.As(err, &providerErr) && !isInstagramRateLimit(providerErr)
}

func isInstagramRateLimit(err *HTTPError) bool {
	return err.StatusCode == http.StatusTooManyRequests || err.providerHTTPStatus() == http.StatusTooManyRequests
}

func instagramRefusal(pending PublishResult, err error) PublishResult {
	result := NotSentResult(pending)
	if isContainerPublishError(err) {
		result = RefusedResult(pending)
	}
	checkpoint, parseErr := parseInstagramPublishCheckpoint(pending.ProviderReference)
	if parseErr == nil && checkpoint.currentIndex > 0 {
		// Earlier Stories of this sequence are live. Repeating the operation
		// would publish them again.
		result.RetrySafety = PublishRetryNever
	}
	return result
}

// instagramRejectionConfirmed reports whether Meta refused the request with a
// client error. It reads the status Meta sent, not the recovery status that
// classification may have substituted: a 5xx or 408 with a rate-limit or
// readiness code classifies the same way but proves nothing about whether the
// write happened.
func instagramRejectionConfirmed(err error) bool {
	var providerErr *HTTPError
	if !errors.As(err, &providerErr) {
		return false
	}
	status := providerErr.providerHTTPStatus()
	return status >= http.StatusBadRequest && status < http.StatusInternalServerError && status != http.StatusRequestTimeout
}

// instagramReadinessRefused reports that Meta turned media_publish down because
// the container was not ready. Meta also publishes behind a 429, so that status
// never counts.
func instagramReadinessRefused(err error) bool {
	var providerErr *HTTPError
	return instagramIsReadinessRejection(err) && instagramRejectionConfirmed(err) &&
		errors.As(err, &providerErr) && providerErr.providerHTTPStatus() != http.StatusTooManyRequests
}

// instagramConfirmedRateLimit reports a plain rate-limit answer Meta sent as a
// client error. It is no proof by itself: a Story goes back to its container,
// and publishes only if Meta still reports that container unpublished after
// the delay. A blocked answer is excluded, because Meta has sent it for posts
// that went live.
func instagramConfirmedRateLimit(err error) bool {
	var providerErr *HTTPError
	return errors.As(err, &providerErr) && providerErr.StatusCode == http.StatusTooManyRequests &&
		instagramRejectionConfirmed(err) && !providerErr.metaPublishBlocked()
}

// instagramRateLimitRetryCheckpoint returns the reusable-container checkpoint
// a Story goes back to after Meta confirmed a rate-limit rejection of its
// media_publish. Other publishes keep the checkpoint they have.
func instagramRateLimitRetryCheckpoint(pending PublishResult, err error) (PublishResult, bool) {
	if !instagramConfirmedRateLimit(err) {
		return PublishResult{}, false
	}
	checkpoint, parseErr := parseInstagramPublishCheckpoint(pending.ProviderReference)
	if parseErr != nil || checkpoint.kind != instagramCheckpointStoryPostKind {
		return PublishResult{}, false
	}
	return pendingInstagramStoryResult(checkpoint.currentIndex, checkpoint.references, checkpoint.containerID), true
}

func instagramPendingWithError(pending PublishResult, err error) (PublishResult, error) {
	err = normalizeMetaPublishError(err)
	if delay := instagramRateLimitReconcileDelay(err); delay > pending.ReconcileAfter {
		pending.ReconcileAfter = delay
	}
	return pending, err
}

func instagramRateLimitReconcileDelay(err error) time.Duration {
	var providerErr *HTTPError
	if !errors.As(err, &providerErr) {
		return 0
	}
	delay := providerErr.RetryAfter
	if (isInstagramRateLimit(providerErr) || providerErr.metaPublishBlocked()) && delay < instagramRateLimitMinReconcileDelay {
		delay = instagramRateLimitMinReconcileDelay
	}
	if delay > instagramRateLimitMaxReconcileDelay {
		delay = instagramRateLimitMaxReconcileDelay
	}
	return delay
}

func (i *InstagramAdapter) publishFinalContainer(ctx context.Context, token, userID, containerID string, req *PublishRequest) (string, error) {
	intent := pendingInstagramPublishResult(containerID)
	intent.ProviderReference += ":" + strconv.FormatInt(time.Now().Unix(), 10)
	if err := req.Checkpoint(intent); err != nil {
		return "", err
	}
	id, err := i.publishMediaContainer(ctx, token, userID, containerID, req, pendingInstagramFinalResult(containerID))
	if err != nil {
		result, failure := instagramPendingOrRejected(intent, err)
		return "", &instagramPublishOutcome{result: result, err: failure}
	}
	return id, nil
}

func (i *InstagramAdapter) publishMediaContainer(ctx context.Context, accessToken, instagramUserID, containerID string, req *PublishRequest, retryCheckpoint PublishResult) (string, error) {
	values := map[string]string{
		"creation_id":         containerID,
		oauthParamAccessToken: accessToken,
	}
	respBody, err := DoFormURLEncoded(ctx, http.MethodPost, i.graphURL(instagramUserID+"/media_publish"), values, nil)
	if err == nil {
		_, err = instagramIDFromResponse("instagram media publish", respBody)
	}
	if err != nil {
		err = normalizeMetaPublishError(err)
		i.logRequestFailure("media_publish", containerID, err)
		if instagramReadinessRefused(err) || (instagramConfirmedRateLimit(err) && instagramIsStoryCheckpoint(retryCheckpoint)) {
			// Everything else keeps the saved publish intent.
			if checkpointErr := req.Checkpoint(retryCheckpoint); checkpointErr != nil {
				return "", checkpointErr
			}
		}
		return "", &MediaItemError{Operation: MediaItemPublishContainer, Err: fmt.Errorf("instagram media publish: %w", err)}
	}
	return instagramIDFromResponse("instagram media publish", respBody)
}

// instagramIsStoryCheckpoint reports whether result is a Story's reusable
// container checkpoint.
func instagramIsStoryCheckpoint(result PublishResult) bool {
	checkpoint, err := parseInstagramPublishCheckpoint(result.ProviderReference)
	return err == nil && checkpoint.kind == instagramCheckpointStoryKind
}

func instagramNeedsReconciliation(pending PublishResult, err error) bool {
	var providerErr *HTTPError
	if !errors.As(err, &providerErr) {
		return false
	}
	if instagramProcessingFailure(providerErr) {
		return true
	}
	publishing := pending.ProviderState == instagramStoryPostProviderState || pending.ProviderState == instagramPublishProviderState
	return publishing && (providerErr.Code == metaUnavailableTargetCode || isMetaServerStatus(providerErr.providerHTTPStatus()))
}

func instagramIDFromResponse(label string, respBody []byte) (string, error) {
	var resp struct {
		ID    string `json:"id"`
		Error struct {
			Message string `json:"message"`
			Code    any    `json:"code"`
			Subcode any    `json:"error_subcode"`
		} `json:"error"`
	}
	if err := json.Unmarshal(respBody, &resp); err != nil {
		return "", fmt.Errorf("decoding %s: %w", label, err)
	}
	if resp.Error.Message != "" {
		// Meta sometimes answers HTTP 200 with the failure embedded in the
		// body. Classify the embedded {code, subcode} like any Graph error;
		// only bounded codes leave this function, never the message.
		code := firstSafeProviderCode([]any{resp.Error.Code})
		if code == "" {
			code = "instagram_publish_error"
		}
		return "", normalizeMetaPublishError(&HTTPError{
			StatusCode: http.StatusBadRequest,
			Code:       code,
			Subcode:    firstSafeProviderCode([]any{resp.Error.Subcode}),
		})
	}
	if resp.ID == "" {
		return "", fmt.Errorf("%s: missing id", label)
	}
	if err := validateInstagramCheckpointID(resp.ID); err != nil {
		return "", fmt.Errorf("%s: invalid id", label)
	}
	return resp.ID, nil
}

func instagramScopes() []string {
	return []string{
		metaBusinessManagementScope,
		"instagram_basic",
		"instagram_content_publish",
		"instagram_manage_comments",
		"instagram_manage_messages",
		"instagram_manage_insights",
		"pages_show_list",
		"pages_read_engagement",
		"pages_read_user_content",
		"pages_manage_metadata",
	}
}

func instagramIsReadinessRejection(err error) bool {
	var providerErr *HTTPError
	return errors.As(err, &providerErr) && providerErr.Code == "meta:media_not_ready:9007:2207027"
}
