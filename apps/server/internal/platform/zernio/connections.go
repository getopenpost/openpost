package zernio

import (
	"context"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
)

type ConnectionInput struct {
	Platform, ProfileID, RedirectURL, LoginMethod string
}

type Connection struct {
	ID, Platform, ProfileID, Status, AuthURL string
	AccountIDs                               []string
	ExpiresAt                                time.Time
	AccessCode                               *TelegramAccessCode
}

// TelegramAccessCode is returned only at launch. Never persist or log it.
type TelegramAccessCode struct {
	Code, BotUsername string
}

// ConnectionPlatforms lists only networks with a supported sign-in flow.
// Existing credential-only and blocked networks can still renew their API key.
func ConnectionPlatforms() []string {
	return []string{"discord", "facebook", "googlebusiness", "instagram", "linkedin", "pinterest",
		"slack", "telegram", "threads", "tiktok", "whatsapp", "x", "youtube"}
}

func validAccountIDs(key string, ids []string) bool {
	seen := make(map[string]bool, len(ids))
	for _, id := range ids {
		if !identifier.MatchString(id) || reflectsKey(key, id) || seen[id] {
			return false
		}
		seen[id] = true
	}
	return len(ids) != 0
}

func (input ConnectionInput) payload(key string) (map[string]any, error) {
	if !slices.Contains(ConnectionPlatforms(), input.Platform) || !identifier.MatchString(input.ProfileID) ||
		reflectsKey(key, input.ProfileID, input.RedirectURL) {
		return nil, errRequest
	}
	if input.Platform == "telegram" {
		if input.LoginMethod != "" || input.RedirectURL != "" {
			return nil, errRequest
		}
		// No chatId: require confirmation in Telegram, never attach by ID.
		return map[string]any{"platform": "telegram", "profileId": input.ProfileID}, nil
	}
	return input.redirectPayload()
}

func (input ConnectionInput) redirectPayload() (map[string]any, error) {
	callback, err := url.Parse(input.RedirectURL)
	if err != nil || callback.Hostname() == "" || callback.User != nil || callback.Fragment != "" ||
		len(input.RedirectURL) > 2000 || !validCallbackScheme(callback) {
		return nil, errRequest
	}
	body := map[string]any{
		"platform": remoteNetwork(input.Platform), "profileId": input.ProfileID,
		"redirectUrl": input.RedirectURL,
	}
	if input.Platform == "instagram" {
		switch input.LoginMethod {
		case "", "instagram_login":
			body["loginMethod"] = "instagram_login"
		case "facebook_login":
			body["loginMethod"] = input.LoginMethod
		default:
			return nil, errRequest
		}
	} else if input.LoginMethod != "" {
		return nil, errRequest
	}
	if input.Platform == "whatsapp" {
		// Meta's embedded signup already selects the number.
		body["signup"] = "hosted"
	} else {
		body["hostedSelection"] = true
	}
	return body, nil
}

func validCallbackScheme(u *url.URL) bool {
	return u.Scheme == "https" || (u.Scheme == "http" && slices.Contains([]string{"localhost", "127.0.0.1", "::1"}, u.Hostname()))
}

// Pin the authorization endpoint as well as the host. A link to a provider's
// redirect handler, an arbitrary tenant domain or another login isn't consent.
var loginEndpoints = map[string][]string{
	"discord":        {"discord.com/oauth2/authorize", "discord.com/api/oauth2/authorize"},
	"googlebusiness": {"accounts.google.com/o/oauth2/v2/auth", "accounts.google.com/o/oauth2/auth"},
	"instagram":      {"www.instagram.com/oauth/authorize", "api.instagram.com/oauth/authorize"},
	"linkedin":       {"www.linkedin.com/oauth/v2/authorization"},
	"pinterest":      {"www.pinterest.com/oauth"},
	"slack":          {"slack.com/oauth/v2/authorize"},
	"threads":        {"www.threads.com/oauth/authorize", "www.threads.net/oauth/authorize", "threads.net/oauth/authorize", "threads.com/oauth/authorize"},
	"tiktok":         {"www.tiktok.com/v2/auth/authorize"},
	"x":              {"x.com/i/oauth2/authorize", "twitter.com/i/oauth2/authorize"},
	"youtube":        {"accounts.google.com/o/oauth2/v2/auth", "accounts.google.com/o/oauth2/auth"},
}

var facebookLogin = regexp.MustCompile(`^www\.facebook\.com(/v[0-9]+\.[0-9]+)?/dialog/oauth$`)

func (input ConnectionInput) allowsLogin(key, raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Fragment != "" || u.RawPath != "" || u.RawQuery == "" {
		return false
	}
	query, err := url.ParseQuery(u.RawQuery)
	if err != nil || reflectsKey(key, raw) || !input.validOAuthCallback(query) {
		return false
	}
	for name, values := range query {
		if reflectsKey(key, name) || reflectsKey(key, values...) {
			return false
		}
	}
	return input.allowsEndpoint(u.Host+strings.TrimSuffix(u.Path, "/"), query)
}

