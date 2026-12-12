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
	"sync"
	"time"

	"github.com/openpost/backend/internal/textutil"

	"golang.org/x/oauth2"
)

const threadsReadRepliesScope = "threads_read_replies"

var errThreadsMediaURL = errors.New("threads requires a publicly-accessible HTTPS URL for media. Set OPENPOST_MEDIA_URL to your server's public HTTPS URL")

type ThreadsAdapter struct {
	config     *oauth2.Config
	stateStore sync.Map
}

func NewThreadsAdapter(clientID, clientSecret, redirectURI string) *ThreadsAdapter {
	return &ThreadsAdapter{
		config: &oauth2.Config{
			ClientID:     clientID,
			ClientSecret: clientSecret,
			RedirectURL:  redirectURI,
			Endpoint: oauth2.Endpoint{
				AuthURL:  "https://www.threads.com/oauth/authorize",
				TokenURL: "https://graph.threads.net/oauth/access_token",
			},
			Scopes: []string{
				"threads_basic",
				"threads_content_publish",
				threadsReadRepliesScope,
				"threads_manage_mentions",
				"threads_manage_replies",
				"threads_manage_insights",
				"threads_location_tagging",
			},
		},
	}
}

func (t *ThreadsAdapter) AuthorizationGrantDescriptor() AuthorizationGrantDescriptor {
	return AuthorizationGrantDescriptor{
		ProjectID:     t.config.ClientID,
		ExecutionMode: "oauth2",
		Evidence:      map[string]string{"protocol": "oauth2", "exchange": "authorization_code"},
	}
}

func (t *ThreadsAdapter) GenerateAuthURL(state string) (string, map[string]string) {
	authURL := t.config.AuthCodeURL(state)

	parsedURL, err := url.Parse(authURL)
	if err == nil {
		generatedState := parsedURL.Query().Get("state")
		if generatedState != "" {
			t.stateStore.Store(generatedState, state)
		}
	}

	return authURL, nil
}

func (t *ThreadsAdapter) GetWorkspaceID(state string) (string, bool) {
	value, ok := t.stateStore.Load(state)
	if !ok {
		return "", false
	}
	return value.(string), true
}

func (t *ThreadsAdapter) ExchangeCode(ctx context.Context, code string, _ map[string]string) (*TokenResult, error) {
	values := map[string]string{
		oauthParamClientID:     t.config.ClientID,
		oauthParamClientSecret: t.config.ClientSecret,
		oauthParamRedirectURI:  t.config.RedirectURL,
		oauthParamCode:         code,
		grantType:              oauthGrantAuthCode,
	}

	respBody, err := DoFormURLEncoded(ctx, "POST", t.config.Endpoint.TokenURL, values, nil)
	if err != nil {
		return nil, fmt.Errorf("threads token exchange: %w", err)
	}

	var tokenResp struct {
		AccessToken string      `json:"access_token"`
		UserID      json.Number `json:"user_id"`
	}
	if unmarshalErr := json.Unmarshal(respBody, &tokenResp); unmarshalErr != nil {
		return nil, fmt.Errorf("decoding threads token: %w", unmarshalErr)
	}

	userID := tokenResp.UserID.String()

	longLived, err := t.exchangeLongLivedToken(ctx, tokenResp.AccessToken)
	if err != nil {
		return nil, fmt.Errorf("threads long-lived exchange: %w", err)
	}
	longLived.Extra["user_id"] = userID

	return longLived, nil
}

func (t *ThreadsAdapter) exchangeLongLivedToken(ctx context.Context, shortLivedToken string) (*TokenResult, error) {
	params := url.Values{
		grantType:                            {"th_exchange_token"},
		oauthParamClientSecret:               {t.config.ClientSecret},
		string(RefreshCredentialAccessToken): {shortLivedToken},
	}

	respBody, err := DoRequest(ctx, "GET", "https://graph.threads.net/access_token?"+params.Encode(), nil, nil)
	if err != nil {
		return nil, fmt.Errorf("threads long-lived token: %w", err)
	}

	var tokenResp struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int    `json:"expires_in"`
	}
	if err := json.Unmarshal(respBody, &tokenResp); err != nil {
		return nil, fmt.Errorf("decoding threads long-lived: %w", err)
	}

	return &TokenResult{
		AccessToken: tokenResp.AccessToken,
		ExpiresIn:   tokenResp.ExpiresIn,
		TokenType:   tokenTypeBearer,
		Extra: map[string]string{
			"scope": strings.Join(t.config.Scopes, " "),
		},
	}, nil
}

