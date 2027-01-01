package platform

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/openpost/backend/internal/providerlimits"
	"github.com/openpost/backend/internal/weblink"
)

// SlackAdapter uses an operator-supplied bot token and one fixed channel per
// destination. Messages cannot override the channel or impersonate a sender.
type SlackAdapter struct{ BaseAdapter }

var (
	slackChannelID = regexp.MustCompile(`^[CG][A-Z0-9]{5,31}$`)
	slackTS        = regexp.MustCompile(`^[0-9]{1,16}\.[0-9]{6}$`)
	errSlack       = errors.New("could not verify the Slack response")
)

func (*SlackAdapter) AuthorizationGrantDescriptor() AuthorizationGrantDescriptor {
	return AuthorizationGrantDescriptor{ProjectID: "slack-channel-bot", ExecutionMode: ConnectionModeBot, Evidence: map[string]string{"protocol": "bot", "exchange": "bot_token"}}
}

func (*SlackAdapter) ExchangeCode(context.Context, string, map[string]string) (*TokenResult, error) {
	return nil, errors.New("slack uses a bot token")
}

func (*SlackAdapter) UploadMedia(context.Context, string, string, string, io.Reader) (string, error) {
	return "", errors.New("slack channel publishing supports text")
}

func slackRequest(ctx context.Context, token, method, path string, body io.Reader, out any) (http.Header, error) {
	if !strings.HasPrefix(token, "xoxb-") || strings.ContainsAny(token, " \r\n\t") {
		return nil, errSlack
	}
	// Keep the scope and retry headers without following credentialed redirects.
	client := *httpClient
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	data, headers, err := sendProviderRequest(ctx, &client, method, "https://slack.com/api/"+path, body, map[string]string{headerAuthorization: bearerPrefix + token, headerContentType: contentTypeJSON})
	var failure *HTTPError
	if errors.As(err, &failure) {
		return nil, &HTTPError{StatusCode: failure.StatusCode, RetryAfter: failure.RetryAfter}
	}
	if err != nil || json.Unmarshal(data, out) != nil {
		return nil, errSlack
	}
	encoded, err := json.Marshal(out)
	if err != nil || bytes.Contains(encoded, []byte(token)) {
		return nil, errSlack
	}
	return headers, nil
}

func (*SlackAdapter) GetProfile(ctx context.Context, token string) (*UserProfile, error) {
	var result struct {
		OK     bool
		TeamID string `json:"team_id"`
		UserID string `json:"user_id"`
		BotID  string `json:"bot_id"`
		User   string
	}
	_, err := slackRequest(ctx, token, http.MethodPost, "auth.test", nil, &result)
	if err != nil || !result.OK || result.TeamID == "" || result.UserID == "" {
		return nil, errSlack
	}
	id := result.TeamID + ":" + result.UserID
	state := map[string]string{"slack_bot": id}
	if result.BotID != "" {
		state["slack_bot_id"] = result.BotID
	}
	return &UserProfile{ID: id, Username: result.User, CapabilityState: state}, nil
}

type slackResponse struct {
	OK    *bool
	Error string
}

func (r slackResponse) success() bool {
	return r.OK != nil && *r.OK && r.Error == ""
}

type slackChannelResponse struct {
	slackResponse
	Channel struct {
		ID, Name   string
		IsMember   bool   `json:"is_member"`
		IsArchived bool   `json:"is_archived"`
		IsChannel  bool   `json:"is_channel"`
		IsGroup    bool   `json:"is_group"`
		IsMPIM     bool   `json:"is_mpim"`
		NumMembers *int64 `json:"num_members"`
	}
}

func (r slackChannelResponse) matches(channel string) bool {
	c := r.Channel
	return c.ID == channel && (c.IsChannel || c.IsGroup) && !c.IsMPIM && !c.IsArchived
}

