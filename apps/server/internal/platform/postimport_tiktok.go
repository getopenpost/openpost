package platform

import (
	"context"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/openpost/backend/internal/weblink"
)

func (t *TikTokAdapter) NativePostSupport() NativePostSupport {
	if !t.capabilities.Analytics && !t.capabilities.Discovery {
		return NativePostSupport{UnavailableReason: "TikTok imports require Display API access, which is disabled on this instance."}
	}
	support := nativePostSupport(tiktokScopeVideoList)
	support.MaxPageSize = 20
	return support
}
func (t *TikTokAdapter) ListNativePosts(ctx context.Context, token string, input NativePostRequest) (NativePostPage, error) {
	if !t.NativePostSupport().Supported {
		return NativePostPage{}, NewNativePostError(NativePostUnsupported, "display_api_disabled", 0)
	}
	payload := map[string]any{"max_count": nativePostPageSize(input, t.NativePostSupport())}
	if input.Cursor != "" {
		cursor, err := strconv.ParseInt(input.Cursor, 10, 64)
		if err != nil || cursor < 0 {
			return NativePostPage{}, NewNativePostError(NativePostFailed, "invalid_cursor", 0)
		}
		payload["cursor"] = cursor
	}
	result, err := DoBearerJSON[struct {
		Data struct {
			Videos []struct {
				ID          string `json:"id"`
				Title       string `json:"title"`
				Description string `json:"video_description"`
				CreateTime  int64  `json:"create_time"`
				ShareURL    string `json:"share_url"`
			} `json:"videos"`
			Cursor  int64 `json:"cursor"`
			HasMore *bool `json:"has_more"`
		} `json:"data"`
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}](ctx, http.MethodPost, "https://open.tiktokapis.com/v2/video/list/?fields=id,title,video_description,create_time,share_url", token, payload, "native videos")
	if err != nil {
		return NativePostPage{}, classifyNativePostError(err)
	}
	if result.Error.Code != "ok" {
		return NativePostPage{}, nativeTikTokReadError(result.Error.Code)
	}
	if result.Data.Videos == nil || result.Data.HasMore == nil {
		return NativePostPage{}, NewNativePostError(NativePostFailed, "empty_provider_response", 0)
	}
	next := ""
	if *result.Data.HasMore {
		if result.Data.Cursor <= 0 {
			return NativePostPage{}, NewNativePostError(NativePostFailed, "invalid_provider_cursor", 0)
		}
		next = strconv.FormatInt(result.Data.Cursor, 10)
	}
	page, err := nativePostContinuation(next, input.Cursor)
	if err != nil {
		return page, err
	}
	for _, video := range result.Data.Videos {
		if video.CreateTime <= 0 {
			continue
		}
		published := time.Unix(video.CreateTime, 0).UTC()
		if !published.After(input.PublishedAfter) {
			page.NextCursor = ""
			page.Coverage = NativePostComplete
			continue
		}
		appendNativePost(&page, input, NativePostItem{
			ProviderPostID:  video.ID,
			IdentityAliases: tiktokShareIdentity(video.ShareURL),
			Title:           video.Title,
			Text:            video.Description,
			PublishedAt:     published,
			ExternalURL:     weblink.Clean(sanitizeProviderExternalURL(providerTikTok, video.ShareURL)),
		})
	}
	return page, nil
}

func tiktokShareIdentity(rawURL string) []string {
	parsed, ok := parseExternalPostURL(rawURL)
	if !ok || parsed.port != "" {
		return nil
	}
	if id := extractTikTokPostID(parsed); numericContent.MatchString(id) {
		return []string{id}
	}
	return nil
}

// IsTikTokPublishReceipt reports whether externalID is a TikTok Content Posting
// API publish receipt (such as "v_pub_url~v2.7724443096917985319" or
// "p_inbox_url~v2.123") rather than a published numeric TikTok video ID.
func IsTikTokPublishReceipt(externalID string) bool {
	trimmed := strings.TrimSpace(externalID)
	if trimmed == "" || !strings.Contains(trimmed, "~") {
		return false
	}
	for _, prefix := range []string{"v_pub_", "v_inbox_", "p_pub_", "p_inbox_"} {
		if strings.HasPrefix(trimmed, prefix) {
			return true
		}
	}
	return false
}

// ResolveTikTokCommentPostID returns a commentable TikTok video ID from a
// rendition's stored external ID and URL. When only a TikTok publish receipt is
// stored without a numeric video ID in the permalink yet, awaitingVideoID is
// true so callers avoid querying comment endpoints with an unresolvable ID.
func ResolveTikTokCommentPostID(externalID, externalURL string) (postID string, awaitingVideoID bool) {
	trimmedID := strings.TrimSpace(externalID)
	if !IsTikTokPublishReceipt(trimmedID) {
		return trimmedID, false
	}
	if aliases := tiktokShareIdentity(externalURL); len(aliases) > 0 {
		return aliases[0], false
	}
	return "", true
}

func nativeTikTokReadError(code string) error {
	status := http.StatusBadRequest
	if isTikTokScopeDeniedCode(code) || code == "access_token_invalid" {
		status = http.StatusForbidden
	}
	if code == "rate_limit_exceeded" {
		status = http.StatusTooManyRequests
	}
	return classifyNativePostError(&HTTPError{StatusCode: status, Code: code})
}