func (t *ThreadsAdapter) RefreshCapability() RefreshCapability {
	return RefreshCapability{
		Supported:        true,
		CredentialSource: RefreshCredentialAccessToken,
	}
}

func (t *ThreadsAdapter) RefreshToken(ctx context.Context, input RefreshTokenInput) (*TokenResult, error) {
	if input.AccessToken == "" {
		return nil, fmt.Errorf("threads refresh requires an access token")
	}

	params := url.Values{
		grantType:                            {"th_refresh_token"},
		string(RefreshCredentialAccessToken): {input.AccessToken},
	}

	respBody, err := DoRequest(ctx, "GET", "https://graph.threads.net/refresh_access_token?"+params.Encode(), nil, nil)
	if err != nil {
		return nil, fmt.Errorf("threads refresh: %w", err)
	}

	var tokenResp struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int    `json:"expires_in"`
	}
	if err := json.Unmarshal(respBody, &tokenResp); err != nil {
		return nil, fmt.Errorf("decoding threads refresh: %w", err)
	}

	return &TokenResult{
		AccessToken: tokenResp.AccessToken,
		ExpiresIn:   tokenResp.ExpiresIn,
		TokenType:   tokenTypeBearer,
	}, nil
}

func (t *ThreadsAdapter) GetProfile(ctx context.Context, accessToken string) (*UserProfile, error) {
	endpoint := "https://graph.threads.net/v1.0/me?fields=id,username,name,threads_profile_picture_url"

	respBody, err := DoRequest(ctx, "GET", endpoint, nil, map[string]string{
		headerAuthorization: bearerPrefix + accessToken,
	})
	if err != nil {
		return nil, err
	}

	var profile struct {
		ID                       string `json:"id"`
		Username                 string `json:"username"`
		Name                     string `json:"name"`
		ThreadsProfilePictureURL string `json:"threads_profile_picture_url"`
	}
	if err := json.Unmarshal(respBody, &profile); err != nil {
		return nil, fmt.Errorf("decoding threads profile: %w", err)
	}

	return &UserProfile{
		ID:          profile.ID,
		Username:    profile.Username,
		DisplayName: profile.Name,
		AvatarURL:   profile.ThreadsProfilePictureURL,
	}, nil
}

func (t *ThreadsAdapter) UploadMedia(_ context.Context, _ string, _ string, _ string, _ io.Reader) (string, error) {
	return "", fmt.Errorf("threads requires publicly accessible URLs, use the media serve URL directly")
}

func (t *ThreadsAdapter) Publish(ctx context.Context, accessToken, userID string, req *PublishRequest) (PublishResult, error) {
	// Only threads_publish can make this part public. A failed or interrupted
	// container preparation must leave the write fence unentered.
	containerID, err := t.prepareContainer(ctx, accessToken, userID, req)
	if err != nil {
		return PublishResult{SubmissionState: PublishSubmissionRejected, RetrySafety: PublishRetrySafe}, normalizeMetaPublishError(err)
	}
	return executePublishWrite(req, MediaItemPublishContainer, func() (string, error) {
		id, err := t.publishContainer(ctx, accessToken, userID, containerID)
		return id, normalizeThreadsPublishError(err)
	})
}

func (t *ThreadsAdapter) prepareContainer(ctx context.Context, accessToken, userID string, req *PublishRequest) (string, error) {
	containerID, err := t.createPostContainer(ctx, accessToken, userID, req)
	if err != nil {
		return "", err
	}
	if err := t.waitForContainerReady(ctx, accessToken, containerID); err != nil {
		return "", &MediaItemError{Operation: MediaItemContainerStatus, Err: err}
	}
	return containerID, nil
}

