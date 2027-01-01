package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/config"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform/zernio"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type connectionLinkProvider struct {
	zernioStub
	onAccountsRead func()
}

func (p *connectionLinkProvider) ConnectedAccounts(ctx context.Context, key string, c zernio.Connection) (zernio.Identity, []zernio.Destination, error) {
	if p.onAccountsRead != nil {
		p.onAccountsRead()
	}
	return p.zernioStub.ConnectedAccounts(ctx, key, c)
}

// connectionLinkServer is an instance whose own key signs clients in.
func connectionLinkServer(t *testing.T) (*echo.Echo, *bun.DB, *connectionLinkProvider) {
	t.Helper()
	db := newMCPTestServer(t).db
	_, err := db.NewInsert().Model(&models.UserSession{ID: "browser-session", UserID: "user-1", ExpiresAt: time.Now().Add(time.Hour)}).Exec(t.Context())
	require.NoError(t, err)
	e := echo.New()
	middleware.UseTrustedProxies(e, nil)
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	h := NewOAuthHandler(db, crypto.NewTokenEncryptor("test-master-key"), nil, browserSessionTestAuthenticator(), false, "https://openpost.test")
	h.zernio = config.ZernioKey{InstanceAPIKey: zernioSecret, InstancePlatforms: []string{"instagram", "pinterest"}}
	remote := &connectionLinkProvider{}
	h.registerZernio(api, remote)
	return e, db, remote
}

func TestConnectionLinksShareOneAllowanceOfTheProviderKey(t *testing.T) {
	e, _, remote := connectionLinkServer(t)
	address := 0
	// Every request comes from a network that has not been seen before.
	post := func(path string, body map[string]any) (int, map[string]any) {
		t.Helper()
		payload, err := json.Marshal(body)
		require.NoError(t, err)
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/connection-links"+path, strings.NewReader(string(payload)))
		req.Header.Set("Content-Type", "application/json")
		address++
		req.RemoteAddr = fmt.Sprintf("203.0.%d.%d:443", address/250, address%250)
		if path == "" {
			req.Header.Set("Authorization", "Bearer web-token")
		}
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, req)
		var out map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return rec.Code, out
	}
	const browser = "42db0468-04de-412b-99d1-3187716803ca"
	open := func() (int, map[string]any) {
		t.Helper()
		status, link := post("", map[string]any{"workspace_id": "ws-1", "platforms": []string{"instagram"}, "days": 1})
		require.Equal(t, http.StatusOK, status)
		status, _ = post("/start", map[string]any{"token": link["token"], "platform": "instagram", "browser": browser})
		if status != http.StatusOK {
			return status, nil
		}
		launched, err := url.Parse(remote.redirect)
		require.NoError(t, err)
		return status, map[string]any{"state": launched.Query().Get("zernio_state"), "browser": browser}
	}
	reads := 0
	remote.onAccountsRead = func() { reads++ }
	_, busy := open()
	status := http.StatusOK
	for range 30 {
		if status, _ = post("/review", busy); status != http.StatusOK {
			break
		}
	}
	require.Equal(t, http.StatusTooManyRequests, status, "one link cannot read the provider without end")
	before := reads
	busy["confirmation"] = strings.Repeat("a", 64)
	status, _ = post("/confirm", busy)
	require.Equal(t, http.StatusTooManyRequests, status)
	require.Equal(t, before, reads, "a refused request never reaches the provider")

	status, other := open()
	require.Equal(t, http.StatusOK, status, "another client can still sign in")
	status, _ = post("/review", other)
	require.Equal(t, http.StatusOK, status)

	started := 2
	for range 30 {
		if status, _ = open(); status == http.StatusOK {
			started++
		}
	}
	// Zernio allows 60 requests a minute on its smallest plan, and reading back
	// one account takes four.
	require.LessOrEqual(t, 4*(reads+started), 60)
	require.Equal(t, http.StatusTooManyRequests, status, "new links do not add to the allowance")
}

