package handlers

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"path"
	"strings"
	"testing"
	"time"

	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	account_saver "github.com/openpost/backend/internal/services/account_saver"
	"github.com/stretchr/testify/require"
)

const (
	blueskyHome    = "https://pds.home.example"
	blueskyOther   = "https://pds.other.example"
	blueskyDefault = "https://bsky.social"

	didAda   = "did:plc:ada"
	didOther = "did:plc:other"
)

// blueskyNetwork answers for the handle resolver, the DID directory and every
// PDS. Each PDS says whatever its server entry tells it to.
type blueskyNetwork struct {
	handles   map[string]string
	documents map[string]string
	servers   map[string]*blueskyServer
	received  []string
	// stored respells the server of the account saved before the change.
	stored string
}

type blueskyServer struct {
	redirect  string
	session   string
	profile   string
	noRefresh bool
	noProfile bool
}

func (*blueskyNetwork) LookupIPAddr(context.Context, string) ([]net.IPAddr, error) {
	return []net.IPAddr{{IP: net.ParseIP("93.184.216.34")}}, nil
}

func (n *blueskyNetwork) RoundTrip(r *http.Request) (*http.Response, error) {
	origin := r.URL.Scheme + "://" + r.URL.Host
	n.received = append(n.received, origin)
	status, body := n.answer(r)
	header := http.Header{}
	if server := n.servers[origin]; server != nil && server.redirect != "" {
		status = http.StatusTemporaryRedirect
		header.Set("Location", server.redirect+r.URL.Path)
	}
	return &http.Response{StatusCode: status, Header: header, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
}

func (n *blueskyNetwork) answer(r *http.Request) (int, string) {
	origin, method := r.URL.Scheme+"://"+r.URL.Host, path.Base(r.URL.Path)
	switch {
	case method == "com.atproto.identity.resolveHandle":
		return http.StatusOK, fmt.Sprintf(`{"did":%q}`, n.handles[r.URL.Query().Get("handle")])
	case r.URL.Host == "plc.directory":
		handle := ""
		for name, did := range n.handles {
			if did == method {
				handle = name
			}
		}
		return http.StatusOK, fmt.Sprintf(
			`{"id":%q,"alsoKnownAs":["at://%s"],"service":[{"id":"#atproto_pds","type":"AtprotoPersonalDataServer","serviceEndpoint":%q}]}`,
			method, handle, n.documents[method])
	}
	server := n.servers[origin]
	if server == nil {
		return http.StatusNotFound, "{}"
	}
	switch method {
	case "com.atproto.server.createSession":
		refresh := "refresh-" + r.URL.Host
		if server.noRefresh {
			refresh = ""
		}
		claims := base64.RawURLEncoding.EncodeToString(fmt.Appendf(nil, `{"exp":%d}`, time.Now().Add(time.Hour).Unix()))
		return http.StatusOK, fmt.Sprintf(`{"did":%q,"handle":"ada.example","accessJwt":"h.%s.s","refreshJwt":%q}`, server.session, claims, refresh)
	case "com.atproto.server.getSession":
		return http.StatusOK, fmt.Sprintf(`{"did":%q,"handle":"ada.example"}`, server.session)
	case "app.bsky.actor.getProfile":
		if server.noProfile {
			return http.StatusServiceUnavailable, "{}"
		}
		return http.StatusOK, fmt.Sprintf(`{"did":%q,"handle":"ada.example","displayName":"Ada"}`, server.profile)
	}
	return http.StatusNotFound, "{}"
}

// newBlueskyNetwork starts with one account, Ada, hosted on blueskyHome.
func newBlueskyNetwork(t *testing.T) (*blueskyNetwork, *echo.Echo, *OAuthHandler) {
	t.Helper()
	network := &blueskyNetwork{
		handles:   map[string]string{"ada.example": didAda, "other.example": didOther},
		documents: map[string]string{didAda: blueskyHome, didOther: blueskyOther},
		servers: map[string]*blueskyServer{
			blueskyHome:  {session: didAda, profile: didAda},
			blueskyOther: {session: didOther, profile: didOther},
		},
	}
	e, handler := newNormServer(t, map[string]platform.Adapter{"bluesky": platform.NewBlueskyAdapter("")})
	handler.bluesky = platform.NewBlueskySignIn(network, network)
	return network, e, handler
}

func blueskyLogin(t *testing.T, e *echo.Echo, identifier string) (int, string) {
	t.Helper()
	response := oauthSelectionRequest(t, e, http.MethodPost, "/api/v1/accounts/bluesky/login", map[string]string{
		"workspace_id": "ws-1", "handle": identifier, "app_password": "app-password",
	}, true)
	return response.Code, response.Body.String()
}

func connectedAccountAndGrant(t *testing.T, handler *OAuthHandler) (models.SocialAccount, models.OAuthGrant) {
	t.Helper()
	var accounts []models.SocialAccount
	require.NoError(t, handler.db.NewSelect().Model(&accounts).Scan(t.Context()))
	require.Len(t, accounts, 1)
	var grants []models.OAuthGrant
	require.NoError(t, handler.db.NewSelect().Model(&grants).Scan(t.Context()))
	require.Len(t, grants, 1)
	require.Equal(t, grants[0].ID, accounts[0].OAuthGrantID)
	return accounts[0], grants[0]
}

func TestBlueskySignInNeverReplacesAnAccountItDidNotProve(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		identifier string
		change     func(*blueskyNetwork)
		status     int
	}{
		"the profile names another account": {"other.example", func(n *blueskyNetwork) {
			n.servers[blueskyOther].profile = didAda
		}, http.StatusBadRequest},
		"the session names another account": {"other.example", func(n *blueskyNetwork) {
			n.servers[blueskyOther].session, n.servers[blueskyOther].profile = didAda, didAda
		}, http.StatusBadRequest},
		"an email signs in to a server that does not host the account": {"ada@example.com", func(n *blueskyNetwork) {
			n.servers[blueskyDefault] = &blueskyServer{session: didAda, profile: didAda}
		}, http.StatusBadRequest},
		"the identity record cannot be read after the session": {"ada@example.com", func(n *blueskyNetwork) {
			n.documents[didAda] = ""
			n.servers[blueskyDefault] = &blueskyServer{session: didAda, profile: didAda}
		}, http.StatusBadGateway},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			network, e, handler := newBlueskyNetwork(t)
			status, body := blueskyLogin(t, e, "ada.example")
			require.Equal(t, http.StatusOK, status, body)
			accountBefore, grantBefore := connectedAccountAndGrant(t, handler)
			require.Equal(t, blueskyHome, accountBefore.InstanceURL)

			tc.change(network)
			status, body = blueskyLogin(t, e, tc.identifier)
			require.Equal(t, tc.status, status, body)

			accountAfter, grantAfter := connectedAccountAndGrant(t, handler)
			require.Equal(t, accountBefore, accountAfter)
			require.Equal(t, grantBefore, grantAfter)
		})
	}
}

