package handlers

import (
	"encoding/json"
	"net/http"
	"net/url"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// startAccountSelection signs in to the fake network through the real OAuth
// routes and returns the pending selection the callback stored.
func startAccountSelection(t *testing.T) (*bun.DB, *echo.Echo, string) {
	t.Helper()
	db := testdb.New(t)
	seedFKWorkspace(t, db, "ws-1", "org-1", "user-1")
	_, err := db.NewInsert().Model(&models.WorkspaceMember{
		WorkspaceID: "ws-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin,
	}).Exec(t.Context())
	require.NoError(t, err)
	handler := NewOAuthHandler(db, crypto.NewTokenEncryptor("0123456789abcdef0123456789abcdef"), platform.NewRegistry(map[string]platform.Adapter{
		"facebook": &selectionTestAdapter{},
	}, nil), testAuthenticator{}, false, "https://app.openpost.test")
	handler.SetProviderReadiness(oauthConnectionReadiness(t,
		&oauthReadinessLedger{control: providerreadiness.RuntimeControlStateEnabled},
		platform.AppConfig{
			Provider: "facebook", ClientID: "facebook-app",
			RedirectURI: "https://app.openpost.test/api/v1/accounts/facebook/callback",
		},
	))
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	handler.GetAuthURL(api)
	handler.Callback(api)
	handler.GetAccountSelection(api)
	handler.CompleteAccountSelection(api)

	authURL := oauthSelectionRequest(t, e, http.MethodGet, "/api/v1/accounts/facebook/auth-url?workspace_id=ws-1", nil, true)
	require.Equal(t, http.StatusOK, authURL.Code, authURL.Body.String())
	var body struct {
		URL string `json:"url"`
	}
	require.NoError(t, json.Unmarshal(authURL.Body.Bytes(), &body))
	provider, err := url.Parse(body.URL)
	require.NoError(t, err)
	callback := oauthSelectionRequest(t, e, http.MethodGet,
		"/api/v1/accounts/facebook/callback?code=provider-code&state="+url.QueryEscape(provider.Query().Get("state")), nil, true)
	require.Equal(t, http.StatusTemporaryRedirect, callback.Code, callback.Body.String())
	location, err := url.Parse(callback.Header().Get("Location"))
	require.NoError(t, err)
	selectionID := location.Query().Get("connection_id")
	require.NotEmpty(t, selectionID, location.String())
	return db, e, selectionID
}

func completeAccountSelectionRequest(t *testing.T, e *echo.Echo, selectionID string) (int, string) {
	t.Helper()
	response := oauthSelectionRequest(t, e, http.MethodPost, "/api/v1/accounts/selections/"+selectionID+"/complete",
		map[string]string{"selection_id": "page-2"}, true)
	return response.Code, response.Body.String()
}

// failWrites makes the database refuse one kind of write until the returned
// function is called.
func failWrites(t *testing.T, db *bun.DB, table, operation string) (restore func()) {
	t.Helper()
	_, err := db.ExecContext(t.Context(), `
		CREATE FUNCTION refuse_write() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN RAISE EXCEPTION 'forced write failure'; END; $$;
		CREATE TRIGGER refuse_write BEFORE `+operation+` ON `+table+` FOR EACH ROW EXECUTE FUNCTION refuse_write();`)
	require.NoError(t, err)
	return func() {
		_, err := db.ExecContext(t.Context(), `DROP TRIGGER refuse_write ON `+table)
		require.NoError(t, err)
	}
}

func TestCompletedAccountSelectionLeavesNoUserTokenBehind(t *testing.T) {
	t.Parallel()
	db, e, selectionID := startAccountSelection(t)
	require.Equal(t, 1, countRows[models.OAuthAccountSelection](t, db, "TRUE"))

	status, body := completeAccountSelectionRequest(t, e, selectionID)
	require.Equal(t, http.StatusOK, status, body)

	var account models.SocialAccount
	require.NoError(t, db.NewSelect().Model(&account).Scan(t.Context()))
	require.Equal(t, "page-2", account.AccountID)
	require.True(t, account.IsActive)
	require.Zero(t, countRows[models.OAuthAccountSelection](t, db, "TRUE"), "the broad user token must not outlive the connection step")
	require.Zero(t, countRows[models.OAuthAccountSelectionReservation](t, db, "TRUE"))

	status, body = completeAccountSelectionRequest(t, e, selectionID)
	require.Equal(t, http.StatusNotFound, status, body)
	require.Equal(t, 1, countRows[models.SocialAccount](t, db, "TRUE"))
}

func TestFailedAccountSaveKeepsTheSelectionUsable(t *testing.T) {
	t.Parallel()
	for name, refused := range map[string]struct{ table, operation string }{
		"saving the account fails":     {table: "social_accounts", operation: "INSERT"},
		"deleting the selection fails": {table: "oauth_account_selections", operation: "DELETE"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			db, e, selectionID := startAccountSelection(t)
			restore := failWrites(t, db, refused.table, refused.operation)

			status, body := completeAccountSelectionRequest(t, e, selectionID)
			require.Equal(t, http.StatusInternalServerError, status, body)
			require.Zero(t, countRows[models.SocialAccount](t, db, "TRUE"), "accounts and selection must change together")
			require.Zero(t, countRows[models.OAuthAccountSelectionReservation](t, db, "TRUE"), "the next attempt must not wait for a stale reservation")
			pending := oauthSelectionRequest(t, e, http.MethodGet, "/api/v1/accounts/selections/"+selectionID, nil, true)
			require.Equal(t, http.StatusOK, pending.Code, pending.Body.String())

			restore()
			status, body = completeAccountSelectionRequest(t, e, selectionID)
			require.Equal(t, http.StatusOK, status, body)
			require.Equal(t, 1, countRows[models.SocialAccount](t, db, "TRUE"))
			require.Zero(t, countRows[models.OAuthAccountSelection](t, db, "TRUE"))
		})
	}
}
