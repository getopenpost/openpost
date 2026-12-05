package platform

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"

	"github.com/openpost/backend/internal/textutil"
)

// A config_id also supports legacy Facebook Login for Business user tokens.
// Inspect the token once during exchange; its lifetime does not identify the flow.
func (i *InstagramAdapter) configuredLoginConnectionType(ctx context.Context, accessToken string) (string, error) {
	query := url.Values{
		"input_token":         {accessToken},
		oauthParamAccessToken: {i.clientID + "|" + i.clientSecret},
	}
	body, err := doMetaRequest(ctx, http.MethodGet, i.graphURL("debug_token")+"?"+query.Encode(), nil, nil)
	if err != nil {
		return "", fmt.Errorf("instagram configured login token inspection: %w", err)
	}
	var response struct {
		Data struct {
			AppID   string `json:"app_id"`
			IsValid bool   `json:"is_valid"`
			Type    string `json:"type"`
		} `json:"data"`
		Error json.RawMessage `json:"error"`
	}
	if err := json.Unmarshal(body, &response); err != nil {
		return "", fmt.Errorf("decoding Instagram configured login token inspection: %w", err)
	}
	if err := metaGraphEmbeddedError(response.Error); err != nil {
		return "", fmt.Errorf("instagram configured login token inspection: %w", err)
	}
	if !response.Data.IsValid || response.Data.AppID != i.clientID {
		return "", fmt.Errorf("instagram configured login token is invalid for this app")
	}
	switch response.Data.Type {
	case "USER":
		return "facebook_login", nil
	case "SYSTEM_USER":
		return "unified_login", nil
	default:
		return "", fmt.Errorf("instagram configured login returned an unsupported token type")
	}
}

// Only a token that exchange classified as a system-user grant uses Unified
// Login discovery. An unclassified token keeps the Page-linked flow.
func (i *InstagramAdapter) usesUnifiedLogin(token *TokenResult) bool {
	return i.configID != "" && !i.instagramLogin && token != nil && token.Extra["connection_type"] == "unified_login"
}

// Unified Login returns a business-integration system-user token. Its Instagram
// assets are on assigned_instagram_accounts, not the Facebook Page accounts edge.
// https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/get-started#instagram-account-ids
func (i *InstagramAdapter) listUnifiedInstagramSelections(ctx context.Context, token *TokenResult) ([]AccountSelectionOption, error) {
	if token == nil || strings.TrimSpace(token.AccessToken) == "" {
		return nil, fmt.Errorf("instagram Unified Login requires an access token")
	}
	query := url.Values{
		"fields":              {"id,username"},
		"limit":               {"100"},
		oauthParamAccessToken: {token.AccessToken},
	}
	accounts, err := fetchMetaGraphEdge[struct {
		ID       string `json:"id"`
		Username string `json:"username"`
	}](ctx, i.graphURL("me/assigned_instagram_accounts")+"?"+query.Encode(), "instagram assigned accounts", &metaGraphBudget{})
	if err != nil {
		return nil, fmt.Errorf("instagram Unified Login account discovery: %w", err)
	}
	options := make([]AccountSelectionOption, 0, len(accounts))
	seen := make(map[string]bool, len(accounts))
	for _, account := range accounts {
		if account.ID == "" || seen[account.ID] {
			continue
		}
		seen[account.ID] = true
		options = append(options, AccountSelectionOption{
			ID:          account.ID,
			Username:    textutil.FirstNonEmpty(account.Username, account.ID),
			DisplayName: textutil.FirstNonEmpty(account.Username, account.ID),
			Kind:        "Instagram professional",
			Description: "Business or Creator account",
		})
	}
	if len(options) == 0 {
		return nil, fmt.Errorf("instagram Unified Login returned no assigned accounts; reconnect and share an Instagram Business or Creator account from its owning business portfolio")
	}
	return options, nil
}

func (i *InstagramAdapter) selectUnifiedInstagramAccount(ctx context.Context, token *TokenResult, selectionID string) (*SelectedAccount, error) {
	options, err := i.listUnifiedInstagramSelections(ctx, token)
	if err != nil {
		return nil, err
	}
	assigned := false
	for _, option := range options {
		if option.ID == selectionID {
			assigned = true
			break
		}
	}
	if !assigned {
		return nil, fmt.Errorf("instagram account selection %s was not shared through Unified Login", selectionID)
	}
	profile, err := i.RefreshAccountMetadata(ctx, token.AccessToken, AccountMetadataRequest{AccountID: selectionID})
	if err != nil {
		return nil, fmt.Errorf("instagram Unified Login profile: %w", err)
	}
	if profile.ID != selectionID {
		return nil, fmt.Errorf("instagram Unified Login profile identity mismatch")
	}
	selectedToken := *token
	selectedToken.Extra = make(map[string]string, len(token.Extra)+2)
	for key, value := range token.Extra {
		selectedToken.Extra[key] = value
	}
	// Preserve the system-user token and its expiry: there is no Page token to
	// replace it with. Shared profiles retain the same underlying OAuth grant.
	selectedToken.Extra["instagram_business_account_id"] = selectionID
	selectedToken.Extra["connection_type"] = "unified_login"
	return &SelectedAccount{
		AccountID:        selectionID,
		AccountUsername:  textutil.FirstNonEmpty(profile.Username, profile.DisplayName, selectionID),
		AccountAvatarURL: profile.AvatarURL,
		Token:            &selectedToken,
		CapabilityState: map[string]string{
			"connection_type": "unified_login",
			// The assigned-accounts edge only exposes professional accounts.
			// graph.facebook.com IGUser does not expose account_type, so do not
			// guess Business vs Creator or request an unsupported field (#218).
			"instagram_account_type": "professional",
		},
	}, nil
}