func TestBlueskySignInKeepsThePasswordOnTheAccountServer(t *testing.T) {
	t.Parallel()
	network, e, _ := newBlueskyNetwork(t)
	network.servers[blueskyHome].redirect = blueskyOther
	network.servers[blueskyOther].session, network.servers[blueskyOther].profile = didAda, didAda
	status, body := blueskyLogin(t, e, "ada.example")
	require.Equal(t, http.StatusInternalServerError, status, body)
	require.Contains(t, network.received, blueskyHome)
	require.NotContains(t, network.received, blueskyOther)
}

func TestBlueskyEmailSignInConnectsABlueskyHostedAccount(t *testing.T) {
	t.Parallel()
	network, e, handler := newBlueskyNetwork(t)
	network.documents[didAda] = "https://morel.us-east.host.bsky.network"
	network.servers[blueskyDefault] = &blueskyServer{session: didAda, noProfile: true}

	status, body := blueskyLogin(t, e, "ada@example.com")
	require.Equal(t, http.StatusOK, status, body)
	account, grant := connectedAccountAndGrant(t, handler)
	require.Equal(t, didAda, account.AccountID)
	require.Equal(t, "ada.example", account.AccountUsername)
	require.Equal(t, blueskyDefault, account.InstanceURL)
	require.Equal(t, blueskyDefault, grant.InstanceURL)
	require.Equal(t, blueskyDefault, grant.ProviderProjectID)
	require.JSONEq(t, `{"exchange":"create_session","pds_url":"`+blueskyDefault+`","protocol":"atproto","source":"account_connection"}`, grant.AuthorizationEvidence)
}

func TestBlueskySignInReportsAFailureOfOurs(t *testing.T) {
	t.Parallel()
	_, e, handler := newBlueskyNetwork(t)
	_, err := handler.db.ExecContext(t.Context(), "ALTER TABLE oauth_grants RENAME TO oauth_grants_away")
	require.NoError(t, err)
	status, body := blueskyLogin(t, e, "ada.example")
	require.Equal(t, http.StatusInternalServerError, status, body)
	require.Contains(t, body, "OpenPost could not save this connection")
}

func TestARefusedConnectionNamesTheRule(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		cause  error
		status int
		code   string
	}{
		"no plan":        {account_saver.SocialAccountLimitError("active subscription required"), http.StatusPaymentRequired, "plan_required"},
		"too many":       {account_saver.SocialAccountLimitError("social_accounts limit exceeded: current 5 + requested 1 > limit 5"), http.StatusPaymentRequired, "social_account_limit"},
		"left the team":  {account_saver.ErrWorkspaceAccess, http.StatusForbidden, "workspace_role_required"},
		"another server": {account_saver.ErrAccountOnAnotherServer, http.StatusConflict, "conflict"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			var problem *ErrorModel
			require.ErrorAs(t, accountSaveProblem(fmt.Errorf("saving: %w", tc.cause)), &problem)
			require.Equal(t, tc.status, problem.Status)
			require.Equal(t, tc.code, problem.Code)
		})
	}
}

