package platform

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

// Community posting is one publishing experience shared by Lemmy, PieFed,
// and future community software. A community is a destination, not a post
// type: one rendition pairs one connected account with one concrete
// community and carries its own title, body, validation, published URL, and
// delivery result.
//
// Identity rules:
//   - Authenticate against the account's home server, resolve the selected
//     community through that server, and publish through that server's API.
//   - The canonical identity is the community's actor ID (its ap_id URL).
//     The API-specific numeric identifier is resolved per publish and never
//     used as the global identity.
//   - The same community viewed through different servers stays one
//     destination; two communities with the same name on different origins
//     stay different destinations.
type CommunityIdentity struct {
	// ActorID is the canonical community actor URL (ap_id).
	ActorID string
	// Host is the community's origin host, derived from the actor ID.
	Host string
	// Name is the community short name.
	Name string
	// Title is the human-readable community title.
	Title string
	// Description carries the community sidebar/description shown alongside
	// the editor so posting rules stay in the workflow.
	Description string
	// PostingRestrictedToMods marks communities where submission may fail
	// for ordinary members.
	PostingRestrictedToMods bool
	// NSFW marks communities flagged not-safe-for-work.
	NSFW bool
	// LocalID is the API-specific numeric identifier on the connected
	// instance. It is resolved per publish, never stored as identity.
	LocalID string
}

// CommunitySettingsKeys are the composer settings shared by every community
// adapter. Provider-specific requirements stay in the adapter.
const (
	CommunitySettingCommunity  = "community"
	CommunitySettingTitle      = "title"
	CommunitySettingBody       = "body"
	CommunitySettingURL        = "url"
	CommunitySettingNSFW       = "nsfw"
	CommunitySettingLanguageID = "language_id"
)

// ParseCommunityRef normalizes what a user typed or picked: a "!name@host"
// or "name@host" handle, or a community actor/page URL. It returns the short
// name and origin host.
func ParseCommunityRef(raw string) (name, host string, ok bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", "", false
	}
	trimmed = strings.TrimPrefix(trimmed, "!")
	if strings.Contains(trimmed, "://") {
		parsed, err := url.Parse(trimmed)
		if err != nil || parsed.Hostname() == "" {
			return "", "", false
		}
		name = communityNameFromPath(parsed.Path)
		if name == "" {
			return "", "", false
		}
		return name, strings.ToLower(parsed.Hostname()), true
	}
	trimmed = strings.TrimPrefix(trimmed, "m/")
	parts := strings.Split(trimmed, "@")
	if len(parts) == 2 && validCommunityName(parts[0]) && validCommunityHost(parts[1]) {
		return parts[0], strings.ToLower(parts[1]), true
	}
	if validCommunityName(trimmed) {
		return trimmed, "", true
	}
	return "", "", false
}

func communityNameFromPath(path string) string {
	segments := []string{}
	for _, segment := range strings.Split(path, "/") {
		if trimmed := strings.TrimSpace(segment); trimmed != "" {
			segments = append(segments, trimmed)
		}
	}
	if len(segments) == 0 {
		return ""
	}
	// Community pages look like /c/name or /m/name; the actor ID may also
	// point deeper, in which case the last meaningful segment still names it.
	candidate := segments[len(segments)-1]
	if !validCommunityName(candidate) {
		return ""
	}
	return candidate
}

func validCommunityName(name string) bool {
	if name == "" || len(name) > 100 {
		return false
	}
	for _, r := range name {
		if r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '_' || r == '-' {
			continue
		}
		return false
	}
	return true
}

func validCommunityHost(host string) bool {
	host = strings.ToLower(strings.TrimSpace(host))
	if host == "" || len(host) > 253 || strings.Contains(host, " ") || strings.Contains(host, "/") {
		return false
	}
	return strings.Contains(host, ".") || host == "localhost"
}

