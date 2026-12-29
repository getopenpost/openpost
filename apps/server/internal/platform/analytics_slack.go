package platform

import (
	"context"
	"errors"
	"math"
	"net/http"
	"strings"
	"time"
)

const (
	slackReactionsScope = "reactions:read"
	slackScopeNotice    = "Reconnect the channel with a Slack bot that has reactions:read. Reinstall the app if you change its scopes."
)

func (*SlackAdapter) AnalyticsSupport() AnalyticsSupport {
	return AnalyticsSupport{Account: true, Content: true}
}

func (s *SlackAdapter) AnalyticsSupportForAccount(input AnalyticsAccountContext) AnalyticsSupport {
	if !slackAnalyticsAccount(input.AccountID, input.CapabilityState) {
		return AnalyticsSupport{}
	}
	support := s.AnalyticsSupport()
	// Bot connections don't store OAuth scopes. Requiring a content scope
	// on the whole account would also block conversations.info.
	if input.CapabilityState["slack_reactions_read"] != "true" {
		support.ContentOptionalScopes = []string{slackReactionsScope}
		support.ContentScopeNotice = slackScopeNotice
	}
	return support
}

func slackAnalyticsAccount(channel string, state map[string]string) bool {
	team, user, _ := strings.Cut(state["slack_bot"], ":")
	return slackChannelID.MatchString(channel) && team != "" && user != "" && !strings.Contains(user, ":")
}

func (*SlackAdapter) AnalyticsFailureMessage(status AnalyticsStatus, code string) string {
	if status == AnalyticsStatusPermissionRequired {
		switch code {
		case slackReactionsScope:
			return slackScopeNotice
		case "slack_channel_scope":
			return "Grant the Slack bot channels:read for public channels or groups:read for private channels, then reinstall the app and reconnect."
		case "slack_not_in_channel":
			return "Invite the Slack bot back to this channel."
		}
	}
	return ""
}

func (*SlackAdapter) FetchAccountAnalytics(ctx context.Context, token string, input AccountAnalyticsRequest) (AnalyticsValues, error) {
	if !slackAnalyticsAccount(input.AccountID, input.CapabilityState) {
		return nil, NewAnalyticsError(AnalyticsStatusUnsupported, "slack_channel_unverified")
	}
	var response slackChannelResponse
	headers, err := slackRequest(ctx, token, http.MethodGet, "conversations.info?channel="+input.AccountID+"&include_num_members=true", nil, &response)
	if err != nil || !response.success() {
		return nil, response.analyticsError(headers, err, "")
	}
	if !response.matches(input.AccountID) {
		return nil, NewAnalyticsError(AnalyticsStatusNotFound, "slack_channel_mismatch")
	}
	if !response.Channel.IsMember {
		return nil, NewAnalyticsError(AnalyticsStatusPermissionRequired, "slack_not_in_channel")
	}
	count := response.Channel.NumMembers
	if count == nil {
		return nil, NewAnalyticsError(AnalyticsStatusPending, "slack_member_count_unavailable")
	}
	if *count < 0 {
		return nil, NewAnalyticsError(AnalyticsStatusFailed, "slack_invalid_count")
	}
	return AnalyticsValues{MetricMembers: *count}, nil
}

type slackAnalyticsMessage struct {
	Type, TS, Team, User string
	BotID                string `json:"bot_id"`
	ThreadTS             string `json:"thread_ts"`
	ReplyCount           *int64 `json:"reply_count"`
	Reactions            []struct{ Count *int64 }
}

func (m slackAnalyticsMessage) matches(ts string, state map[string]string) bool {
	team, user, _ := strings.Cut(state["slack_bot"], ":")
	if m.Type != "message" || m.TS != ts || (m.ThreadTS != "" && m.ThreadTS != ts) || (m.Team != "" && m.Team != team) {
		return false
	}
	// A bot message can identify its author by user ID, bot ID, or both.
	bot := state["slack_bot_id"]
	if (m.User != "" && m.User != user) || (m.BotID != "" && bot != "" && m.BotID != bot) {
		return false
	}
	return m.User == user || (bot != "" && m.BotID == bot)
}

