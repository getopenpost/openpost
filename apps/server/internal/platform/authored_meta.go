package platform

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

// authoredGraphPost holds what Threads and Instagram call by the same names.
type authoredGraphPost struct {
	nativeGraphPost
	Username  string                                 `json:"username"`
	MediaType string                                 `json:"media_type"`
	MediaURL  string                                 `json:"media_url"`
	AltText   string                                 `json:"alt_text"`
	Spoiler   bool                                   `json:"is_spoiler_media"`
	Children  metaGraphCollection[authoredGraphPost] `json:"children"`
}

// listMetaAuthoredPosts reads the newest posts of a Graph edge. post reports
// false for what its account did not publish there.
func listMetaAuthoredPosts[T any](ctx context.Context, endpoint, fields, token string, input AuthoredPostRequest, post func(T) (AuthoredPost, bool)) (AuthoredPostPage, error) {
	since, err := AuthoredSince(input)
	if err != nil {
		return AuthoredPostPage{}, err
	}
	q := url.Values{"fields": {fields}, "limit": {"50"}, oauthParamAccessToken: {token}}
	if since.Unix() > 0 {
		q.Set("since", strconv.FormatInt(since.Unix(), 10))
	}
	budget := &metaGraphBudget{requests: metaPageWalkMaxRequests - authoredPageLimit}
	items, err := fetchMetaGraphEdge[T](ctx, endpoint+"?"+q.Encode(), "authored posts", budget)
	if err != nil {
		return AuthoredPostPage{}, classifyNativePostError(normalizeMetaPublishError(err))
	}
	posts, own := make([]AuthoredPost, len(items)), map[string]bool{}
	for n, item := range items {
		p, made := post(item)
		posts[n], own[p.ID] = p, made
	}
	return FreshAuthoredPage(input, FreshAuthoredPosts(input, posts), func(p AuthoredPost) bool { return own[p.ID] }), nil
}

// readMetaAuthoredPost reads one post or reply as it is now.
func readMetaAuthoredPost[T any](ctx context.Context, endpoint, fields, token string) (T, error) {
	return readMetaAuthored[T](ctx, endpoint, token, url.Values{"fields": {fields}})
}

func readMetaAuthored[T any](ctx context.Context, endpoint, token string, query url.Values) (T, error) {
	var item T
	body, err := doMetaRequest(ctx, http.MethodGet, endpoint+"?"+query.Encode(), nil, bearerHeaders(token))
	if err != nil {
		return item, authoredReadError(metaCommentReadError(err))
	}
	if json.Unmarshal(body, &item) != nil {
		return item, authoredFailure("invalid_post")
	}
	return item, nil
}

// addFiles attaches the post's file, or every file of its carousel.
func (item authoredGraphPost) addFiles(p *AuthoredPost) {
	if item.MediaType != "CAROUSEL_ALBUM" {
		item.addFile(p)
		return
	}
	for _, child := range item.Children.Data {
		child.addFile(p)
	}
	if len(item.Children.Data) == 0 || item.Children.Paging.Next != "" {
		p.OtherParts = append(p.OtherParts, "more carousel items")
	}
}

func (item authoredGraphPost) addFile(p *AuthoredPost) {
	p.Sensitive = p.Sensitive || item.Spoiler
	m := AuthoredMedia{ID: item.ID, URL: item.MediaURL, AltText: item.AltText}
	switch item.MediaType {
	case "IMAGE":
		m.Kind = AuthoredImage
	case "VIDEO":
		m.Kind = AuthoredVideo
	case "", "TEXT_POST", "REPOST_FACADE":
		return
	case "AUDIO":
		p.OtherParts = append(p.OtherParts, "an audio recording")
		return
	default:
		p.OtherParts = append(p.OtherParts, "an attachment")
		return
	}
	p.Media = append(p.Media, m)
}

var metaHandle = regexp.MustCompile(`(?:^|[[:space:](])(@[a-zA-Z0-9_][a-zA-Z0-9_.]*)`)

// MetaMentions finds the people a Threads or Instagram text names. These
// networks show handles without the identities behind them, so IDs stay unknown.
func MetaMentions(text string) []AuthoredMention {
	matches := metaHandle.FindAllStringSubmatchIndex(text, -1)
	if len(matches) == 0 {
		return nil
	}
	mentions := make([]AuthoredMention, 0, len(matches))
	for _, match := range matches {
		start := match[2]
		handle := strings.TrimRight(text[start+1:match[3]], ".")
		mentions = append(mentions, AuthoredMention{Start: start, End: start + 1 + len(handle), Handle: handle})
	}
	return mentions
}