// CommunityTargetKey builds the stable destination key from the canonical
// community identity: "<provider>:community:<host>:<name>".
func CommunityTargetKey(provider, host, name string) string {
	return strings.ToLower(strings.TrimSpace(provider)) + ":community:" +
		strings.ToLower(strings.TrimSpace(host)) + ":" + strings.TrimSpace(name)
}

// CommunityDisplayRef renders the canonical "!name@host" handle.
func CommunityDisplayRef(name, host string) string {
	if host == "" {
		return "!" + name
	}
	return "!" + name + "@" + host
}

// ValidateCommunityPost enforces the shared community contract: a concrete
// community and an independently authored title. Provider adapters add their
// own representation rules on top.
func ValidateCommunityPost(provider, communityRef, title string) error {
	if strings.TrimSpace(communityRef) == "" {
		return fmt.Errorf("%s posts require a community: search, paste a community address, or choose a saved destination", provider)
	}
	_, host, ok := ParseCommunityRef(communityRef)
	if !ok || (host == "" && strings.Contains(communityRef, "@")) {
		return fmt.Errorf("%s community %q is not a valid community address (use !name@host or paste the community URL)", provider, communityRef)
	}
	if strings.TrimSpace(title) == "" {
		return fmt.Errorf("%s posts require a title written for that community", provider)
	}
	return nil
}

// communityTitle resolves the post title from the rendition title first,
// then the explicit per-destination setting.
func communityTitle(title string, settings map[string]interface{}) string {
	if trimmed := strings.TrimSpace(title); trimmed != "" {
		return trimmed
	}
	return settingString(settings, CommunitySettingTitle)
}

// communityBody resolves discussion text from the rendition content first,
// then the explicit per-destination setting.
func communityBody(content string, settings map[string]interface{}) string {
	if trimmed := strings.TrimSpace(content); trimmed != "" {
		return trimmed
	}
	return settingString(settings, CommunitySettingBody)
}

func communityAuthHeaders(token string) map[string]string {
	if strings.TrimSpace(token) == "" {
		return map[string]string{}
	}
	return map[string]string{headerAuthorization: bearerPrefix + token}
}

func communityJSONGet[T any](ctx context.Context, instanceURL, path string, query url.Values, token, label string) (T, error) {
	var zero T
	endpoint := strings.TrimRight(instanceURL, "/") + path
	if len(query) > 0 {
		endpoint += "?" + query.Encode()
	}
	body, err := DoRequest(ctx, http.MethodGet, endpoint, nil, communityAuthHeaders(token))
	if err != nil {
		return zero, fmt.Errorf("%s: %w", label, err)
	}
	var result T
	if err := json.Unmarshal(body, &result); err != nil {
		return zero, fmt.Errorf("decoding %s: %w", label, err)
	}
	return result, nil
}

func communityJSONPost[T any](ctx context.Context, instanceURL, path string, payload any, token, label string) (T, error) {
	var zero T
	data, err := json.Marshal(payload)
	if err != nil {
		return zero, fmt.Errorf("encoding %s: %w", label, err)
	}
	headers := communityAuthHeaders(token)
	headers[headerContentType] = contentTypeJSON
	body, err := DoRequest(ctx, http.MethodPost, strings.TrimRight(instanceURL, "/")+path, bytes.NewReader(data), headers)
	if err != nil {
		return zero, fmt.Errorf("%s: %w", label, err)
	}
	var result T
	if err := json.Unmarshal(body, &result); err != nil {
		return zero, fmt.Errorf("decoding %s: %w", label, err)
	}
	return result, nil
}

type communityResolveResponse[T any] struct {
	Community *T `json:"community"`
}

func resolveCommunity[T any](ctx context.Context, provider, instanceURL, path, token, ref, label string, identity func(T) CommunityIdentity) (CommunityIdentity, error) {
	queryAddress, err := communityResolveQuery(provider, ref)
	if err != nil {
		return CommunityIdentity{}, err
	}
	resolved, err := communityJSONGet[communityResolveResponse[T]](
		ctx, instanceURL, path, url.Values{"q": {queryAddress}}, token, label,
	)
	if err != nil {
		return CommunityIdentity{}, err
	}
	if resolved.Community == nil {
		return CommunityIdentity{}, fmt.Errorf("%s community %q was not found on this instance", provider, ref)
	}
	return identity(*resolved.Community), nil
}