func (*SlackAdapter) FetchContentAnalytics(ctx context.Context, token string, input ContentAnalyticsRequest) (AnalyticsValues, error) {
	if !slackAnalyticsAccount(input.AccountID, input.CapabilityState) {
		return nil, NewAnalyticsError(AnalyticsStatusUnsupported, "slack_channel_unverified")
	}
	if input.CapabilityState["slack_reactions_read"] != "true" {
		return nil, NewAnalyticsError(AnalyticsStatusPermissionRequired, slackReactionsScope)
	}
	// Slack publishes one top-level message per rendition. A timestamp is
	// unique only within its channel. Never enumerate the channel's history.
	if len(input.ExternalIDs) != 1 || !slackTS.MatchString(input.ExternalIDs[0]) {
		return nil, NewAnalyticsError(AnalyticsStatusNotFound, "slack_invalid_timestamp")
	}
	ts := input.ExternalIDs[0]
	var response struct {
		slackResponse
		Type, Channel string
		Message       slackAnalyticsMessage
	}
	headers, err := slackRequest(ctx, token, http.MethodGet, "reactions.get?channel="+input.AccountID+"&timestamp="+ts, nil, &response)
	if err != nil || !response.success() {
		return nil, response.analyticsError(headers, err, ts)
	}
	if response.Type != "message" || response.Channel != input.AccountID || !response.Message.matches(ts, input.CapabilityState) {
		return nil, NewAnalyticsError(AnalyticsStatusNotFound, "slack_message_mismatch")
	}
	return response.Message.metrics()
}

func (m slackAnalyticsMessage) metrics() (AnalyticsValues, error) {
	values := AnalyticsValues{}
	if m.Reactions != nil {
		// Slack may truncate the users array. Each emoji's count is complete.
		var total int64
		for _, reaction := range m.Reactions {
			if reaction.Count == nil || *reaction.Count < 0 || *reaction.Count > math.MaxInt64-total {
				return nil, NewAnalyticsError(AnalyticsStatusFailed, "slack_invalid_count")
			}
			total += *reaction.Count
		}
		values[MetricReactions] = total
	}
	if m.ReplyCount != nil {
		if *m.ReplyCount < 0 {
			return nil, NewAnalyticsError(AnalyticsStatusFailed, "slack_invalid_count")
		}
		values[MetricComments] = *m.ReplyCount
	}
	if len(values) == 0 {
		return nil, NewAnalyticsError(AnalyticsStatusPending, "slack_message_metrics_unavailable")
	}
	return values, nil
}

func slackAnalyticsRequestError(err error) error {
	var failure *HTTPError
	if errors.As(err, &failure) {
		switch failure.StatusCode {
		case http.StatusTooManyRequests:
			return &AnalyticsError{Status: AnalyticsStatusRateLimited, Code: "slack_rate_limited", RetryAfter: failure.RetryAfter}
		case http.StatusUnauthorized, http.StatusForbidden:
			return NewAnalyticsError(AnalyticsStatusPermissionRequired, "slack_access_denied")
		case http.StatusNotFound, http.StatusGone:
			return NewAnalyticsError(AnalyticsStatusNotFound, "slack_not_found")
		}
	}
	return NewAnalyticsError(AnalyticsStatusFailed, "slack_request_failed")
}

func (r slackResponse) analyticsError(headers http.Header, err error, ts string) error {
	if err != nil {
		return slackAnalyticsRequestError(err)
	}
	if r.OK == nil || *r.OK {
		return NewAnalyticsError(AnalyticsStatusFailed, "slack_request_failed")
	}
	// Slack also reports application errors with HTTP 200. Only use known
	// codes, never a provider-supplied diagnostic or the original response.
	switch r.Error {
	case "ratelimited", "rate_limited":
		return &AnalyticsError{Status: AnalyticsStatusRateLimited, Code: "slack_rate_limited", RetryAfter: ParseRetryAfter(headers.Get("Retry-After"), time.Now())}
	case "missing_scope":
		if ts != "" {
			return NewAnalyticsError(AnalyticsStatusPermissionRequired, slackReactionsScope)
		}
		return NewAnalyticsError(AnalyticsStatusPermissionRequired, "slack_channel_scope")
	case "not_in_channel":
		return NewAnalyticsError(AnalyticsStatusPermissionRequired, "slack_not_in_channel")
	case "invalid_auth", "account_inactive", "not_authed", "token_revoked", "token_expired", "no_permission", "not_allowed_token_type", "team_access_not_granted":
		return NewAnalyticsError(AnalyticsStatusPermissionRequired, "slack_access_denied")
	case "channel_not_found":
		return NewAnalyticsError(AnalyticsStatusNotFound, "slack_channel_not_found")
	case "message_not_found":
		if ts != "" {
			return unavailablePostError(ts)
		}
	}
	return NewAnalyticsError(AnalyticsStatusFailed, "slack_request_failed")
}