func (t *ThreadsAdapter) createPostContainer(ctx context.Context, accessToken, userID string, req *PublishRequest) (string, error) {
	if len(req.PlatformMediaIDs) != len(req.Media) {
		return "", fmt.Errorf("threads media publishing requires media metadata")
	}
	if len(req.PlatformMediaIDs) > 1 {
		if len(req.PlatformMediaIDs) > 20 {
			return "", fmt.Errorf("threads carousel requires 2-20 media items")
		}
		return t.createCarouselContainer(ctx, accessToken, userID, req)
	}

	isVideo := false
	var mediaURL string

	if len(req.PlatformMediaIDs) > 0 {
		mediaURL = req.PlatformMediaIDs[0]
		if len(req.Media) > 0 && isVideoMime(req.Media[0].MimeType) {
			isVideo = true
		}
	}

	return t.createContainer(ctx, accessToken, userID, req.Content, mediaURL, isVideo, req)
}

func (t *ThreadsAdapter) createCarouselContainer(ctx context.Context, accessToken, userID string, req *PublishRequest) (string, error) {
	childIDs := make([]string, 0, len(req.PlatformMediaIDs))
	for index, mediaURL := range req.PlatformMediaIDs {
		if !strings.HasPrefix(mediaURL, "https://") {
			return "", fmt.Errorf("carousel item %d: %w", index+1, errThreadsMediaURL)
		}
		payload := map[string]string{
			oauthParamAccessToken: accessToken,
			"is_carousel_item":    "true",
		}
		if settingBool(req.Settings, "spoiler") {
			payload["is_spoiler_media"] = "true"
		}
		if altText := mediaAltTextAt(req, index); altText != "" {
			payload["alt_text"] = altText
		}
		if isVideoMime(req.Media[index].MimeType) {
			payload["media_type"] = "VIDEO"
			payload["video_url"] = mediaURL
		} else {
			payload["media_type"] = "IMAGE"
			payload["image_url"] = mediaURL
		}
		childID, err := t.postContainer(ctx, userID, payload)
		if err != nil {
			return "", fmt.Errorf("threads %w", &MediaItemError{Index: index + 1, Operation: MediaItemCreateContainer, Err: err})
		}
		if err := t.waitForContainerReady(ctx, accessToken, childID); err != nil {
			return "", fmt.Errorf("threads %w", &MediaItemError{Index: index + 1, Operation: MediaItemContainerStatus, Err: err})
		}
		childIDs = append(childIDs, childID)
	}

	payload := map[string]string{
		jsonFieldText:         ContentWithSettingURL(req.Content, req.Settings),
		"media_type":          "CAROUSEL",
		"children":            strings.Join(childIDs, ","),
		oauthParamAccessToken: accessToken,
	}
	if req.ReplyToID != "" {
		payload["reply_to_id"] = req.ReplyToID
	}
	if err := applyThreadsSettings(payload, req); err != nil {
		return "", err
	}
	containerID, err := t.postContainer(ctx, userID, payload)
	if err != nil {
		return "", &MediaItemError{Operation: MediaItemCreateContainer, Err: err}
	}
	return containerID, nil
}

type threadsGraphComment struct {
	ID               string `json:"id"`
	Text             string `json:"text"`
	Username         string `json:"username"`
	ProfilePicture   string `json:"profile_picture_url"`
	Timestamp        string `json:"timestamp"`
	HideStatus       string `json:"hide_status"`
	IsReplyOwnedByMe bool   `json:"is_reply_owned_by_me"`
	MediaURL         string `json:"media_url"`
	MediaType        string `json:"media_type"`
	ThumbnailURL     string `json:"thumbnail_url"`
	RepliedTo        struct {
		ID string `json:"id"`
	} `json:"replied_to"`
}

// threadsCommentAttachment keeps the media a reply carries. Threads returns the
// reply's own media in media_url, separate from the post the reply answers.
func threadsCommentAttachment(item threadsGraphComment) []CommentAttachment {
	link := strings.TrimSpace(item.MediaURL)
	if link == "" {
		return nil
	}
	kind := "file"
	switch strings.ToLower(strings.TrimSpace(item.MediaType)) {
	case "image", "gif":
		kind = "image"
	case "video":
		kind = "video"
	case "audio":
		kind = "audio"
	}
	return []CommentAttachment{{Type: kind, URL: link, Thumbnail: strings.TrimSpace(item.ThumbnailURL)}}
}