func communityResolveQuery(provider, ref string) (string, error) {
	name, host, ok := ParseCommunityRef(ref)
	if !ok {
		return "", fmt.Errorf("%s community %q is not a valid community address", provider, ref)
	}
	if host != "" {
		return CommunityDisplayRef(name, host), nil
	}
	if !strings.Contains(ref, "://") {
		return "!" + name, nil
	}
	return ref, nil
}

func firstCommunityMediaURL(req *PublishRequest) string {
	if req == nil {
		return ""
	}
	for _, id := range req.PlatformMediaIDs {
		if trimmed := strings.TrimSpace(id); strings.HasPrefix(trimmed, "http") {
			return trimmed
		}
	}
	return ""
}

func communityCommentRef(provider string, postID int64, commentID string) string {
	return provider + ":" + strconv.FormatInt(postID, 10) + ":" + commentID
}

func replyToCommunityComment[T any](ctx context.Context, provider, instanceURL, path, contentField, token, commentID, message, label string, extractID func(T) int64) (string, error) {
	postID, parentID, err := splitCommunityCommentRef(provider, commentID)
	if err != nil {
		return "", err
	}
	response, err := communityJSONPost[T](ctx, instanceURL, path, map[string]any{
		contentField: strings.TrimSpace(message),
		"post_id":    postID,
		"parent_id":  parentID,
	}, token, label)
	if err != nil {
		return "", err
	}
	return communityCommentRef(provider, postID, strconv.FormatInt(extractID(response), 10)), nil
}

func splitCommunityCommentRef(provider, ref string) (int64, int64, error) {
	parts := strings.Split(strings.TrimSpace(ref), ":")
	if len(parts) != 3 || parts[0] != provider {
		return 0, 0, fmt.Errorf("%s reply reference is invalid", provider)
	}
	postID, postErr := strconv.ParseInt(parts[1], 10, 64)
	commentID, commentErr := strconv.ParseInt(parts[2], 10, 64)
	if postErr != nil || commentErr != nil || postID <= 0 || commentID <= 0 {
		return 0, 0, fmt.Errorf("%s reply reference is invalid", provider)
	}
	return postID, commentID, nil
}

const (
	lemmyAPIPath  = "/api/v3"
	pieFedAPIPath = "/api/alpha"
)

type communityPersonView struct {
	Person struct {
		ID int64 `json:"id"`
	} `json:"person"`
	Counts *struct {
		PersonID       *int64 `json:"person_id"`
		PostCount      *int64 `json:"post_count"`
		CommentCount   *int64 `json:"comment_count"`
		FollowerCount  *int64 `json:"follower_count"`
		FollowingCount *int64 `json:"following_count"`
	} `json:"counts"`
}

func (view communityPersonView) matches(personID int64) bool {
	return view.Person.ID == personID && (view.Counts == nil || view.Counts.PersonID == nil || *view.Counts.PersonID == personID)
}

