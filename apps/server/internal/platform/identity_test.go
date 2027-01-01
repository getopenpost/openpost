package platform

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"reflect"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// holdsServer reports whether an adapter keeps the given server address in any
// of its fields, however deep.
func holdsServer(value reflect.Value, server string) bool {
	switch value.Kind() {
	case reflect.String:
		return strings.Contains(value.String(), server)
	case reflect.Pointer, reflect.Interface:
		return !value.IsNil() && value.Elem().Kind() == reflect.Struct && holdsServer(value.Elem(), server)
	case reflect.Struct:
		for i := range value.NumField() {
			if holdsServer(value.Field(i), server) {
				return true
			}
		}
	}
	return false
}

// A new adapter must say who assigns its account IDs. One that talks to a
// server the person chooses cannot claim a single network assigns them all.
func TestEveryProviderClassifiesItsIdentity(t *testing.T) {
	const server = "https://chosen.example"
	for key, contract := range providerAppContracts {
		t.Run(key, func(t *testing.T) {
			scope := identityScopes[contract.Provider]
			require.NotEqual(t, identityScopeUnclassified, scope, "add %s to identityScopes", contract.Provider)

			adapters := []Adapter{}
			if contract.AdapterBacked {
				built, _, err := BuildAdapterRegistry([]AppConfig{{
					Provider: contract.Provider, ConnectionMode: contract.ConnectionMode, InstanceURL: server,
					ClientID: "client", ClientSecret: "secret", RedirectURI: "https://app.test/callback",
					BotToken: "bot", BotUsername: "openpost_bot", WebhookSecret: "hook", SnapchatPublicProfileApproved: true,
				}}, RegistryOptions{})
				require.NoError(t, err)
				for _, adapter := range built {
					adapters = append(adapters, adapter)
				}
			}
			if adapter, ok := NewInstanceAdapter(contract.Provider, server); ok {
				adapters = append(adapters, adapter)
			}
			chosen := strings.Contains(AccountProviderKey(contract.Provider, server, ""), server)
			for _, adapter := range adapters {
				chosen = chosen || holdsServer(reflect.ValueOf(adapter), server)
				if scope == identityScopeInstance {
					require.Equal(t, server, adapterInstance(adapter), "the adapter must report the server it talks to")
				}
			}
			require.Equal(t, chosen, scope != identityScopeNetwork, "the person chooses this provider's server: %v", chosen)
		})
	}
}

type identityAnswer struct {
	Adapter
	profile  *UserProfile
	selected *SelectedAccount
	instance string
}

func (a identityAnswer) InstanceURL() string { return a.instance }
func (a identityAnswer) GetProfile(context.Context, string) (*UserProfile, error) {
	return a.profile, nil
}
func (a identityAnswer) ListAccountSelections(context.Context, *TokenResult) ([]AccountSelectionOption, error) {
	return nil, nil
}
func (a identityAnswer) SelectAccount(context.Context, *TokenResult, string) (*SelectedAccount, error) {
	return a.selected, nil
}

func TestVerifyProfileRefusesAnswersThatProveNothing(t *testing.T) {
	for name, tc := range map[string]struct {
		provider string
		extra    map[string]string
		answer   identityAnswer
	}{
		"no account id":                   {"threads", nil, identityAnswer{profile: &UserProfile{Username: "ada"}}},
		"an id that needs trimming":       {"threads", nil, identityAnswer{profile: &UserProfile{ID: " 42"}}},
		"another account than the token":  {"tiktok", map[string]string{"open_id": "ada"}, identityAnswer{profile: &UserProfile{ID: "other"}}},
		"no server for a server-bound id": {"lemmy", nil, identityAnswer{profile: &UserProfile{ID: "42"}}},
		"a bluesky profile":               {"bluesky", nil, identityAnswer{profile: &UserProfile{ID: "did:plc:ada"}, instance: BlueskyDefaultPDSURL}},
		"an unclassified provider":        {"brand-new", nil, identityAnswer{profile: &UserProfile{ID: "42"}}},
	} {
		t.Run(name, func(t *testing.T) {
			identity, _, err := VerifyProfile(t.Context(), tc.provider, tc.answer, &TokenResult{AccessToken: "token", Extra: tc.extra})
			require.Error(t, err)
			require.False(t, identity.Verified())
			require.False(t, identity.MayReplace(""))
		})
	}
}

func TestInstagramLoginKeepsThePersonApartFromTheAccount(t *testing.T) {
	identity, _, err := VerifyProfile(t.Context(), "instagram", identityAnswer{profile: &UserProfile{ID: "professional"}},
		&TokenResult{AccessToken: "token", Extra: map[string]string{"user_id": "app-scoped"}})
	require.NoError(t, err)
	require.Equal(t, "professional", identity.Subject())
	require.Equal(t, "app-scoped", identity.Authorizer())
}