func TestBlueskyReconnectKeepsTheAccount(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		move func(*blueskyNetwork)
		want string
	}{
		"on the same server": {func(*blueskyNetwork) {}, blueskyHome},
		"stored under its bsky.network host": {func(n *blueskyNetwork) {
			n.documents[didAda] = "https://morel.us-east.host.bsky.network"
			n.stored = "https://morel.us-east.host.bsky.network"
			n.servers[blueskyDefault] = &blueskyServer{session: didAda, profile: didAda, noRefresh: true}
		}, blueskyDefault},
		"after its identity record moved to another server": {func(n *blueskyNetwork) {
			n.documents[didAda] = blueskyOther
			n.servers[blueskyOther] = &blueskyServer{session: didAda, profile: didAda, noRefresh: true}
		}, blueskyOther},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			network, e, handler := newBlueskyNetwork(t)
			status, body := blueskyLogin(t, e, "ada.example")
			require.Equal(t, http.StatusOK, status, body)
			accountBefore, grantBefore := connectedAccountAndGrant(t, handler)

			tc.move(network)
			if network.stored != "" {
				_, err := handler.db.ExecContext(t.Context(), "UPDATE social_accounts SET instance_url = ?", network.stored)
				require.NoError(t, err)
				_, err = handler.db.ExecContext(t.Context(), "UPDATE oauth_grants SET instance_url = ?", network.stored)
				require.NoError(t, err)
			}
			status, body = blueskyLogin(t, e, "@ada.example")
			require.Equal(t, http.StatusOK, status, body)

			account, grant := connectedAccountAndGrant(t, handler)
			require.Equal(t, accountBefore.ID, account.ID)
			require.Equal(t, grantBefore.ID, grant.ID)
			require.Equal(t, tc.want, account.InstanceURL)
			require.Equal(t, tc.want, grant.InstanceURL)
			if tc.want == blueskyOther {
				require.Empty(t, grant.RefreshTokenEnc, "a refresh token must never reach another server")
				return
			}
			refresh, err := handler.crypto.Decrypt(grant.RefreshTokenEnc)
			require.NoError(t, err)
			require.Equal(t, "refresh-pds.home.example", refresh)
		})
	}
}

type mastodonServerFixture struct {
	readinessMastodonAdapter
	instance string
}

func (a *mastodonServerFixture) InstanceURL() string { return a.instance }

// Mastodon servers number their own accounts, so the same ID on another server
// is another account.
func TestSameAccountIDOnAnotherServerIsAnotherAccount(t *testing.T) {
	t.Parallel()
	e, handler := newNormServer(t, map[string]platform.Adapter{
		"mastodon:https://one.example": &mastodonServerFixture{instance: "https://one.example"},
		"mastodon:https://two.example": &mastodonServerFixture{instance: "https://two.example"},
	})
	exchange := func(instance string) string {
		response := oauthSelectionRequest(t, e, http.MethodPost, "/api/v1/accounts/mastodon/exchange", map[string]string{
			"workspace_id": "ws-1", "server_name": instance, "instance_url": "", "code": "code",
		}, true)
		require.Equal(t, http.StatusOK, response.Code, response.Body.String())
		var body AccountConnectionResponse
		require.NoError(t, json.Unmarshal(response.Body.Bytes(), &body))
		return body.AccountID
	}
	first := exchange("https://one.example")
	accountBefore, grantBefore := connectedAccountAndGrant(t, handler)

	require.NotEqual(t, first, exchange("https://two.example"))
	var account models.SocialAccount
	require.NoError(t, handler.db.NewSelect().Model(&account).Where("id = ?", first).Scan(t.Context()))
	require.Equal(t, accountBefore, account)
	var grant models.OAuthGrant
	require.NoError(t, handler.db.NewSelect().Model(&grant).Where("id = ?", account.OAuthGrantID).Scan(t.Context()))
	require.Equal(t, grantBefore, grant)

	require.Equal(t, first, exchange("https://one.example"), "a reconnect on the same server keeps the account")
	_, err := handler.db.ExecContext(t.Context(), "UPDATE social_accounts SET instance_url = 'https://One.Example' WHERE id = ?", first)
	require.NoError(t, err)
	require.Equal(t, first, exchange("https://ONE.example:443"), "however the server was typed")
	require.Equal(t, 2, countRows[models.SocialAccount](t, handler.db, "TRUE"))
}

func TestOAuthCallbackRefusesAProfileOfAnotherAccount(t *testing.T) {
	t.Parallel()
	e, _ := newNormServer(t, map[string]platform.Adapter{
		"threads": &directOAuthTestAdapter{tokenUserID: "person-1", profileID: "person-2"},
	})
	response := doNormCallback(t, e)
	defer response.Body.Close()
	require.Contains(t, response.Header.Get("Location"), "oauth_reason=identity_mismatch")
}

func TestFediverseServersHaveOneSpelling(t *testing.T) {
	for raw, want := range map[string]string{
		"Lemmy.Example":                      "https://lemmy.example",
		"https://LEMMY.example:443/c/go?x=1": "https://lemmy.example",
		"http://lemmy.example:80":            "http://lemmy.example",
		"https://lemmy.example:8443":         "https://lemmy.example:8443",
	} {
		server, err := normalizeFediverseInstanceURL(raw)
		require.NoError(t, err)
		require.Equal(t, want, server)
	}
}
