package identity

import (
	"errors"
	"fmt"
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
	endSession weblink.Target
}

// checkedEndpoints rejects the whole discovery document when any address in it
// is not an absolute https one without credentials or a fragment. Plain http is
// for providers the operator configured in the environment.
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
	var endSession weblink.Target
	for _, entry := range []struct {
		name, address string
		optional      bool
		target        *weblink.Target
	}{
		{name: "authorization_endpoint", address: metadata.Authorization},
		{name: "token_endpoint", address: metadata.Token},
		{name: "jwks_uri", address: metadata.JWKS},
		{name: "userinfo_endpoint", address: metadata.UserInfo, optional: true},
		{name: "end_session_endpoint", address: metadata.EndSession, optional: true, target: &endSession},
	} {
		if entry.address == "" && entry.optional {
			continue
		}
		target, err := checkedEndpoint(entry.address, allowHTTP)
		if err != nil {
			return providerEndpoints{}, fmt.Errorf("%w: %s must be a plain https address", ErrProviderEndpoints, entry.name)
		}
		if entry.target != nil {
			*entry.target = target
		}
	}
	endpoint := discovered.Endpoint()
	return providerEndpoints{
		oauth2: oauth2.Endpoint{
			AuthURL:   metadata.Authorization,
			TokenURL:  metadata.Token,
			AuthStyle: endpoint.AuthStyle,
		},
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