func TestClientConnectionLink(t *testing.T) {
	ctx := t.Context()
	e, db, remote := connectionLinkServer(t)
	const root = "/api/v1/connection-links"
	call := func(path string, body map[string]any, status int) map[string]any {
		t.Helper()
		payload, err := json.Marshal(body)
		require.NoError(t, err)
		req := httptest.NewRequestWithContext(ctx, http.MethodPost, root+path, strings.NewReader(string(payload)))
		req.Header.Set("Content-Type", "application/json")
		if path == "" || path == "/revoke" {
			req.Header.Set("Authorization", "Bearer web-token")
		}
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, req)
		require.Equal(t, status, rec.Code, rec.Body.String())
		require.NotContains(t, rec.Body.String(), zernioSecret)
		var out map[string]any
		if status == 200 {
			require.Equal(t, "no-store", rec.Header().Get("Cache-Control"))
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out))
		}
		return out
	}
	empty := publicationApplicationRequest(ctx, t, e, http.MethodGet, root+"?workspace_id=ws-1", nil)
	require.Equal(t, 200, empty.Code)
	require.JSONEq(t, "[]", empty.Body.String(), "a workspace without links has an empty list, not null")
	request := map[string]any{"workspace_id": "ws-1", "platforms": []string{"instagram"}, "days": 1}
	create := func() map[string]any { return call("", request, 200) }
	const browser = "42db0468-04de-412b-99d1-3187716803ca"
	launch := func(token string) map[string]any {
		out := call("/start", map[string]any{"token": token, "platform": "instagram", "browser": browser}, 200)
		require.NotEmpty(t, out["auth_url"])
		u, err := url.Parse(remote.redirect)
		require.NoError(t, err)
		require.Equal(t, "https://openpost.test/connect", u.Scheme+"://"+u.Host+u.Path)
		require.NotContains(t, remote.redirect, token)
		state := u.Query().Get("zernio_state")
		require.NotEmpty(t, state)
		return map[string]any{"state": state, "browser": browser}
	}
	count := func(want int64) {
		t.Helper()
		n, err := db.NewSelect().Model((*models.SocialAccount)(nil)).Where("backend_account_id = 'z-instagram'").Count(ctx)
		require.NoError(t, err)
		require.Equal(t, want, n)
	}
	setIssuerRole := func(role string) {
		t.Helper()
		_, err := db.ExecContext(ctx, "UPDATE workspace_members SET role=?, updated_at=clock_timestamp() WHERE user_id='user-1' AND workspace_id='ws-1'", role)
		require.NoError(t, err)
	}
	// Approvers can connect their own accounts, but cannot delegate that permission.
	pending := launch(create()["token"].(string))
	pending["confirmation"] = call("/review", pending, 200)["confirmation"]
	remote.onAccountsRead = func() { setIssuerRole(models.WorkspaceRoleApprover) }
	call("/confirm", pending, 400)
	remote.onAccountsRead = nil
	call("", request, 403)
	setIssuerRole(models.WorkspaceRoleEditor)
	call("/confirm", pending, 400)
	count(0)

	issued := create()
	token := issued["token"].(string)
	inspect := map[string]any{"token": token}
	preview := call("/preview", inspect, 200)
	require.NotEmpty(t, preview["workspace_name"])
	require.Nil(t, preview["workspace_id"])
	require.Nil(t, preview["accounts"])
	call("/start", map[string]any{"token": token, "platform": "pinterest", "browser": browser}, 400)
	flow := launch(token)
	call("/review", map[string]any{"state": flow["state"], "browser": "10bc9fe4-04cd-4a24-8b10-85e165391973"}, 400)
	review := call("/review", flow, 200)
	require.Equal(t, []any{"ada"}, review["accounts"])
	count(0)
	flow["confirmation"] = strings.Repeat("a", 64)
	call("/confirm", flow, 400)
	flow["confirmation"] = review["confirmation"]
	// A browser can submit twice while the provider response is in flight.
	payload, err := json.Marshal(flow)
	require.NoError(t, err)
	statuses := make(chan int, 2)
	for range 2 {
		go func() {
			req := httptest.NewRequestWithContext(ctx, http.MethodPost, root+"/confirm", strings.NewReader(string(payload)))
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			e.ServeHTTP(rec, req)
			statuses <- rec.Code
		}()
	}
	require.ElementsMatch(t, []int{204, 400}, []int{<-statuses, <-statuses})
	count(1)
	call("/confirm", flow, 400)
	call("/preview", inspect, 400)
	list := publicationApplicationRequest(ctx, t, e, http.MethodGet, root+"?workspace_id=ws-1", nil)
	require.Equal(t, 200, list.Code)
	require.NotContains(t, list.Body.String(), token)
	require.Contains(t, list.Body.String(), "completed")
	var saved models.SocialAccount
	require.NoError(t, db.NewSelect().Model(&saved).Where("backend_account_id = 'z-instagram'").Scan(ctx))
	require.Contains(t, list.Body.String(), saved.ID)
	other := create()
	duplicate := launch(other["token"].(string))
	duplicate["confirmation"] = call("/review", duplicate, 200)["confirmation"]
	call("/confirm", duplicate, 409)
	count(1)
	call("/revoke", map[string]any{"workspace_id": "ws-1", "id": other["id"]}, 204)
	call("/confirm", duplicate, 400)
	expired := create()
	_, err = db.ExecContext(ctx, "UPDATE account_connection_links SET expires_at = now() - interval '1 minute' WHERE id = ?", expired["id"])
	require.NoError(t, err)
	call("/preview", map[string]any{"token": expired["token"]}, 400)
	current := create()
	stale := launch(current["token"].(string))
	_, err = db.ExecContext(ctx, "UPDATE workspace_members SET updated_at=clock_timestamp() WHERE user_id='user-1' AND workspace_id='ws-1'")
	require.NoError(t, err)
	call("/review", stale, 400)
	logout := create()
	_, err = db.ExecContext(ctx, "UPDATE user_sessions SET revoked_at=clock_timestamp() WHERE id='browser-session'")
	require.NoError(t, err)
	call("/preview", map[string]any{"token": logout["token"]}, 400)
}
