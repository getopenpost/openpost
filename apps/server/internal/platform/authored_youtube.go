package platform

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/openpost/backend/internal/webhtml"
	"github.com/openpost/backend/internal/weblink"
)

// YouTube offers this feed for every channel: its newest public videos, outside
// the daily quota of the Data API.
const youtubeFeedURL = "https://www.youtube.com/feeds/videos.xml"

func (y *YouTubeAdapter) AuthoredPostSupport() AuthoredPostSupport {
	return AuthoredPostSupport{
		Supported: true, RequiredScopes: []string{"https://www.googleapis.com/auth/youtube.readonly"},
		// YouTube renews the feed about this often.
		MinInterval: 15 * time.Minute, ThreadQuiet: 3 * time.Minute,
	}
}

func (y *YouTubeAdapter) ListAuthoredPosts(ctx context.Context, _ string, input AuthoredPostRequest) (AuthoredPostPage, error) {
	if !safeContentID.MatchString(input.AccountID) {
		return AuthoredPostPage{}, authoredFailure("invalid_account")
	}
	if _, err := AuthoredSince(input); err != nil {
		return AuthoredPostPage{}, err
	}
	body, _, err := sendProviderRequest(ctx, httpClient, http.MethodGet, youtubeFeedURL+"?"+url.Values{"channel_id": {input.AccountID}}.Encode(), nil, nil)
	if err != nil {
		// The feed knows no accounts, so no refusal of it is about the connection.
		var httpErr *HTTPError
		if errors.As(err, &httpErr) && httpErr.StatusCode == http.StatusTooManyRequests {
			return AuthoredPostPage{}, classifyNativePostError(err)
		}
		return AuthoredPostPage{}, authoredFailure("youtube_feed_unavailable")
	}
	items, err := webhtml.ParseFeed(ctx, body)
	if err != nil {
		return AuthoredPostPage{}, authoredFailure("invalid_youtube_feed")
	}
	var posts []AuthoredPost
	for _, item := range items {
		id, video := strings.CutPrefix(item.GUID, "yt:video:")
		if !video || item.PublishedParsed == nil {
			continue
		}
		posts = append(posts, youtubeAuthoredPost(id, item.Title, item.PublishedParsed.UTC()))
	}
	return FreshAuthoredPage(input, FreshAuthoredPosts(input, posts), func(AuthoredPost) bool { return true }), nil
}

// ReadAuthoredThread costs one unit of the daily quota.
func (y *YouTubeAdapter) ReadAuthoredThread(ctx context.Context, token string, input AuthoredPostRequest, id string) (AuthoredPostPage, error) {
	if !safeContentID.MatchString(id) {
		return AuthoredPostPage{}, authoredFailure("invalid_post")
	}
	videos, err := readNativeYouTubePage[struct {
		Items []nativeYouTubeVideo `json:"items"`
	}](ctx, token, youtubeAPIBaseURL+"/videos?"+url.Values{"part": {"snippet,status"}, "id": {id}}.Encode())
	if err != nil {
		return AuthoredPostPage{}, classifyNativePostError(err)
	}
	if videos.Items == nil {
		return AuthoredPostPage{}, authoredFailure("empty_provider_response")
	}
	if len(videos.Items) == 0 {
		return AuthoredPostPage{}, ErrAuthoredPostGone
	}
	video := videos.Items[0]
	published := ProviderTime(video.Snippet.PublishedAt)
	if video.ID != id || video.Snippet.ChannelID != input.AccountID || published.IsZero() {
		return AuthoredPostPage{}, authoredFailure("post_mismatch")
	}
	switch video.Status.UploadStatus {
	case "deleted", "failed", "rejected":
		return AuthoredPostPage{}, ErrAuthoredPostGone
	}
	p := youtubeAuthoredPost(id, video.Snippet.Title, published)
	switch video.Status.PrivacyStatus {
	case "public":
		p.Audience = AuthoredPublic
	case "unlisted":
		p.Audience = AuthoredUnlisted
	case "private":
		p.Audience = AuthoredLimited
	}
	return AuthoredPostPage{Posts: []AuthoredPost{p}}, nil
}

// YouTube hands out no video files, so a copy is the title with the link.
func youtubeAuthoredPost(id, title string, published time.Time) AuthoredPost {
	address := youtubeContentURL(id)
	return AuthoredPost{
		ID: id, RootID: id, Kind: AuthoredOriginal, CreatedAt: published,
		Text: title, LinkURL: address, URL: weblink.Clean(address),
	}
}
