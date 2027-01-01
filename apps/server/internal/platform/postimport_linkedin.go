package platform

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/openpost/backend/internal/weblink"
)

func (l *LinkedInAdapter) NativePostSupport() NativePostSupport { return nativePostSupport() }
func (l *LinkedInAdapter) ResolveAccountNativePostSupport(input NativePostAccountContext) NativePostSupport {
	if strings.HasPrefix(strings.TrimSpace(input.AccountID), "urn:li:organization:") {
		if !l.enableOrganizations {
			return NativePostSupport{UnavailableReason: "LinkedIn Page imports are disabled on this instance."}
		}
		return nativePostSupport("r_organization_social")
	}
	if !l.enableMemberReads {
		return NativePostSupport{UnavailableReason: "LinkedIn member imports require restricted read access approved by LinkedIn and enabled by your administrator."}
	}
	return nativePostSupport("r_member_social")
}
func (l *LinkedInAdapter) ListNativePosts(ctx context.Context, token string, input NativePostRequest) (NativePostPage, error) {
	accountID := strings.TrimSpace(input.AccountID)
	if accountID == "" {
		return NativePostPage{}, NewNativePostError(NativePostFailed, "missing_account", 0)
	}
	author := linkedInAuthorURN(accountID)
	if !l.ResolveAccountNativePostSupport(NativePostAccountContext{AccountID: accountID}).Supported {
		code := "member_reads_disabled"
		if strings.HasPrefix(accountID, "urn:li:organization:") {
			code = "organization_reads_disabled"
		}
		return NativePostPage{}, NewNativePostError(NativePostUnsupported, code, 0)
	}
	start, err := nativePostOffset(input.Cursor)
	if err != nil {
		return NativePostPage{}, err
	}
	query := url.Values{"q": {"author"}, "author": {author}, "count": {strconv.Itoa(nativePostPageSize(input, l.NativePostSupport()))}, "sortBy": {"CREATED"}, "start": {strconv.Itoa(start)}}
	headers := linkedinHeaders(token, linkedInAPIVersion())
	headers["X-RestLi-Method"] = "FINDER"
	body, err := DoRequest(ctx, http.MethodGet, "https://api.linkedin.com/rest/posts?"+query.Encode(), nil, headers)
	if err != nil {
		return NativePostPage{}, classifyNativePostError(err)
	}
	var result struct {
		Elements []nativeLinkedInPost `json:"elements"`
		Paging   struct {
			Links []nativeLinkedInLink `json:"links"`
		} `json:"paging"`
	}
	if json.Unmarshal(body, &result) != nil {
		return NativePostPage{}, NewNativePostError(NativePostFailed, "invalid_provider_response", 0)
	}
	if result.Elements == nil {
		return NativePostPage{}, NewNativePostError(NativePostFailed, "empty_provider_response", 0)
	}
	page, err := nativeLinkedInContinuation(result.Paging.Links, start, input.Cursor)
	if err != nil {
		return page, err
	}
	for _, post := range result.Elements {
		if !post.eligible(author, input.IncludeReposts) {
			continue
		}
		appendNativePost(&page, input, NativePostItem{ProviderPostID: post.ID, Text: post.Commentary, PublishedAt: time.UnixMilli(post.PublishedAt).UTC(), ExternalURL: weblink.Clean(linkedinContentURL(post.ID))})
	}
	return page, nil
}

func nativePostOffset(cursor string) (int, error) {
	if cursor == "" {
		return 0, nil
	}
	offset, err := strconv.Atoi(cursor)
	if err != nil || offset < 0 || offset > 1_000_000 {
		return 0, NewNativePostError(NativePostFailed, "invalid_cursor", 0)
	}
	return offset, nil
}

type nativeLinkedInPost struct {
	ID             string `json:"id"`
	Author         string `json:"author"`
	Commentary     string `json:"commentary"`
	PublishedAt    int64  `json:"publishedAt"`
	LifecycleState string `json:"lifecycleState"`
	Visibility     string `json:"visibility"`
	Distribution   struct {
		FeedDistribution string `json:"feedDistribution"`
	} `json:"distribution"`
	ReshareContext *json.RawMessage `json:"reshareContext"`
	Content        struct {
		ReshareContext *json.RawMessage `json:"reshareContext"`
	} `json:"content"`
}

func (post nativeLinkedInPost) eligible(author string, includeReposts bool) bool {
	if !linkedinURNPattern.MatchString(post.ID) || post.Author != author || post.LifecycleState != "PUBLISHED" ||
		post.Visibility != "PUBLIC" || post.PublishedAt <= 0 || post.Distribution.FeedDistribution == "NONE" {
		return false
	}
	// A repost has its own share or ugcPost URN. Its parent and root belong
	// to other posts and must never be used as analytics IDs or aliases.
	for _, raw := range []*json.RawMessage{post.ReshareContext, post.Content.ReshareContext} {
		if raw == nil {
			continue
		}
		if _, measurable := linkedinAnalyticsEntity(post.ID); !includeReposts || !measurable {
			return false
		}
		var source struct {
			Parent string `json:"parent"`
			Root   string `json:"root"`
		}
		if json.Unmarshal(*raw, &source) != nil || !linkedinURNPattern.MatchString(source.Parent) ||
			post.ID == source.Parent || post.ID == source.Root {
			return false
		}
	}
	return true
}

type nativeLinkedInLink struct {
	Rel  string `json:"rel"`
	Href string `json:"href"`
}

func nativeLinkedInContinuation(links []nativeLinkedInLink, start int, cursor string) (NativePostPage, error) {
	next := ""
	for _, link := range links {
		if link.Rel != "next" {
			continue
		}
		parsed, parseErr := url.Parse(link.Href)
		if parseErr != nil || (parsed.Host != "" && !strings.EqualFold(parsed.Hostname(), "api.linkedin.com")) {
			return NativePostPage{}, NewNativePostError(NativePostFailed, "invalid_provider_cursor", 0)
		}
		offset, parseErr := strconv.Atoi(parsed.Query().Get("start"))
		if parseErr != nil || offset <= start || offset > 1_000_000 {
			return NativePostPage{}, NewNativePostError(NativePostFailed, "invalid_provider_cursor", 0)
		}
		next = strconv.Itoa(offset)
	}
	return nativePostContinuation(next, cursor)
}