// Replies can carry their own image, video, or audio. The conversation edge
// returns it in media_url, separate from the post the reply answers.
// profile_picture_url is only returned on direct replies.
const threadsCommentFields = "id,text,username,profile_picture_url,timestamp,hide_status,is_reply_owned_by_me,replied_to,media_url,media_type,thumbnail_url"

func (t *ThreadsAdapter) ListComments(ctx context.Context, accessToken, _ string, externalID string) ([]Comment, error) {
	// The conversation edge holds replies at every depth, each naming its parent.
	endpoint := "https://graph.threads.net/v1.0/" + externalID + "/conversation?fields=" + url.QueryEscape(threadsCommentFields) + "&access_token=" + url.QueryEscape(accessToken)
	items, err := fetchMetaGraphEdge[threadsGraphComment](ctx, endpoint, "threads replies", &metaGraphBudget{})
	if err = metaCommentReadError(err); err != nil {
		return nil, err
	}
	// Nested replies carry no picture, so reuse the one the same author's
	// direct reply returned.
	pictures := map[string]string{}
	for _, item := range items {
		if picture := strings.TrimSpace(item.ProfilePicture); item.Username != "" && picture != "" {
			pictures[item.Username] = picture
		}
	}
	comments := make([]Comment, 0, len(items))
	for _, item := range items {
		comments = append(comments, Comment{
			ID:              item.ID,
			ParentID:        item.RepliedTo.ID,
			AuthorName:      item.Username,
			AuthorAvatarURL: pictures[item.Username],
			Text:            item.Text,
			CreatedAt:       item.Timestamp,
			Hidden:          strings.EqualFold(item.HideStatus, "HIDDEN"),
			IsOurs:          item.IsReplyOwnedByMe,
			CanReply:        true,
			CanHide:         true,
			Attachments:     threadsCommentAttachment(item),
		})
	}
	return comments, nil
}

func (t *ThreadsAdapter) ResolveContentURL(ctx context.Context, accessToken, _ string, externalID string) (string, error) {
	query := url.Values{
		"fields":              {"permalink"},
		oauthParamAccessToken: {accessToken},
	}
	endpoint := "https://graph.threads.net/v1.0/" + url.PathEscape(externalID) + "?" + query.Encode()
	body, err := doMetaRequest(ctx, http.MethodGet, endpoint, nil, nil)
	if err != nil {
		return "", fmt.Errorf("threads post permalink: %w", err)
	}
	var response struct {
		Permalink string `json:"permalink"`
	}
	if err := json.Unmarshal(body, &response); err != nil {
		return "", fmt.Errorf("decoding threads post permalink: %w", err)
	}
	if strings.TrimSpace(response.Permalink) == "" {
		return "", fmt.Errorf("threads post permalink is missing")
	}
	return response.Permalink, nil
}

func (t *ThreadsAdapter) ReplyToComment(ctx context.Context, accessToken, userID, commentID, message string) (string, error) {
	req := &PublishRequest{Content: strings.TrimSpace(message), ReplyToID: commentID}
	containerID, err := t.prepareContainer(ctx, accessToken, userID, req)
	if err != nil {
		return "", err
	}
	return t.publishContainer(ctx, accessToken, userID, containerID)
}

func (t *ThreadsAdapter) HideComment(ctx context.Context, accessToken, _ string, commentID string) error {
	_, err := DoFormURLEncoded(ctx, "POST", "https://graph.threads.net/v1.0/"+commentID+"/manage_reply", map[string]string{
		"hide":                "true",
		oauthParamAccessToken: accessToken,
	}, nil)
	if err != nil {
		return fmt.Errorf("threads hide reply: %w", err)
	}
	return nil
}

func (t *ThreadsAdapter) DeleteComment(context.Context, string, string, string) error {
	return fmt.Errorf("threads delete reply: %w", ErrUnsupportedCommentAction)
}

