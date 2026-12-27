package platform

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"

	"github.com/google/uuid"
)

const (
	SnapchatProfileScope = "snapchat-profile-api"
	snapchatOAuth        = "https://accounts.snapchat.com/login/oauth2/"
	snapchatAPI          = "https://businessapi.snapchat.com"
	snapchatProfiles     = "/v1/public_profiles/"
)

type snapchatAdapter struct {
	clientID, clientSecret, redirectURI string
}

func (a *snapchatAdapter) AuthorizationGrantDescriptor() AuthorizationGrantDescriptor {
	return AuthorizationGrantDescriptor{
		ProjectID:     a.clientID,
		ExecutionMode: "oauth2",
		Evidence:      map[string]string{"protocol": "oauth2", "exchange": "authorization_code"},
	}
}

func (a *snapchatAdapter) GenerateAuthURL(state string) (string, map[string]string) {
	query := url.Values{
		oauthParamClientID:    {a.clientID},
		oauthParamRedirectURI: {a.redirectURI},
		"response_type":       {oauthResponseType},
		"scope":               {SnapchatProfileScope},
		"state":               {state},
	}
	return snapchatOAuth + "authorize?" + query.Encode(), nil
}

func (a *snapchatAdapter) ExchangeCode(ctx context.Context, code string, _ map[string]string) (*TokenResult, error) {
	if strings.TrimSpace(code) == "" {
		return nil, errors.New("missing Snapchat authorization code")
	}
	return a.token(ctx, url.Values{grantType: {oauthGrantAuthCode}, oauthParamCode: {code}, oauthParamRedirectURI: {a.redirectURI}})
}

func (*snapchatAdapter) RefreshCapability() RefreshCapability {
	return RefreshCapability{Supported: true, CredentialSource: RefreshCredentialRefreshToken}
}

func (a *snapchatAdapter) RefreshToken(ctx context.Context, input RefreshTokenInput) (*TokenResult, error) {
	if strings.TrimSpace(input.RefreshToken) == "" {
		return nil, errors.New("missing Snapchat refresh token")
	}
	return a.token(ctx, url.Values{grantType: {oauthGrantRefresh}, "refresh_token": {input.RefreshToken}})
}

func (a *snapchatAdapter) token(ctx context.Context, form url.Values) (*TokenResult, error) {
	form.Set(oauthParamClientID, a.clientID)
	form.Set(oauthParamClientSecret, a.clientSecret)
	body, err := DoRequestNoRedirect(ctx, http.MethodPost, snapchatOAuth+"access_token", strings.NewReader(form.Encode()), map[string]string{headerContentType: contentTypeForm})
	if err != nil {
		return nil, fmt.Errorf("exchange Snapchat token: %w", err)
	}
	var response struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
		ExpiresIn    int    `json:"expires_in"`
		TokenType    string `json:"token_type"`
		Scope        string `json:"scope"`
	}
	if json.Unmarshal(body, &response) != nil || strings.TrimSpace(response.AccessToken) == "" ||
		response.ExpiresIn <= 0 || !strings.EqualFold(response.TokenType, tokenTypeBearer) ||
		!slices.Contains(strings.Fields(response.Scope), SnapchatProfileScope) {
		return nil, errors.New("missing Snapchat Public Profile access")
	}
	if strings.TrimSpace(response.RefreshToken) == "" {
		response.RefreshToken = form.Get("refresh_token")
		if response.RefreshToken == "" {
			return nil, errors.New("missing refresh token in Snapchat response")
		}
	}
	return &TokenResult{
		AccessToken:  response.AccessToken,
		RefreshToken: response.RefreshToken,
		ExpiresIn:    response.ExpiresIn,
		TokenType:    tokenTypeBearer,
		Extra:        map[string]string{"scope": response.Scope},
	}, nil
}

func snapchatID(value string) bool {
	id, err := uuid.Parse(value)
	return err == nil && id != uuid.Nil && id.String() == value
}

type snapchatProfile struct {
	Subscribers *int64 `json:"subscriber_count"`
	ID          string `json:"id"`
	Name        string `json:"display_name"`
	Username    string `json:"snap_user_name"`
	Type        string `json:"profile_type"`
	Logo        struct {
		URL string `json:"original_logo_url"`
	} `json:"logo_urls"`
}

func fetchSnapchatProfile(ctx context.Context, token string) (*snapchatProfile, error) {
	if strings.TrimSpace(token) == "" {
		return nil, errors.New("missing Snapchat access token")
	}
	body, err := DoRequestNoRedirect(ctx, http.MethodGet, snapchatAPI+snapchatProfiles+"my_profile", nil, bearerHeaders(token))
	if err != nil {
		return nil, fmt.Errorf("get Snapchat Public Profile: %w", err)
	}
	var response struct {
		Status  string          `json:"request_status"`
		Profile snapchatProfile `json:"public_profile"`
	}
	if json.Unmarshal(body, &response) != nil || response.Status != "SUCCESS" ||
		!snapchatID(response.Profile.ID) || strings.TrimSpace(response.Profile.Username) == "" ||
		response.Profile.Type != "PUBLIC_PROFILE" {
		return nil, errors.New("connect a Snapchat Public Profile with Story publishing access")
	}
	return &response.Profile, nil
}

func (*snapchatAdapter) GetProfile(ctx context.Context, token string) (*UserProfile, error) {
	p, err := fetchSnapchatProfile(ctx, token)
	if err != nil {
		return nil, err
	}
	return &UserProfile{ID: p.ID, Username: p.Username, DisplayName: p.Name, AvatarURL: p.Logo.URL}, nil
}

func (*snapchatAdapter) AnalyticsSupport() AnalyticsSupport {
	return AnalyticsSupport{Account: true, AccountRequiredScopes: []string{SnapchatProfileScope},
		ContentUnavailable: "Snapchat returns a publishing receipt without a Story ID for analytics."}
}

func (*snapchatAdapter) FetchAccountAnalytics(ctx context.Context, token string, input AccountAnalyticsRequest) (AnalyticsValues, error) {
	p, err := fetchSnapchatProfile(ctx, token)
	if err != nil {
		return nil, err
	}
	if p.ID != input.AccountID {
		return nil, NewAnalyticsError(AnalyticsStatusFailed, "account_identity_mismatch")
	}
	if p.Subscribers == nil {
		return nil, NewAnalyticsError(AnalyticsStatusUnsupported, "snapchat_subscribers_hidden")
	}
	if *p.Subscribers < 0 {
		return nil, NewAnalyticsError(AnalyticsStatusFailed, "invalid_subscriber_count")
	}
	return AnalyticsValues{MetricFollowers: *p.Subscribers}, nil
}

func (*snapchatAdapter) FetchContentAnalytics(context.Context, string, ContentAnalyticsRequest) (AnalyticsValues, error) {
	return nil, NewAnalyticsError(AnalyticsStatusUnsupported, "snapchat_story_id_unavailable")
}

var errSnapchatStory = errors.New("use one 9:16 JPEG without text for a Snapchat Story")

func (*snapchatAdapter) Publish(context.Context, string, string, *PublishRequest) (PublishResult, error) {
	return PublishResult{}, errSnapchatStory
}

func (*snapchatAdapter) UploadMedia(context.Context, string, string, string, io.Reader) (string, error) {
	return "", errSnapchatStory
}
