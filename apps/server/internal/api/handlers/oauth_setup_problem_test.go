package handlers

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

// The platform tests cover which provider responses become ErrAppRefused.
// Exercise the handler with those outcomes without opening a network connection.
type xSignInFailure struct {
	*platform.XAdapter
	err   error
	calls int
}

func (x *xSignInFailure) GenerateAuthURLWithIntent(_, _, _ string) (string, error) {
	x.calls++
	return "", x.err
}

// The browser offers "try again" unless the code says only the people who run
// the server can help, so the code has to follow the real cause.
func TestConnectingANetworkSaysWhenOnlyTheServerCanFixIt(t *testing.T) {
	db := testdb.New(t)
	seedOAuthTestWorkspace(t, db)
	insertOAuthReadinessWorkspaceMember(t, db)

	xAdapter := &xSignInFailure{XAdapter: platform.NewXAdapter("x-app", "x-app-secret", "https://app.openpost.test/api/v1/accounts/x/callback")}
	handler := NewOAuthHandler(db, crypto.NewTokenEncryptor("0123456789abcdef0123456789abcdef"), platform.NewRegistry(map[string]platform.Adapter{
		"x": xAdapter,
	}, nil), testAuthenticator{}, false, "https://app.openpost.test")
	handler.SetProviderReadiness(oauthConnectionReadiness(
		t,
		&oauthReadinessLedger{control: providerreadiness.RuntimeControlStateEnabled, approved: true},
		platform.AppConfig{Provider: "x", ClientID: "x-app"},
	))
	e := echo.New()
	handler.GetAuthURL(humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0")))

	unavailable := platform.NewHTTPError(http.StatusServiceUnavailable, nil, nil)
	refused := errors.Join(platform.ErrAppRefused, platform.NewHTTPError(http.StatusUnauthorized, nil, nil))
	for _, tc := range []struct {
		name, platform string
		xError         error
		status         int
		code           string
		calls          int
	}{
		{"no credentials here", "linkedin", nil, http.StatusConflict, "provider_setup_required", 0},
		{"X refuses the app", "x", refused, http.StatusConflict, "provider_app_refused", 1},
		{"X is down", "x", unavailable, http.StatusBadRequest, "bad_request", 1},
		{"not a network", "nowhere", nil, http.StatusBadRequest, "bad_request", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			xAdapter.err, xAdapter.calls = tc.xError, 0
			resp := oauthSelectionRequest(t, e, http.MethodGet, "/api/v1/accounts/"+tc.platform+"/auth-url?workspace_id=ws-1", nil, true)
			var problem struct {
				Code   string `json:"code"`
				Detail string `json:"detail"`
			}
			require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &problem))
			require.Equal(t, tc.status, resp.Code, resp.Body.String())
			require.Equal(t, tc.code, problem.Code, resp.Body.String())
			require.Equal(t, tc.code == "bad_request" && tc.platform == "x", strings.Contains(problem.Detail, "Try again"))
			require.Equal(t, tc.calls, xAdapter.calls)
		})
	}
}
