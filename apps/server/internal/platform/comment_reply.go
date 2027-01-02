package platform

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strings"
)

// publishCommentReply answers a comment on a network where the answer is a
// post of its own. Callers entered their write fence before, so an answer that
// stops ahead of the adapter's irreversible call says that nothing was sent.
func publishCommentReply(ctx context.Context, publisher Publisher, accessToken, accountID, commentID, message string) (string, error) {
	started := false
	req := &PublishRequest{Content: message, ReplyToID: commentID, AnswersComment: true}
	req.SetWriteFence(func(PublishResult) error {
		started = true
		return nil
	}, nil)
	result, err := publisher.Publish(ctx, accessToken, accountID, req)
	if err != nil && !started {
		return "", NotSent(err)
	}
	return result.ExternalID, err
}

// compatCommentAudience keeps an answer with the people who can read the
// comment. Servers publish to everyone unless a post says otherwise. It
// returns who wrote the comment.
func compatCommentAudience(ctx context.Context, instanceURL, accessToken, provider string, req *PublishRequest, form url.Values) (mastodonMentionAccount, error) {
	body, err := DoRequest(ctx, http.MethodGet, instanceURL+"/api/v1/statuses/"+url.PathEscape(req.ReplyToID), nil, map[string]string{
		headerAuthorization: bearerPrefix + accessToken,
	})
	if err != nil {
		return mastodonMentionAccount{}, fmt.Errorf("loading the comment from %s: %w", provider, err)
	}
	var comment struct {
		Visibility string                 `json:"visibility"`
		Account    mastodonMentionAccount `json:"account"`
	}
	if err := json.Unmarshal(body, &comment); err != nil {
		return mastodonMentionAccount{}, fmt.Errorf("decoding the comment from %s: %w", provider, err)
	}
	if comment.Visibility == "" || comment.Account.ID == "" {
		return mastodonMentionAccount{}, fmt.Errorf("%s did not say who can read this comment", provider)
	}
	if settingString(req.Settings, "visibility") == "" {
		form.Set("visibility", comment.Visibility)
	}
	return comment.Account, nil
}

// mastodonMentions finds the people a post mentions by Mastodon's own rule.
var mastodonMentions = regexp.MustCompile(`(?i)(?:^|[^=/\pL\pN_])@([a-z0-9_]+(?:[.-]+[a-z0-9_]+)*(?:@[\pL\pN_]+(?:[.-]+[\pL\pN_]+)*)?)`)

// withMastodonMention makes sure that a post reaches one person, because
// Mastodon tells only the people a post mentions about it.
func withMastodonMention(text, acct string) string {
	for _, mention := range mastodonMentions.FindAllStringSubmatch(text, -1) {
		if strings.EqualFold(mention[1], acct) {
			return text
		}
	}
	return "@" + acct + " " + text
}
