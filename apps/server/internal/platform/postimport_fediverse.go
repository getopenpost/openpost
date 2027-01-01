package platform

import (
	"context"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/openpost/backend/internal/textutil"
	"github.com/openpost/backend/internal/weblink"
)

func (p *PixelfedAdapter) NativePostSupport() NativePostSupport { return mastodonNativeSupport() }
func (p *PixelfedAdapter) ListNativePosts(ctx context.Context, token string, input NativePostRequest) (NativePostPage, error) {
	instanceURL := textutil.FirstNonEmpty(p.compat.instanceURL, input.InstanceURL)
	input.InstanceURL = instanceURL
	return NewMastodonAdapter("", "", "", instanceURL).listNativeStatuses(ctx, token, input, pixelfedNativeFallbackURL)
}

func (p *PeerTubeAdapter) NativePostSupport() NativePostSupport { return nativePostSupport() }
func (p *PeerTubeAdapter) ListNativePosts(ctx context.Context, token string, input NativePostRequest) (NativePostPage, error) {
	accountID := strings.TrimSpace(input.AccountID)
	if accountID == "" {
		return NativePostPage{}, NewNativePostError(NativePostFailed, "missing_channel", 0)
	}
	instanceURL := strings.TrimRight(strings.TrimSpace(textutil.FirstNonEmpty(p.instanceURL, input.InstanceURL)), "/")
	if instanceURL == "" {
		return NativePostPage{}, NewNativePostError(NativePostFailed, "missing_instance", 0)
	}
	instanceOrigin, ok := parseExternalPostURL(instanceURL)
	if !ok {
		return NativePostPage{}, NewNativePostError(NativePostFailed, "invalid_instance", 0)
	}
	start, err := nativePostOffset(input.Cursor)
	if err != nil {
		return NativePostPage{}, err
	}
	count := nativePostPageSize(input, p.NativePostSupport())
	query := url.Values{"start": {strconv.Itoa(start)}, "count": {strconv.Itoa(count)}, "sort": {"-publishedAt"}, "privacyOneOf": {"1"}}
	result, err := DoBearerJSON[struct {
		Total *int                  `json:"total"`
		Data  []nativePeerTubeVideo `json:"data"`
	}](ctx, http.MethodGet, nativePostEndpoint(instanceURL, "/api/v1/video-channels/"+url.PathEscape(accountID)+"/videos", query), token, nil, "native channel videos")
	if err != nil {
		return NativePostPage{}, classifyNativePostError(err)
	}
	if result.Total == nil || *result.Total < 0 || result.Data == nil {
		return NativePostPage{}, NewNativePostError(NativePostFailed, "empty_provider_response", 0)
	}
	next := ""
	if len(result.Data) > 0 && start+len(result.Data) < *result.Total {
		if start+len(result.Data) > 1_000_000 {
			return NativePostPage{}, NewNativePostError(NativePostFailed, "invalid_provider_cursor", 0)
		}
		next = strconv.Itoa(start + len(result.Data))
	}
	page, err := nativePostContinuation(next, input.Cursor)
	if err != nil {
		return page, err
	}
	appendNativePeerTubeVideos(&page, input, result.Data, accountID, instanceURL, instanceOrigin)
	return page, nil
}

type nativePeerTubeVideo struct {
	ID          int64  `json:"id"`
	UUID        string `json:"uuid"`
	ShortUUID   string `json:"shortUUID"`
	Name        string `json:"name"`
	Description string `json:"description"`
	PublishedAt string `json:"publishedAt"`
	URL         string `json:"url"`
	Channel     struct {
		ID   int64  `json:"id"`
		Name string `json:"name"`
		Host string `json:"host"`
	} `json:"channel"`
	Privacy struct {
		ID int `json:"id"`
	} `json:"privacy"`
}

func appendNativePeerTubeVideos(page *NativePostPage, input NativePostRequest, videos []nativePeerTubeVideo, accountID, instanceURL string, instanceOrigin *parsedExternalURL) {
	for _, video := range videos {
		uuid := strings.TrimSpace(video.UUID)
		if video.Privacy.ID != 1 || !safeContentID.MatchString(uuid) {
			continue
		}
		if !peertubeChannelMatches(video.Channel.ID, video.Channel.Name, video.Channel.Host, accountID, instanceOrigin.host) {
			continue
		}
		published := ProviderTime(video.PublishedAt)
		if !published.IsZero() && !published.After(input.PublishedAfter) {
			page.NextCursor = ""
			page.Coverage = NativePostComplete
			continue
		}
		externalURL, validURL := resolvePeerTubeVideoURL(video.URL, instanceURL, instanceOrigin, uuid, video.ShortUUID)
		if !validURL {
			continue
		}
		var aliases []string
		if short := strings.TrimSpace(video.ShortUUID); short != "" && short != uuid && externalURLTokenPattern.MatchString(short) {
			aliases = []string{short}
		}
		appendNativePost(page, input, NativePostItem{ProviderPostID: uuid, IdentityAliases: aliases, Title: video.Name, Text: video.Description, PublishedAt: published, ExternalURL: weblink.Clean(externalURL)})
	}
}