func (s *SlackAdapter) Channel(ctx context.Context, token, channel string) (*UserProfile, error) {
	if !slackChannelID.MatchString(channel) {
		return nil, errSlack
	}
	bot, err := s.GetProfile(ctx, token)
	if err != nil {
		return nil, err
	}
	var response slackChannelResponse
	headers, err := slackRequest(ctx, token, http.MethodGet, "conversations.info?channel="+channel, nil, &response)
	c := response.Channel
	if err != nil || !response.success() || !response.matches(channel) || c.Name == "" || !c.IsMember {
		return nil, errSlack
	}
	if len(MissingAnalyticsScopes(headers.Get("X-OAuth-Scopes"), []string{slackReactionsScope})) == 0 {
		bot.CapabilityState["slack_reactions_read"] = "true"
	}
	return &UserProfile{ID: c.ID, Username: "#" + c.Name, CapabilityState: bot.CapabilityState}, nil
}

func invalidSlackMessage(channel string, req *PublishRequest) bool {
	return !slackChannelID.MatchString(channel) || req == nil || strings.TrimSpace(req.Content) == "" || len(req.Media) > 0 || len(req.PlatformMediaIDs) > 0 || req.ReplyToID != "" || utf8.RuneCountInString(req.Content) > providerlimits.SlackTextLimit
}

func (*SlackAdapter) Publish(ctx context.Context, token, channel string, req *PublishRequest) (PublishResult, error) {
	if invalidSlackMessage(channel, req) {
		return PublishResult{}, errors.New("slack requires a channel and a text message of at most 40000 characters")
	}
	// Plain text keeps shared post copy from notifying a Slack user or channel.
	body, _ := json.Marshal(map[string]any{"channel": channel, "text": req.Content, "mrkdwn": false, "parse": "none", "unfurl_links": false, "unfurl_media": false})
	prepared := PublishResult{SubmissionState: PublishSubmissionUnknown, RetrySafety: PublishRetryNever, ProviderState: "slack_message"}
	if err := req.BeginWrite(prepared); err != nil {
		return PublishResult{}, err
	}
	var sent struct {
		OK                 *bool
		Channel, TS, Error string
	}
	if _, err := slackRequest(ctx, token, http.MethodPost, "chat.postMessage", bytes.NewReader(body), &sent); err != nil {
		if ErrorProvesRefusal(err) {
			return prepared, err
		}
		return prepared, errSlack
	}
	if sent.OK != nil && !*sent.OK && slackRejectedMessage(sent.Error) {
		return RefusedResult(prepared), errors.New("slack rejected this message, check the bot scope and channel membership")
	}
	if sent.OK == nil || !*sent.OK || sent.Channel != channel || !slackTS.MatchString(sent.TS) {
		return prepared, errSlack
	}
	result := AcceptedPublishResult(sent.TS)
	if err := req.Checkpoint(result); err != nil {
		return result, err
	}
	result.ExternalURL = weblink.Clean(slackPermalink(ctx, token, channel, sent.TS))
	return result, nil
}

// Slack can report ok:false after a partial write (internal_error or
// fatal_error). Only a definite refusal permits another attempt.
func slackRejectedMessage(code string) bool {
	switch code {
	case "not_in_channel", "channel_not_found", "is_archived", "no_permission", "restricted_action",
		"restricted_action_read_only_channel", "restricted_action_thread_only_channel", "ekm_access_denied",
		"invalid_auth", "account_inactive", "missing_scope", "not_authed", "token_revoked", "token_expired",
		"msg_too_long", "no_text", "invalid_arguments", "ratelimited":
		return true
	}
	return false
}

func slackPermalink(ctx context.Context, token, channel, ts string) string {
	var result struct {
		OK                 bool
		Channel, Permalink string
	}
	if _, err := slackRequest(ctx, token, http.MethodGet, "chat.getPermalink?channel="+channel+"&message_ts="+ts, nil, &result); err != nil || !result.OK || result.Channel != channel {
		return ""
	}
	u, err := url.Parse(result.Permalink)
	if err != nil || u.Scheme != "https" || u.User != nil || !strings.HasSuffix(u.Hostname(), ".slack.com") || u.Path != "/archives/"+channel+"/p"+strings.ReplaceAll(ts, ".", "") {
		return ""
	}
	return "https://" + u.Hostname() + u.Path
}

func (s *SlackAdapter) RefreshAccountMetadata(ctx context.Context, token string, input AccountMetadataRequest) (*UserProfile, error) {
	return s.Channel(ctx, token, input.AccountID)
}