func (t *ThreadsAdapter) waitForContainerReady(ctx context.Context, accessToken, containerID string) error {
	const (
		maxAttempts = 10
		pollDelay   = 3 * time.Second
	)

	for attempt := 1; attempt <= maxAttempts; attempt++ {
		statusURL := "https://graph.threads.net/v1.0/" + containerID + "?fields=status"

		respBody, err := DoRequest(ctx, "GET", statusURL, nil, map[string]string{
			headerAuthorization: bearerPrefix + accessToken,
		})
		if err != nil {
			if attempt == maxAttempts {
				return fmt.Errorf("threads container status check: %w", err)
			}
		} else {
			var statusResp struct {
				Status string `json:"status"`
			}
			if unmarshalErr := json.Unmarshal(respBody, &statusResp); unmarshalErr == nil {
				switch statusResp.Status {
				case "FINISHED", "PUBLISHED":
					return nil
				case "ERROR", "EXPIRED", platformStatusFailed:
					// Never retain the provider's error_message: only a
					// bounded failure signal leaves this function.
					return errors.New("threads container not publishable")
				}
			}
		}

		if attempt < maxAttempts {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(pollDelay):
			}
		}
	}

	return fmt.Errorf("threads container not ready after %d attempts", maxAttempts)
}

func (t *ThreadsAdapter) createContainer(ctx context.Context, accessToken, userID, content, mediaURL string, isVideo bool, req *PublishRequest) (string, error) {
	payload := map[string]string{
		jsonFieldText:         content,
		oauthParamAccessToken: accessToken,
	}

	if mediaURL != "" {
		if !strings.HasPrefix(mediaURL, "https://") {
			return "", errThreadsMediaURL
		}
		if isVideo {
			payload["media_type"] = "VIDEO"
			payload["video_url"] = mediaURL
		} else {
			payload["media_type"] = "IMAGE"
			payload["image_url"] = mediaURL
		}
	} else {
		payload["media_type"] = "TEXT"
	}

	if req.ReplyToID != "" {
		payload["reply_to_id"] = req.ReplyToID
	}
	// Spoiler marks media, so a text-only segment of a thread never sends it.
	if mediaURL != "" && settingBool(req.Settings, "spoiler") {
		payload["is_spoiler_media"] = "true"
	}
	if altText := mediaAltTextAt(req, 0); altText != "" {
		payload["alt_text"] = altText
	}
	if err := applyThreadsSettings(payload, req); err != nil {
		return "", err
	}

	containerID, err := t.postContainer(ctx, userID, payload)
	if err != nil {
		err = &MediaItemError{Operation: MediaItemCreateContainer, Err: err}
		if req.ReplyToID != "" && strings.Contains(err.Error(), `"code":10`) {
			return "", fmt.Errorf("threads container creation (reply permission/check root ownership): %w", err)
		}
		return "", fmt.Errorf("threads container creation: %w", err)
	}
	return containerID, nil
}

func applyThreadsSettings(payload map[string]string, req *PublishRequest) error {
	if err := applyThreadsReplyControl(payload, req.Settings); err != nil {
		return err
	}
	if topicTag := settingString(req.Settings, "topic_tag"); topicTag != "" {
		payload["topic_tag"] = topicTag
	}
	if locationID := settingString(req.Settings, "location_id"); locationID != "" {
		payload["location_id"] = locationID
	}
	if linkAttachment := textutil.FirstNonEmpty(settingString(req.Settings, "url"), settingString(req.Settings, "link_attachment")); linkAttachment != "" {
		if len(req.PlatformMediaIDs) > 0 {
			return fmt.Errorf("threads link attachments require a text post")
		}
		payload["link_attachment"] = linkAttachment
	}
	if settingBool(req.Settings, "ghost_post") {
		payload["is_ghost_post"] = "true"
	}
	if settingBool(req.Settings, "reply_approvals") {
		payload["enable_reply_approvals"] = "true"
	}

	options := separatedSettingValues(req.Settings, "poll_options")
	textAttachment := settingString(req.Settings, "text_attachment_plaintext")
	textAttachmentLink := settingString(req.Settings, "text_attachment_link_url")
	gifID := settingString(req.Settings, "gif_id")
	if err := applyThreadsTextAttachment(payload, req, options, textAttachment, textAttachmentLink, gifID); err != nil {
		return err
	}
	if err := applyThreadsGIFAttachment(payload, req, options, textAttachment, gifID); err != nil {
		return err
	}
	return applyThreadsPollAttachment(payload, req, options)
}

