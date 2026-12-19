package api

import (
	"context"
	"net/http"
	"net/url"
)

// SocialAccount mirrors the served AccountResponse shape. The human
// table renderers select the columns they need; --json re-emits the full
// projection.
type SocialAccount struct {
	MessagingOnly          bool   `json:"messaging_only,omitempty"`
	PublishingBackend      string `json:"publishing_backend,omitempty"`
	ZernioManaged          bool   `json:"zernio_managed,omitempty"`
	ID                     string `json:"id"`
	Slug                   string `json:"slug"`
	Platform               string `json:"platform"`
	AccountID              string `json:"account_id"`
	AccountKind            string `json:"account_kind,omitempty"`
	Alias                  string `json:"alias,omitempty"`
	AccountUsername        string `json:"account_username"`
	AccountAvatarURL       string `json:"account_avatar_url"`
	InstanceURL            string `json:"instance_url"`
	IsActive               bool   `json:"is_active"`
	ThreadRepliesSupported bool   `json:"thread_replies_supported"`
	// messaging_supported and messages_enabled are deprecated
	// compatibility shims (use GET /account-features), but the server
	// still sends them, so --json projects them.
	MessagingSupported     bool   `json:"messaging_supported"`
	MessagesEnabled        bool   `json:"messages_enabled"`
	LimitProfile           string `json:"limit_profile,omitempty"`
	CapabilityCheckedAt    string `json:"capability_checked_at,omitempty"`
	FediverseSoftware      string `json:"fediverse_software,omitempty"`
	GrantDestinationCount  int    `json:"grant_destination_count"`
	SharedGrant            bool   `json:"shared_grant"`
	ProviderInstallationID string `json:"provider_installation_id,omitempty"`
}

type UpdateAccountInput struct {
	Alias *string `json:"alias,omitempty"`
	Slug  string  `json:"slug"`
}

func (c *Client) ListAccounts(ctx context.Context, workspaceID string) ([]SocialAccount, error) {
	return getList[SocialAccount](ctx, c, "/api/v1/accounts", url.Values{"workspace_id": {workspaceID}})
}

func (c *Client) UpdateAccount(ctx context.Context, accountID string, in UpdateAccountInput) (*SocialAccount, error) {
	return doJSON[SocialAccount](ctx, c, http.MethodPatch, "/api/v1/accounts/"+url.PathEscape(accountID), in)
}

// DisconnectAccount deactivates a connected social account.
func (c *Client) DisconnectAccount(ctx context.Context, accountID string) error {
	return c.DeleteJSON(ctx, "/api/v1/accounts/"+url.PathEscape(accountID), nil)
}