func TestVerifySelectionOnlyAcceptsWhatTheNetworkOffered(t *testing.T) {
	offered := []AccountSelectionOption{{ID: "page-1"}}
	token := &TokenResult{AccessToken: "token"}

	_, _, err := VerifySelection(t.Context(), "facebook", identityAnswer{selected: &SelectedAccount{AccountID: "page-2"}}, token, offered, "page-2")
	require.ErrorIs(t, err, ErrSelectionNotOffered)
	_, _, err = VerifySelection(t.Context(), "facebook", identityAnswer{selected: &SelectedAccount{AccountID: "page-2"}}, token, offered, "page-1")
	require.ErrorIs(t, err, ErrIdentityMismatch)

	_, _, err = VerifySelection(t.Context(), "facebook", identityAnswer{selected: &SelectedAccount{AccountID: "urn:li:page-1"}}, token, offered, "page-1")
	require.ErrorIs(t, err, ErrIdentityMismatch, "only LinkedIn stores a URN for what it offered")
	_, _, err = VerifySelection(t.Context(), "facebook", identityAnswer{selected: &SelectedAccount{AccountID: "page-1"}}, nil, offered, "page-1")
	require.ErrorContains(t, err, "token response is required")

	identity, _, err := VerifySelection(t.Context(), "facebook", identityAnswer{selected: &SelectedAccount{AccountID: "page-1"}}, token, offered, "page-1")
	require.NoError(t, err)
	require.Equal(t, "page-1", identity.Subject())
	identity, _, err = VerifySelection(t.Context(), "linkedin", identityAnswer{selected: &SelectedAccount{AccountID: "urn:li:person:1"}}, token, []AccountSelectionOption{{ID: "person:1"}}, "person:1")
	require.NoError(t, err)
	require.Equal(t, "urn:li:person:1", identity.Subject())
}

func respondWith(t *testing.T, bodies map[string]string) {
	t.Helper()
	original := httpClient
	t.Cleanup(func() { httpClient = original })
	httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		for suffix, body := range bodies {
			if strings.HasSuffix(r.URL.Path, suffix) {
				return &http.Response{StatusCode: http.StatusOK, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
			}
		}
		return nil, fmt.Errorf("unexpected request %s", r.URL)
	})}
}

func TestRefreshRefusesCredentialsOfAnotherAccount(t *testing.T) {
	const jwt = "h.eyJleHAiOjQxMDI0NDQ4MDB9.s" // expires in 2100
	respondWith(t, map[string]string{
		"com.atproto.server.refreshSession": `{"did":"did:plc:ada","accessJwt":"` + jwt + `","refreshJwt":"next"}`,
		"/oauth/token/":                     `{"access_token":"next","open_id":"did:plc:ada"}`,
	})
	for name, adapter := range map[string]Adapter{
		"bluesky": NewBlueskyAdapter(""),
		"tiktok":  NewTikTokAdapter("key", "secret", "https://app.example/callback"),
	} {
		t.Run(name, func(t *testing.T) {
			_, err := adapter.RefreshToken(t.Context(), RefreshTokenInput{RefreshToken: "refresh", Subject: "did:plc:other"})
			require.ErrorIs(t, err, ErrIdentityMismatch)
			token, err := adapter.RefreshToken(t.Context(), RefreshTokenInput{RefreshToken: "refresh", Subject: "did:plc:ada"})
			require.NoError(t, err)
			require.NotEmpty(t, token.AccessToken)
		})
	}
}

func TestBlueskyRefreshMustNameAnAccount(t *testing.T) {
	respondWith(t, map[string]string{"com.atproto.server.refreshSession": `{"accessJwt":"h.eyJleHAiOjQxMDI0NDQ4MDB9.s","refreshJwt":"next"}`})
	_, err := NewBlueskyAdapter("").RefreshToken(t.Context(), RefreshTokenInput{RefreshToken: "refresh"})
	require.ErrorIs(t, err, ErrIdentityMismatch)
}

// Both networks number their accounts, so a reply without an ID would otherwise
// become account 0 for everyone on that server.
func TestCommunityProfilesNeedAnAccountID(t *testing.T) {
	respondWith(t, map[string]string{"/site": `{"version":"0.19.11","my_user":{"local_user_view":{"person":{"name":"ada"}}}}`})
	for _, adapter := range []Adapter{NewLemmyAdapter("https://lemmy.example"), NewPieFedAdapter("https://piefed.example")} {
		_, err := adapter.GetProfile(t.Context(), "jwt")
		require.ErrorContains(t, err, "no account id")
	}
}