func peertubeChannelMatches(channelID int64, channelName, channelHost, accountID, instanceHost string) bool {
	// Connections store a channel ID, or a channel handle on older accounts.
	if channelID > 0 && strconv.FormatInt(channelID, 10) == accountID {
		return true
	}
	channelName = strings.TrimSpace(channelName)
	channelHost = strings.TrimSpace(channelHost)
	if channelName == "" {
		return false
	}
	if channelName == accountID && (channelHost == "" || strings.EqualFold(channelHost, instanceHost)) {
		return true
	}
	return channelHost != "" && strings.EqualFold(channelName+"@"+channelHost, accountID)
}

func resolvePeerTubeVideoURL(rawURL, instanceURL string, instanceOrigin *parsedExternalURL, uuid, shortUUID string) (string, bool) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed != "" {
		parsed, ok := parseExternalPostURL(trimmed)
		if !ok || !sameInstanceOrigin(instanceOrigin, parsed) {
			return "", false
		}
		return trimmed, true
	}
	if short := strings.TrimSpace(shortUUID); short != "" && externalURLTokenPattern.MatchString(short) {
		return instanceURL + "/w/" + short, true
	}
	return peertubeContentURL(instanceURL, uuid), true
}

func (l *LemmyAdapter) NativePostSupport() NativePostSupport  { return nativePostSupport() }
func (p *PieFedAdapter) NativePostSupport() NativePostSupport { return nativePostSupport() }
func (l *LemmyAdapter) ListNativePosts(ctx context.Context, token string, input NativePostRequest) (NativePostPage, error) {
	return listNativeCommunityPosts(ctx, token, input, l.instanceURL, lemmyAPIPath)
}
func (p *PieFedAdapter) ListNativePosts(ctx context.Context, token string, input NativePostRequest) (NativePostPage, error) {
	return listNativeCommunityPosts(ctx, token, input, p.instanceURL, pieFedAPIPath)
}
func listNativeCommunityPosts(ctx context.Context, token string, input NativePostRequest, instance, api string) (NativePostPage, error) {
	instance = strings.TrimRight(strings.TrimSpace(textutil.FirstNonEmpty(instance, input.InstanceURL)), "/")
	accountID := strings.TrimSpace(input.AccountID)
	person, err := strconv.ParseInt(accountID, 10, 64)
	if err != nil || person <= 0 || instance == "" {
		return NativePostPage{}, NewNativePostError(NativePostFailed, "invalid_person", 0)
	}
	instanceOrigin, ok := parseExternalPostURL(instance)
	if !ok {
		return NativePostPage{}, NewNativePostError(NativePostFailed, "invalid_instance", 0)
	}
	pageNumber, err := nativePostOffset(input.Cursor)
	if err != nil {
		return NativePostPage{}, err
	}
	pageNumber = max(1, pageNumber)
	count := nativePostPageSize(input, nativePostSupport())
	query := url.Values{"person_id": {accountID}, "page": {strconv.Itoa(pageNumber)}, "limit": {strconv.Itoa(count)}, "sort": {"New"}, "saved_only": {"false"}}
	if api == pieFedAPIPath {
		query.Set("include_content", "true")
	}
	result, err := communityJSONGet[struct {
		PersonView *communityPersonView `json:"person_view"`
		Posts      []communityPostView  `json:"posts"`
	}](ctx, instance, api+"/user", query, token, "native community posts")
	if err != nil {
		return NativePostPage{}, classifyNativePostError(err)
	}
	if result.PersonView != nil && !result.PersonView.matches(person) {
		return NativePostPage{}, NewNativePostError(NativePostFailed, "account_mismatch", 0)
	}
	if result.Posts == nil {
		return NativePostPage{}, NewNativePostError(NativePostFailed, "empty_provider_response", 0)
	}
	next := ""
	// PieFed caps limit at the instance's PAGE_LENGTH and /user omits
	// next_page. Only an empty page proves that history is exhausted.
	if len(result.Posts) >= count || (api == pieFedAPIPath && len(result.Posts) > 0) {
		next = strconv.Itoa(pageNumber + 1)
	}
	page, err := nativePostContinuation(next, input.Cursor)
	if err != nil {
		return page, err
	}
	appendNativeCommunityPosts(&page, input, result.Posts, person, instance, instanceOrigin)
	return page, nil
}

func appendNativeCommunityPosts(page *NativePostPage, input NativePostRequest, posts []communityPostView, person int64, instance string, instanceOrigin *parsedExternalURL) {
	for _, view := range posts {
		post := view.Post
		if post.ID <= 0 || view.Creator.ID == nil || !view.matchesAuthor(person) || post.Deleted || post.Removed {
			continue
		}
		postID := strconv.FormatInt(post.ID, 10)
		externalURL := resolveCommunityPostURL(post.ActorID, instance, instanceOrigin, postID)
		appendNativePost(page, input, NativePostItem{ProviderPostID: postID, Title: textutil.FirstNonEmpty(post.Title, post.Name), Text: post.Body, PublishedAt: ProviderTime(post.Published), ExternalURL: weblink.Clean(externalURL)})
	}
}

func resolveCommunityPostURL(actorID, instance string, instanceOrigin *parsedExternalURL, postID string) string {
	trimmed := strings.TrimSpace(actorID)
	if parsed, ok := parseExternalPostURL(trimmed); ok && sameInstanceOrigin(instanceOrigin, parsed) && extractCommunityPostID(parsed) == postID {
		return trimmed
	}
	return communityContentURL(instance, postID)
}
