package handlers

import (
	"encoding/json"
	"io"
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

// The browser offers "try again" unless the code says only the people who run
// the server can help, so the code has to follow the real cause.
func TestConnectingANetworkSaysWhenOnlyTheServerCanFixIt(t *testing.T) {
	db := testdb.New(t)
	seedOAuthTestWorkspace(t, db)
	insertOAuthReadinessWorkspaceMember(t, db)

	xAdapter := platform.NewXAdapter("x-app", "x-app-secret", "https://app.openpost.test/api/v1/accounts/x/callback")
	handler := NewOAuthHandler(db, crypto.NewTokenEncryptor("0123456789abcdef0123456789abcdef"), map[string]platform.Adapter{
		"x": xAdapter,
	}, testAuthenticator{}, false, "https://app.openpost.test")
	handler.SetProviderReadiness(oauthConnectionReadiness(
		t,
		&oauthReadinessLedger{control: providerreadiness.RuntimeControlStateEnabled, approved: true},
		platform.AppConfig{Provider: "x", ClientID: "x-app"},
	))
	e := echo.New()
	handler.GetAuthURL(humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0")))

	original := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = original })
	xStatus, xCalls := 0, 0
	http.DefaultTransport = feedbackTransport(func(req *http.Request) (*http.Response, error) {
		xCalls++
		return &http.Response{StatusCode: xStatus, Header: http.Header{}, Body: io.NopCloser(strings.NewReader("")), Request: req}, nil
	})

	for _, tc := range []struct {
		name, platform string
		xStatus        int
		status         int
		code           string
		calls          int
	}{
		{"no credentials here", "linkedin", 0, http.StatusConflict, "provider_setup_required", 0},
		{"X refuses the app", "x", http.StatusUnauthorized, http.StatusConflict, "provider_app_refused", 1},
		{"X is down", "x", http.StatusServiceUnavailable, http.StatusBadRequest, "bad_request", 1},
		{"not a network", "nowhere", 0, http.StatusBadRequest, "bad_request", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			xStatus, xCalls = tc.xStatus, 0
			resp := oauthSelectionRequest(t, e, http.MethodGet, "/api/v1/accounts/"+tc.platform+"/auth-url?workspace_id=ws-1", nil, true)
			var problem struct {
				Code   string `json:"code"`
				Detail string `json:"detail"`
			}
			require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &problem))
			require.Equal(t, tc.status, resp.Code, resp.Body.String())
			require.Equal(t, tc.code, problem.Code, resp.Body.String())
			require.Equal(t, tc.code == "bad_request" && tc.platform == "x", strings.Contains(problem.Detail, "Try again"))
			require.Equal(t, tc.calls, xCalls)
		})
	}
}
