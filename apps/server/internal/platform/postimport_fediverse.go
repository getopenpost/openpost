package platform

import (
	"context"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/openpost/backend/internal/textutil"
)

func (p *PixelfedAdapter) NativePostSupport() NativePostSupport { return nativePostSupport() }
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
		Total int                   `json:"total"`
		Data  []nativePeerTubeVideo `json:"data"`
	}](ctx, http.MethodGet, nativePostEndpoint(instanceURL, "/api/v1/video-channels/"+url.PathEscape(accountID)+"/videos", query), token, nil, "native channel videos")
	if err != nil {
		return NativePostPage{}, classifyNativePostError(err)
	}
	next := ""
	if len(result.Data) > 0 && start+len(result.Data) < result.Total {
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
		appendNativePost(page, input, NativePostItem{ProviderPostID: uuid, IdentityAliases: aliases, Title: video.Name, Text: video.Description, PublishedAt: published, ExternalURL: externalURL})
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
	return listNativeCommunityPosts(ctx, token, input, l.instanceURL, "/api/v3/user")
}
func (p *PieFedAdapter) ListNativePosts(ctx context.Context, token string, input NativePostRequest) (NativePostPage, error) {
	return listNativeCommunityPosts(ctx, token, input, p.instanceURL, "/api/alpha/user")
}
func listNativeCommunityPosts(ctx context.Context, token string, input NativePostRequest, instance, path string) (NativePostPage, error) {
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
	if pageNumber == 0 {
		pageNumber = 1
	}
	count := nativePostPageSize(input, nativePostSupport())
	query := url.Values{"person_id": {accountID}, "page": {strconv.Itoa(pageNumber)}, "limit": {strconv.Itoa(count)}, "sort": {"New"}, "saved_only": {"false"}, "include_content": {"true"}}
	result, err := communityJSONGet[struct {
		Posts []nativeCommunityPost `json:"posts"`
	}](ctx, instance, path, query, token, "native community posts")
	if err != nil {
		return NativePostPage{}, classifyNativePostError(err)
	}
	next := ""
	if len(result.Posts) >= count {
		next = strconv.Itoa(pageNumber + 1)
	}
	page, err := nativePostContinuation(next, input.Cursor)
	if err != nil {
		return page, err
	}
	appendNativeCommunityPosts(&page, input, result.Posts, person, instance, instanceOrigin)
	return page, nil
}

type nativeCommunityPost struct {
	Post struct {
		ID        int64  `json:"id"`
		CreatorID int64  `json:"creator_id"`
		UserID    int64  `json:"user_id"`
		Name      string `json:"name"`
		Title     string `json:"title"`
		Body      string `json:"body"`
		Published string `json:"published"`
		ActorID   string `json:"ap_id"`
		Deleted   bool   `json:"deleted"`
		Removed   bool   `json:"removed"`
	} `json:"post"`
	Creator struct {
		ID int64 `json:"id"`
	} `json:"creator"`
}

func appendNativeCommunityPosts(page *NativePostPage, input NativePostRequest, posts []nativeCommunityPost, person int64, instance string, instanceOrigin *parsedExternalURL) {
	for _, view := range posts {
		post := view.Post
		if post.ID <= 0 || view.Creator.ID != person || (post.CreatorID != 0 && post.CreatorID != person) || (post.UserID != 0 && post.UserID != person) || post.Deleted || post.Removed {
			continue
		}
		postID := strconv.FormatInt(post.ID, 10)
		externalURL := resolveCommunityPostURL(post.ActorID, instance, instanceOrigin, postID)
		appendNativePost(page, input, NativePostItem{ProviderPostID: postID, Title: textutil.FirstNonEmpty(post.Title, post.Name), Text: post.Body, PublishedAt: ProviderTime(post.Published), ExternalURL: externalURL})
	}
}

func resolveCommunityPostURL(actorID, instance string, instanceOrigin *parsedExternalURL, postID string) string {
	trimmed := strings.TrimSpace(actorID)
	if parsed, ok := parseExternalPostURL(trimmed); ok && sameInstanceOrigin(instanceOrigin, parsed) && extractCommunityPostID(parsed) == postID {
		return trimmed
	}
	return communityContentURL(instance, postID)
}