func applyThreadsReplyControl(payload map[string]string, settings map[string]any) error {
	replyControl := settingString(settings, "reply_control")
	if replyControl == "" {
		return nil
	}
	switch replyControl {
	case "everyone", "accounts_you_follow", "mentioned_only", "parent_post_author_only", "followers_only":
		payload["reply_control"] = replyControl
		return nil
	default:
		return fmt.Errorf("threads reply_control %q is not supported", replyControl)
	}
}

func applyThreadsTextAttachment(
	payload map[string]string,
	req *PublishRequest,
	options []string,
	textAttachment string,
	textAttachmentLink string,
	gifID string,
) error {
	if textAttachmentLink != "" && textAttachment == "" {
		return fmt.Errorf("threads text attachment links require text attachment content")
	}
	if textAttachment == "" {
		return nil
	}
	if len([]rune(textAttachment)) > 10000 {
		return fmt.Errorf("threads text attachments support at most 10000 characters")
	}
	if len(req.PlatformMediaIDs) > 0 {
		return fmt.Errorf("threads text attachments require a text-only post")
	}
	if len(options) > 0 || payload["link_attachment"] != "" || gifID != "" {
		return fmt.Errorf("threads text attachments cannot be combined with polls, link attachments, or GIFs")
	}
	attachment := map[string]string{"plaintext": textAttachment}
	if textAttachmentLink != "" {
		attachment["link_attachment_url"] = textAttachmentLink
	}
	encoded, err := json.Marshal(attachment)
	if err != nil {
		return fmt.Errorf("encoding threads text attachment: %w", err)
	}
	payload["text_attachment"] = string(encoded)
	return nil
}

func applyThreadsGIFAttachment(
	payload map[string]string,
	req *PublishRequest,
	options []string,
	textAttachment string,
	gifID string,
) error {
	if gifID == "" {
		return nil
	}
	if len(req.PlatformMediaIDs) > 0 {
		return fmt.Errorf("threads GIF attachments require a text-only post")
	}
	if len(options) > 0 || payload["link_attachment"] != "" || textAttachment != "" {
		return fmt.Errorf("threads GIF attachments cannot be combined with polls, link attachments, or text attachments")
	}
	encoded, err := json.Marshal(map[string]string{"gif_id": gifID, "provider": "GIPHY"})
	if err != nil {
		return fmt.Errorf("encoding threads GIF attachment: %w", err)
	}
	payload["gif_attachment"] = string(encoded)
	return nil
}

func applyThreadsPollAttachment(payload map[string]string, req *PublishRequest, options []string) error {
	if len(options) == 0 {
		return nil
	}
	if len(req.PlatformMediaIDs) > 0 {
		return fmt.Errorf("threads polls cannot be combined with media")
	}
	if payload["link_attachment"] != "" {
		return fmt.Errorf("threads polls cannot be combined with a link attachment")
	}
	if len(options) < 2 || len(options) > 4 {
		return fmt.Errorf("threads polls require 2-4 options")
	}
	poll := map[string]string{}
	keys := []string{"option_a", "option_b", "option_c", "option_d"}
	for index, option := range options {
		if len([]rune(option)) > 25 {
			return fmt.Errorf("threads poll options support at most 25 characters")
		}
		poll[keys[index]] = option
	}
	encoded, err := json.Marshal(poll)
	if err != nil {
		return fmt.Errorf("encoding threads poll: %w", err)
	}
	payload["poll_attachment"] = string(encoded)
	return nil
}