func communityAccountAnalytics(ctx context.Context, instanceURL, api, token string, input AccountAnalyticsRequest) (AnalyticsValues, error) {
	site, err := communityJSONGet[struct {
		MyUser struct {
			LocalUserView communityPersonView `json:"local_user_view"`
		} `json:"my_user"`
	}](ctx, instanceURL, api+"/site", nil, token, "community account analytics")
	if err != nil {
		return nil, err
	}
	view := site.MyUser.LocalUserView
	personID := view.Person.ID
	if personID <= 0 {
		return nil, NewAnalyticsError(AnalyticsStatusPermissionRequired, "missing_authenticated_person")
	}
	id := strconv.FormatInt(personID, 10)
	if accountID := strings.TrimSpace(input.AccountID); accountID != "" && accountID != id {
		return nil, NewAnalyticsError(AnalyticsStatusFailed, "account_identity_mismatch")
	}
	// Some instances omit counts from /site. Query only the authenticated
	// person, limiting the accompanying post and comment lists on Lemmy.
	if view.Counts == nil {
		person, err := communityJSONGet[struct {
			PersonView communityPersonView `json:"person_view"`
		}](ctx, instanceURL, api+"/user", url.Values{"person_id": {id}, "limit": {"1"}}, token, "community person analytics")
		if err != nil {
			return nil, err
		}
		view = person.PersonView
	}
	if !view.matches(personID) {
		return nil, NewAnalyticsError(AnalyticsStatusFailed, "account_identity_mismatch")
	}
	values := AnalyticsValues{}
	if counts := view.Counts; counts != nil {
		addOptionalMetric(values, MetricPosts, counts.PostCount)
		// Comments written by this person are separate from post engagement.
		addOptionalMetric(values, "authored_comments", counts.CommentCount)
		if api == pieFedAPIPath {
			addOptionalMetric(values, MetricFollowers, counts.FollowerCount)
			addOptionalMetric(values, MetricFollowing, counts.FollowingCount)
		}
	}
	return values, nil
}

type communityPostView struct {
	Post struct {
		ID        int64  `json:"id"`
		CreatorID *int64 `json:"creator_id"`
		UserID    *int64 `json:"user_id"`
		Name      string `json:"name"`
		Title     string `json:"title"`
		Body      string `json:"body"`
		Published string `json:"published"`
		ActorID   string `json:"ap_id"`
		Deleted   bool   `json:"deleted"`
		Removed   bool   `json:"removed"`
	} `json:"post"`
	Creator struct {
		ID *int64 `json:"id"`
	} `json:"creator"`
	Counts struct {
		PostID   *int64 `json:"post_id"`
		Comments *int64 `json:"comments"`
		Upvotes  *int64 `json:"upvotes"`
	} `json:"counts"`
}

func (view *communityPostView) matchesAuthor(personID int64) bool {
	return (view.Creator.ID == nil || *view.Creator.ID == personID) &&
		(view.Post.CreatorID == nil || *view.Post.CreatorID == personID) &&
		(view.Post.UserID == nil || *view.Post.UserID == personID)
}

func communityContentAnalytics(ctx context.Context, instanceURL, path, token string, input ContentAnalyticsRequest) (AnalyticsValues, error) {
	total := AnalyticsValues{}
	for _, id := range uniqueNonEmpty(input.ExternalIDs) {
		postID, err := strconv.ParseInt(id, 10, 64)
		if err != nil || postID <= 0 {
			return nil, NewAnalyticsError(AnalyticsStatusFailed, "invalid_post_id")
		}
		response, err := communityJSONGet[struct {
			PostView communityPostView `json:"post_view"`
		}](ctx, instanceURL, path, url.Values{"id": {id}}, token, "community content analytics")
		if err != nil {
			return nil, err
		}
		view := response.PostView
		if view.Post.ID != postID || (view.Counts.PostID != nil && *view.Counts.PostID != postID) {
			return nil, NewAnalyticsError(AnalyticsStatusFailed, "post_identity_mismatch")
		}
		if id := strings.TrimSpace(input.AccountID); id != "" {
			personID, err := strconv.ParseInt(id, 10, 64)
			if err != nil || personID <= 0 || !view.matchesAuthor(personID) {
				return nil, NewAnalyticsError(AnalyticsStatusFailed, "account_identity_mismatch")
			}
		}
		if view.Post.Deleted || view.Post.Removed {
			return nil, unavailablePostError(id)
		}
		// Upvotes are approvals. Net score is not a like count.
		addOptionalMetric(total, MetricLikes, view.Counts.Upvotes)
		addOptionalMetric(total, MetricComments, view.Counts.Comments)
	}
	subtractOwnReplies(total, input.OwnReplyCount)
	return total, nil
}
