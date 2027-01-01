package identity

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/url"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/weblink"
	"golang.org/x/oauth2"
)

// ErrProviderEndpoints reports a discovery document with an address OpenPost
// will not use. The message names the entry and never repeats the address.
var ErrProviderEndpoints = errors.New("identity provider configuration is invalid")

// providerEndpoints holds the addresses a provider may choose for us. Only
// checkedEndpoints fills it, so sign-in, token exchange and logout cannot reach
// an address that was not checked.
type providerEndpoints struct {
	oauth2     oauth2.Endpoint
	userInfo   weblink.Target
	endSession weblink.Target
}

// checkedEndpoints rejects the discovery document when an address sign-in needs
// is not an absolute https one without credentials or a fragment. User info is
// needed only when the provider is set to read it. Logout at the provider is a
// convenience, so an unusable address there is dropped and local logout stays.
// Plain http is for providers the operator configured in the environment.
func checkedEndpoints(provider models.IdentityProvider, discovered *oidc.Provider) (providerEndpoints, error) {
	var metadata struct {
		Authorization string `json:"authorization_endpoint"`
		Token         string `json:"token_endpoint"`
		UserInfo      string `json:"userinfo_endpoint"`
		JWKS          string `json:"jwks_uri"`
		EndSession    string `json:"end_session_endpoint"`
	}
	if err := discovered.Claims(&metadata); err != nil {
		return providerEndpoints{}, fmt.Errorf("%w: %w", ErrProviderEndpoints, err)
	}
	allowHTTP := operatorConfigured(provider)
	var authorization, token, keys, userInfo weblink.Target
	for _, entry := range []struct {
		name, address string
		unused        bool
		target        *weblink.Target
	}{
		{name: "authorization_endpoint", address: metadata.Authorization, target: &authorization},
		{name: "token_endpoint", address: metadata.Token, target: &token},
		{name: "jwks_uri", address: metadata.JWKS, target: &keys},
		{name: "userinfo_endpoint", address: metadata.UserInfo, target: &userInfo, unused: !provider.UseUserInfo},
	} {
		if entry.unused {
			continue
		}
		target, err := checkedEndpoint(entry.address, allowHTTP)
		if err != nil {
			return providerEndpoints{}, fmt.Errorf("%w: %s must be a plain https address", ErrProviderEndpoints, entry.name)
		}
		*entry.target = target
	}
	endSession, err := checkedEndpoint(metadata.EndSession, allowHTTP)
	if err != nil && metadata.EndSession != "" {
		slog.Warn("Identity provider logout address ignored", "provider_id", provider.ID)
	}
	return providerEndpoints{
		oauth2: oauth2.Endpoint{
			AuthURL:   authorization.String(),
			TokenURL:  token.String(),
			AuthStyle: discovered.Endpoint().AuthStyle,
		},
		userInfo:   userInfo,
		endSession: endSession,
	}, nil
}

func checkedEndpoint(raw string, allowHTTP bool) (weblink.Target, error) {
	target, err := weblink.ParseTarget(raw)
	if err != nil {
		return weblink.Target{}, err
	}
	parsed, err := url.Parse(target.String())
	if err != nil || parsed.Fragment != "" || (parsed.Scheme != "https" && !allowHTTP) {
		return weblink.Target{}, weblink.ErrUnsafe
	}
	return target, nil
}

// operatorConfigured reports a provider that comes from the server's own
// environment instead of an organization's settings.
func operatorConfigured(provider models.IdentityProvider) bool {
	return provider.Source == "environment" || provider.Source == "first_party"
}

func (r *ProviderRuntime) fetchUserInfo(ctx context.Context, token *oauth2.Token) (*oidc.UserInfo, error) {
	// A runtime loaded before the setting changed has not checked the address.
	if r.userInfo.IsZero() {
		return nil, ErrProviderEndpoints
	}
	return r.Provider.UserInfo(ctx, oauth2.StaticTokenSource(token))
}