func (t *ThreadsAdapter) SearchPublishingOptions(ctx context.Context, accessToken string, input PublishingOptionsInput) (PublishingOptionsPage, error) {
	if input.Source != "threads_locations" {
		return PublishingOptionsPage{}, fmt.Errorf("threads publishing option source %q is not supported", input.Source)
	}
	search := strings.TrimSpace(input.Search)
	if search == "" {
		return PublishingOptionsPage{}, nil
	}
	query := url.Values{
		oauthParamAccessToken: {accessToken},
		"fields":              {"id,name,address,city,country"},
		"q":                   {search},
	}
	if input.Cursor != "" {
		query.Set("after", input.Cursor)
	}
	limit := input.Limit
	if limit <= 0 || limit > 100 {
		limit = 25
	}
	query.Set("limit", strconv.Itoa(limit))
	body, err := DoRequest(ctx, http.MethodGet, "https://graph.threads.net/v1.0/location_search?"+query.Encode(), nil, nil)
	if err != nil {
		return PublishingOptionsPage{}, fmt.Errorf("searching Threads locations: %w", err)
	}
	var response struct {
		Data []struct {
			ID      string `json:"id"`
			Name    string `json:"name"`
			Address string `json:"address"`
			City    string `json:"city"`
			Country string `json:"country"`
		} `json:"data"`
		Paging struct {
			Cursors struct {
				After string `json:"after"`
			} `json:"cursors"`
		} `json:"paging"`
	}
	if err := json.Unmarshal(body, &response); err != nil {
		return PublishingOptionsPage{}, fmt.Errorf("decoding Threads locations: %w", err)
	}
	page := PublishingOptionsPage{NextCursor: response.Paging.Cursors.After}
	for _, location := range response.Data {
		detail := strings.Trim(strings.Join([]string{location.City, location.Country}, ", "), ", ")
		label := location.Name
		if detail != "" {
			label += " · " + detail
		}
		page.Options = append(page.Options, DestinationOption{Value: location.ID, Label: label})
	}
	return page, nil
}

func separatedSettingValues(settings map[string]interface{}, key string) []string {
	raw := settingString(settings, key)
	values := strings.FieldsFunc(raw, func(r rune) bool { return r == '\n' || (key != "poll_options" && r == ',') })
	result := make([]string, 0, len(values))
	for _, value := range values {
		if value = strings.TrimSpace(value); value != "" {
			result = append(result, value)
		}
	}
	return result
}

func (t *ThreadsAdapter) postContainer(ctx context.Context, userID string, payload map[string]string) (string, error) {
	containerURL := "https://graph.threads.net/v1.0/" + userID + "/threads"
	var respBody []byte
	var err error
	switch {
	case payload["media_type"] == "CAROUSEL":
		respBody, err = doMetaPropagationForm(ctx, containerURL, payload, metaCodeKey{code: "100", subcode: "4279004"})
	case payload["image_url"] != "" || payload["video_url"] != "":
		// Threads fetches the media URL while creating the container and can
		// fail that download transiently. An unpublished media container has
		// no visible effect, so creating it again is safe.
		respBody, err = doMetaPropagationForm(ctx, containerURL, payload, metaCodeKey{code: "1", subcode: "2207052"})
	default:
		respBody, err = DoFormURLEncoded(ctx, http.MethodPost, containerURL, payload, nil)
	}
	if err != nil {
		return "", err
	}

	var containerResp struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(respBody, &containerResp); err != nil {
		return "", fmt.Errorf("decoding threads container: %w", err)
	}
	if containerResp.ID == "" {
		return "", fmt.Errorf("decoding threads container: missing id")
	}
	return containerResp.ID, nil
}

func (t *ThreadsAdapter) publishContainer(ctx context.Context, accessToken, userID, creationID string) (string, error) {
	publishURL := "https://graph.threads.net/v1.0/" + userID + "/threads_publish"

	payload := map[string]string{
		"creation_id":         creationID,
		oauthParamAccessToken: accessToken,
	}

	respBody, err := doMetaPropagationForm(ctx, publishURL, payload, metaCodeKey{code: "24", subcode: "4279009"})
	if err != nil {
		return "", &MediaItemError{Operation: MediaItemPublishContainer, Err: err}
	}

	var publishResp struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(respBody, &publishResp); err != nil {
		return "", &MediaItemError{Operation: MediaItemPublishContainer, Err: fmt.Errorf("decoding threads publish: %w", err)}
	}
	if strings.TrimSpace(publishResp.ID) == "" {
		return "", &MediaItemError{Operation: MediaItemPublishContainer, Err: errors.New("decoding threads publish: missing id")}
	}

	return publishResp.ID, nil
}