// This is the provider's return to Zernio, distinct from OpenPost's
// redirectUrl. Do not follow a login for an unrelated OAuth application.
func (input ConnectionInput) validOAuthCallback(query url.Values) bool {
	callbacks, ok := query["redirect_uri"]
	if !ok {
		return true
	}
	if len(callbacks) != 1 {
		return false
	}
	// Zernio registers this exact callback with TikTok, including the final
	// slash. Keep the original redirect_uri intact for the authorization step.
	if input.Platform == "tiktok" && callbacks[0] == "https://zernio.com/api/v1/connect/tiktok/callback/" {
		return true
	}
	u, err := url.Parse(callbacks[0])
	return err == nil && u.Scheme == "https" && u.User == nil && u.Fragment == "" &&
		(u.Host == "zernio.com" || u.Host == "api.zernio.com") && strings.HasSuffix(u.Path, "/callback")
}

func (input ConnectionInput) allowsEndpoint(endpoint string, query url.Values) bool {
	if input.Platform == "whatsapp" {
		return endpoint == "zernio.com/connect/whatsapp/embedded-signup" &&
			(!query.Has("profileId") || slices.Equal(query["profileId"], []string{input.ProfileID})) &&
			(!query.Has("redirect_url") || slices.Equal(query["redirect_url"], []string{input.RedirectURL}))
	}
	if endpoint == "zernio.com/connect/welcome" {
		return input.Platform != "slack" && input.Platform != "discord" && query.Get("ticket") != ""
	}
	if input.Platform == "facebook" || input.LoginMethod == "facebook_login" {
		return facebookLogin.MatchString(endpoint)
	}
	return slices.Contains(loginEndpoints[input.Platform], endpoint)
}

func (input ConnectionInput) validHandoff(key string, conn Connection) bool {
	if input.Platform != "telegram" {
		return conn.AccessCode == nil && input.allowsLogin(key, conn.AuthURL)
	}
	// Only direct users to the bot identified by Zernio's Telegram guide.
	code := conn.AccessCode
	return conn.AuthURL == "" && code != nil && code.BotUsername == "LateScheduleBot" &&
		identifier.MatchString(code.Code) && !reflectsKey(key, code.Code)
}

func (c *Client) StartConnection(ctx context.Context, key string, input ConnectionInput) (Connection, error) {
	body, err := input.payload(key)
	if err != nil {
		return Connection{}, err
	}
	var conn Connection
	if _, err := c.call(ctx, key, http.MethodPost, "/connections", "", body, &conn); err != nil {
		return Connection{}, err
	}
	// Zernio appends a browser-only fragment to Instagram Login. Discard it
	// before validation and navigation, keeping the OAuth query byte-for-byte.
	if input.Platform == "instagram" && input.LoginMethod != "facebook_login" && strings.HasPrefix(conn.AuthURL, "https://www.instagram.com/") {
		conn.AuthURL, _, _ = strings.Cut(conn.AuthURL, "#")
	}
	if !identifier.MatchString(conn.ID) || reflectsKey(key, conn.ID) ||
		conn.Platform != remoteNetwork(input.Platform) || conn.ProfileID != input.ProfileID ||
		conn.Status != "awaiting_authorization" || len(conn.AccountIDs) != 0 || !conn.ExpiresAt.After(time.Now()) ||
		!input.validHandoff(key, conn) {
		return Connection{}, errResponse
	}
	conn.Platform = input.Platform
	return conn, nil
}

func (c *Client) GetConnection(ctx context.Context, key, connectionID string) (Connection, error) {
	if !identifier.MatchString(connectionID) || reflectsKey(key, connectionID) {
		return Connection{}, errRequest
	}
	var conn Connection
	if err := c.get(ctx, key, "/connections/"+connectionID, &conn); err != nil {
		return Connection{}, err
	}
	conn.Platform = localNetwork(conn.Platform)
	if conn.ID != connectionID || !slices.Contains(ConnectionPlatforms(), conn.Platform) ||
		!identifier.MatchString(conn.ProfileID) || reflectsKey(key, conn.ProfileID) ||
		conn.ExpiresAt.IsZero() || conn.AuthURL != "" || conn.AccessCode != nil {
		return Connection{}, errResponse
	}
	switch conn.Status {
	case "connected":
		if !validAccountIDs(key, conn.AccountIDs) {
			return Connection{}, errResponse
		}
	case "awaiting_authorization", "awaiting_selection", "failed", "expired":
		if len(conn.AccountIDs) != 0 {
			return Connection{}, errResponse
		}
	default:
		return Connection{}, errResponse
	}
	return conn, nil
}
