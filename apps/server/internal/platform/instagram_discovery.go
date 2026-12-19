package platform

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strings"
)

const InstagramProfessionalAccounts = "instagram_professional_accounts"

var instagramUsername = regexp.MustCompile(`^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)*$`)

// Business Discovery runs on the connected professional account, not the
// queried username. Unified Login grants access directly without a Page.
// https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/business-discovery/
func InstagramDiscoveryAvailable(userID, connectionType, granted string) bool {
	if !instagramLoginUserID.MatchString(userID) || len(missingOAuthScopes(granted, []string{"instagram_basic", "instagram_manage_insights"}, false)) != 0 {
		return false
	}
	switch connectionType {
	case "unified_login":
		return true
	case "", "facebook_login":
		return len(missingOAuthScopes(granted, []string{"pages_read_engagement", "pages_show_list"}, false)) < 2
	default:
		return false
	}
}

func (i *InstagramAdapter) discoverProfessionalAccount(ctx context.Context, token string, input PublishingOptionsInput) (PublishingOptionsPage, error) {
	userID := input.Context["instagram_user_id"]
	if !instagramLoginUserID.MatchString(userID) {
		return PublishingOptionsPage{}, errors.New("instagram lookup requires a connected professional account ID")
	}
	// The handle is interpolated into Graph's fields expression. URL encoding
	// alone does not constrain that grammar.
	username := strings.TrimPrefix(strings.TrimSpace(input.Search), "@")
	if len(username) > 30 || !instagramUsername.MatchString(username) || input.Cursor != "" {
		return PublishingOptionsPage{}, nil
	}
	username = strings.ToLower(username)
	query := url.Values{"fields": {"business_discovery.username(" + username + "){id,username,name}"}}
	body, err := doMetaRequest(ctx, http.MethodGet, i.graphURL(userID)+"?"+query.Encode(), nil, map[string]string{headerAuthorization: bearerPrefix + token})
	var result struct {
		Account struct {
			ID       string `json:"id"`
			Username string `json:"username"`
			Name     string `json:"name"`
		} `json:"business_discovery"`
		Error json.RawMessage `json:"error"`
	}
	if err == nil {
		if err := json.Unmarshal(body, &result); err != nil {
			return PublishingOptionsPage{}, fmt.Errorf("decoding Instagram account lookup: %w", err)
		}
		err = metaGraphEmbeddedError(result.Error)
	}
	if err != nil {
		if instagramUnknownUsername(err) {
			return PublishingOptionsPage{}, nil
		}
		return PublishingOptionsPage{}, normalizeMetaPublishError(err)
	}
	account := result.Account
	if !instagramLoginUserID.MatchString(account.ID) || !instagramUsername.MatchString(account.Username) || !strings.EqualFold(account.Username, username) {
		return PublishingOptionsPage{}, nil
	}
	label := "@" + account.Username
	if name := strings.TrimSpace(account.Name); name != "" {
		label += " · " + name
	}
	return PublishingOptionsPage{Options: []DestinationOption{{Value: account.Username, Label: label}}}, nil
}

// Only this specific Graph response indicates an undiscoverable username.
// Other invalid-object errors may refer to the connected account instead.
func instagramUnknownUsername(err error) bool {
	var upstream *HTTPError
	return errors.As(err, &upstream) && upstream.StatusCode == http.StatusBadRequest &&
		upstream.Code == "110" && upstream.Subcode == "2207013"
}
