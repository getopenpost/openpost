package zernio

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/openpost/backend/internal/platform"
)

// FeatureAccess is the intersection of key permissions and connected-account
// grants at discovery. Persist only this projection, never the verify response.
type FeatureAccess struct {
	Analytics              string `json:"zernio_analytics,omitempty"`
	Comments               string `json:"zernio_comments,omitempty"`
	Messages               string `json:"zernio_messages,omitempty"`
	LinkedInOrganizationID string `json:"zernio_linkedin_organization_id,omitempty"`
}

const (
	read  = "read"
	write = "write"
)

func (a access) level(group, area string, scopes map[string]string) string {
	if slices.Contains(a.DisabledResourceGroups, group) {
		return ""
	}
	// Some networks don't report granular OAuth scopes. A reported missing
	// grant must take precedence over general access to the API resource.
	grant, reported := scopes[area]
	if reported && grant != "granted" {
		if scopes[area+"_read"] == "granted" {
			return read
		}
		return ""
	}
	if slices.Contains(a.ReadOnlyResourceGroups, group) || (!reported && scopes[area+"_read"] == "granted") {
		return read
	}
	return write
}

func (a access) features(scopes map[string]string, analytics, messaging bool) FeatureAccess {
	f := FeatureAccess{Comments: a.level("engagement", "comments", scopes)}
	if analytics && a.level("analytics", "analytics", scopes) != "" {
		f.Analytics = read
	}
	if messaging {
		f.Messages = a.level("messages", "messaging", scopes)
	}
	return f
}

type AccountState struct {
	ProfileID string
	FeatureAccess
}

// Features never holds a decrypted key. Every operation, including the final
// write after a lookup, checks the current account and credential again.
type Features struct {
	client                 *Client
	network, account, user string
	state                  AccountState
	credential             func(context.Context) (string, error)
	reject                 func(context.Context, string)
}

func (c *Client) Features(provider, account, user string, state AccountState, credential func(context.Context) (string, error), reject func(context.Context, string)) *Features {
	return &Features{c, remoteNetwork(provider), account, user, state, credential, reject}
}

func (f *Features) UsesProviderToken() bool { return false }

func (f *Features) call(ctx context.Context, method, path string, body, out any) error {
	var idempotency string
	if method == http.MethodPost && !strings.HasPrefix(path, "/reviews/") {
		idempotency = platform.WriteKey(ctx)
		if idempotency == "" {
			return errRequest
		}
	}
	key, err := f.credential(ctx)
	if err != nil {
		return err
	}
	_, err = f.client.call(ctx, key, method, path, idempotency, body, out)
	if errors.Is(err, ErrUnauthorized) {
		f.reject(ctx, key)
	}
	if err != nil {
		return err
	}
	// Detect echoed secrets after decoding escapes, including in free text.
	encoded, err := json.Marshal(out)
	if err != nil || bytes.Contains(encoded, []byte(key)) {
		return errResponse
	}
	return nil
}

func (f *Features) get(ctx context.Context, path string, out any) error {
	return f.call(ctx, http.MethodGet, path, nil, out)
}

type pagination struct {
	NextCursor string
	HasMore    bool
}

func (p pagination) valid(previous string) bool {
	if p.HasMore {
		return strings.TrimSpace(p.NextCursor) != "" && len(p.NextCursor) <= 4096 && p.NextCursor != previous
	}
	return p.NextCursor == ""
}

func (f *Features) hasAnalyticsIdentity() bool {
	return identifier.MatchString(f.account) && identifier.MatchString(f.state.ProfileID) && socialIdentifier.MatchString(f.user)
}

func (f *Features) AnalyticsSupport() platform.AnalyticsSupport {
	if f.state.Analytics == read && f.hasAnalyticsIdentity() {
		switch f.network {
		case "googlebusiness":
			return platform.AnalyticsSupport{Account: true}
		case "instagram", "facebook", "linkedin", "twitter", "threads", "bluesky", "tiktok", "youtube", "pinterest":
			return platform.AnalyticsSupport{Account: true, Content: true}
		}
	}
	return platform.AnalyticsSupport{}
}

func (f *Features) EngagementSupport() platform.EngagementSupport {
	if f.state.Comments == "" {
		return platform.EngagementSupport{}
	}
	canWrite := f.state.Comments == write
	support := platform.EngagementSupport{Enabled: true, CanReply: canWrite, CanDelete: canWrite}
	switch f.network {
	case "instagram", "facebook", "twitter", "tiktok":
		support.CanHide, support.CanLike = canWrite, canWrite
	case "linkedin":
		support.CanLike = canWrite
	case "threads":
		support.CanHide = canWrite
	case "youtube", "bluesky":
	default:
		return platform.EngagementSupport{}
	}
	return support
}

func (f *Features) MessagingSupport() platform.MessagingSupport {
	if f.state.Messages == "" {
		return platform.MessagingSupport{}
	}
	support := platform.MessagingSupport{Enabled: true, CanSend: f.state.Messages == write, RequiresOptIn: true, ConversationModel: "direct_message"}
	switch f.network {
	case "instagram", "facebook", "whatsapp":
		support.ReplyWindow = 24 * time.Hour
	case "tiktok":
		support.ReplyWindow = 48 * time.Hour
	case "twitter", "bluesky", "telegram", "slack":
	default:
		return platform.MessagingSupport{}
	}
	return support
}

func (f *Features) matches(account, network string) bool {
	return account == f.account && network == f.network && !strings.ContainsAny(account, "/:")
}
