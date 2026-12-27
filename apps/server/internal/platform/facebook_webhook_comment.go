package platform

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
)

const (
	facebookWebhookCommentFields          = "id,message,created_time,from{id,name,picture},parent{id},is_hidden,can_comment,can_hide,can_remove,permalink_url,attachment,object{id}"
	facebookWebhookCommentFallbackFields  = "id,message,created_time,from{id,name,picture},parent{id},is_hidden,can_comment,can_hide,can_remove,permalink_url,attachment"
	facebookWebhookPostFields             = "id,permalink_url,from,attachments{target,subattachments{target}}"
	facebookWebhookPostNodeSafeFields     = "id,from,permalink_url"
	facebookWebhookPostLinkFallbackFields = "id,from,link"
)

var facebookWebhookNodeIDPattern = regexp.MustCompile(`^[A-Za-z0-9_.-]+$`)

// FacebookWebhookCommentReader hydrates signed Facebook Page feed comment
// events for posts published outside OpenPost, verifying Page ownership and
// extracting attachment target aliases for post identity matching.
type FacebookWebhookCommentReader interface {
	ReadFacebookWebhookComment(ctx context.Context, accessToken, pageID, commentID, postID string) (Comment, string, []string, error)
}

var _ FacebookWebhookCommentReader = (*FacebookAdapter)(nil)

type facebookWebhookGraphComment struct {
	facebookGraphComment
	PermalinkURL string `json:"permalink_url"`
	Object       *struct {
		ID string `json:"id"`
	} `json:"object"`
}

type facebookWebhookGraphPost struct {
	nativeGraphPost
	Link string `json:"link"`
}

func (f *FacebookAdapter) ReadFacebookWebhookComment(
	ctx context.Context,
	accessToken, pageID, commentID, postID string,
) (Comment, string, []string, error) {
	pageID = strings.TrimSpace(pageID)
	commentID = strings.TrimSpace(commentID)
	postID = strings.TrimSpace(postID)
	if !isValidFacebookWebhookNodeID(pageID) || !isValidFacebookWebhookNodeID(commentID) || !isValidFacebookWebhookNodeID(postID) {
		return Comment{}, "", nil, errors.New("facebook webhook comment requires valid page, comment, and post IDs")
	}

	headers := bearerHeaders(accessToken)
	commentBody, err := f.fetchFacebookWebhookNode(ctx, commentID, headers, facebookWebhookCommentFields, facebookWebhookCommentFallbackFields)
	if err != nil {
		return Comment{}, "", nil, fmt.Errorf("fetching facebook webhook comment: %w", err)
	}
	var remote facebookWebhookGraphComment
	if err := json.Unmarshal(commentBody, &remote); err != nil {
		return Comment{}, "", nil, fmt.Errorf("decoding facebook webhook comment: %w", err)
	}
	if strings.TrimSpace(remote.ID) != commentID || strings.TrimSpace(remote.CreatedTime) == "" {
		return Comment{}, "", nil, errors.New("comment identity or creation time is unavailable from Facebook")
	}

	postBody, err := f.fetchFacebookWebhookNode(ctx, postID, headers, facebookWebhookPostFields, facebookWebhookPostNodeSafeFields, facebookWebhookPostLinkFallbackFields)
	if err != nil {
		return Comment{}, "", nil, fmt.Errorf("fetching facebook webhook post: %w", err)
	}
	var post facebookWebhookGraphPost
	if err := json.Unmarshal(postBody, &post); err != nil {
		return Comment{}, "", nil, fmt.Errorf("decoding facebook webhook post: %w", err)
	}
	if strings.TrimSpace(post.PermalinkURL) == "" && strings.TrimSpace(post.Link) != "" {
		post.PermalinkURL = strings.TrimSpace(post.Link)
	}
	if strings.TrimSpace(post.ID) != postID {
		return Comment{}, "", nil, errors.New("facebook webhook post identity mismatch")
	}
	if strings.TrimSpace(post.From.ID) != pageID {
		return Comment{}, "", nil, errors.New("facebook webhook comment belongs to a post not owned by the connected page")
	}

	postAliases := dedupeFacebookPostAliases(postID, nativeGraphIdentityAliases(providerFacebook, post.nativeGraphPost))
	if remote.Object != nil {
		if objectID := strings.TrimSpace(remote.Object.ID); objectID != "" {
			if !matchesFacebookPostIdentity(pageID, postID, objectID, postAliases) {
				return Comment{}, "", nil, errors.New("facebook webhook comment does not belong to the referenced post")
			}
			if objectID != postID && !slices.Contains(postAliases, objectID) {
				postAliases = append(postAliases, objectID)
			}
		}
	}

	comment := facebookCommentFromGraph(remote.facebookGraphComment, pageID, "", postID)
	permalink := firstSafeContentURL(post.PermalinkURL, remote.PermalinkURL)
	return comment, permalink, postAliases, nil
}

func (f *FacebookAdapter) fetchFacebookWebhookNode(
	ctx context.Context,
	nodeID string,
	headers map[string]string,
	fieldSets ...string,
) ([]byte, error) {
	var lastErr error
	escapedID := url.PathEscape(nodeID)
	for index, fields := range fieldSets {
		endpoint := f.graphURL(escapedID) + "?" + url.Values{"fields": {fields}}.Encode()
		body, err := doMetaRequest(ctx, http.MethodGet, endpoint, nil, headers)
		if err == nil {
			return body, nil
		}
		lastErr = err
		if index == len(fieldSets)-1 || !isFacebookGraphFieldError(err) {
			break
		}
	}
	return nil, metaCommentReadError(lastErr)
}

func isFacebookGraphFieldError(err error) bool {
	var providerErr *HTTPError
	return errors.As(err, &providerErr) &&
		providerErr.StatusCode == http.StatusBadRequest &&
		(providerErr.Code == "100" || providerErr.Code == "meta:100") &&
		providerErr.Subcode == ""
}

func matchesFacebookPostIdentity(pageID, postID, objectID string, aliases []string) bool {
	pageID = strings.TrimSpace(pageID)
	postID = strings.TrimSpace(postID)
	objectID = strings.TrimSpace(objectID)
	if objectID == "" {
		return false
	}
	matches := func(a, b string) bool {
		if a == "" || b == "" {
			return false
		}
		if a == b {
			return true
		}
		if pageID == "" {
			return false
		}
		prefix := pageID + "_"
		return a == prefix+b || b == prefix+a
	}
	if matches(objectID, postID) {
		return true
	}
	for _, alias := range aliases {
		if matches(objectID, strings.TrimSpace(alias)) {
			return true
		}
	}
	return false
}

func isValidFacebookWebhookNodeID(id string) bool {
	return id != "" && len(id) <= 256 && id != "." && id != ".." && facebookWebhookNodeIDPattern.MatchString(id)
}

func dedupeFacebookPostAliases(postID string, raw []string) []string {
	aliases := make([]string, 0, len(raw))
	seen := map[string]struct{}{postID: {}}
	for _, id := range raw {
		id = strings.TrimSpace(id)
		if id == "" {
			continue
		}
		if _, exists := seen[id]; exists {
			continue
		}
		seen[id] = struct{}{}
		aliases = append(aliases, id)
	}
	return aliases
}

func firstSafeContentURL(candidates ...string) string {
	for _, candidate := range candidates {
		trimmed := strings.TrimSpace(candidate)
		if IsSafeContentURL(trimmed) {
			return trimmed
		}
	}
	return ""
}
