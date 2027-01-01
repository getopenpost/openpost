package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/config"
	"github.com/openpost/backend/internal/models"
	servicecrypto "github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/instancesettings"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func newInstanceSettingsTestServer(t *testing.T, isAdmin bool) *echo.Echo {
	return newInstanceSettingsTestServerWithAuthenticator(t, isAdmin, browserSessionTestAuthenticator())
}

func newInstanceSettingsTestServerWithAuthenticator(
	t *testing.T,
	isAdmin bool,
	authenticator middleware.Authenticator,
) *echo.Echo {
	t.Helper()
	db := testdb.New(t)
	_, err := db.NewInsert().Model(&models.User{
		ID: "user-1", Email: "user@example.com", PasswordHash: "hash", IsAdmin: isAdmin, CreatedAt: time.Now().UTC(),
	}).Exec(context.Background())
	require.NoError(t, err)
	service := instancesettings.NewService(
		db,
		servicecrypto.NewTokenEncryptor("0123456789abcdef0123456789abcdef"),
		config.Load(),
	)
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	NewInstanceSettingsHandler(service, db, authenticator).RegisterRoutes(api)
	return e
}

func TestInstanceSettingsAdminAuthorization(t *testing.T) {
	t.Run("unscoped CLI bearer token", func(t *testing.T) {
		e := newInstanceSettingsTestServerWithAuthenticator(t, true, unboundCLIFullTestAuthenticator())
		response := requestInstanceSettings(t, e, http.MethodGet, nil)
		require.Equal(t, http.StatusForbidden, response.Code, response.Body.String())
		require.Contains(t, response.Body.String(), "API tokens cannot.")
	})

	t.Run("non-admin browser session", func(t *testing.T) {
		e := newInstanceSettingsTestServer(t, false)
		response := requestInstanceSettings(t, e, http.MethodGet, nil)
		require.Equal(t, http.StatusForbidden, response.Code, response.Body.String())
	})
}

func requestInstanceSettings(t *testing.T, e *echo.Echo, method string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var payload bytes.Buffer
	if body != nil {
		require.NoError(t, json.NewEncoder(&payload).Encode(body))
	}
	req := httptest.NewRequestWithContext(t.Context(), method, "/api/v1/admin/instance-settings", &payload)
	req.Header.Set("Authorization", "Bearer web-token")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	return rec
}

func TestInstanceSettingsAdminListsAndSavesRedactedSettings(t *testing.T) {
	e := newInstanceSettingsTestServer(t, true)

	list := requestInstanceSettings(t, e, http.MethodGet, nil)
	require.Equal(t, http.StatusOK, list.Code, list.Body.String())
	var initial InstanceSettingsResponse
	require.NoError(t, json.Unmarshal(list.Body.Bytes(), &initial))
	require.NotEmpty(t, initial.Settings)

	save := requestInstanceSettings(t, e, http.MethodPut, map[string]any{"settings": []map[string]any{
		{"key": "OPENPOST_EMAIL_PROVIDER", "value": "resend"},
		{"key": "OPENPOST_EMAIL_FROM", "value": "OpenPost <hello@example.com>"},
		{"key": "OPENPOST_RESEND_API_KEY", "value": "re_private"},
		{"key": "FAL_KEY", "value": "fal_private"},
		{"key": "OPENPOST_FEEDBACK_RECIPIENT", "value": "My team"},
		{"key": "OPENPOST_FEEDBACK_DESTINATION_URL", "value": "https://example.test/hook_private"},
	}})
	require.Equal(t, http.StatusOK, save.Code, save.Body.String())
	require.NotContains(t, save.Body.String(), "re_private")
	require.NotContains(t, save.Body.String(), "fal_private")
	require.NotContains(t, save.Body.String(), "hook_private")
	var saved InstanceSettingsResponse
	require.NoError(t, json.Unmarshal(save.Body.Bytes(), &saved))
	require.True(t, saved.RequiresRestart)
	var resendKey InstanceSettingResponse
	for _, setting := range saved.Settings {
		if setting.Key == "OPENPOST_RESEND_API_KEY" {
			resendKey = setting
			break
		}
	}
	require.True(t, resendKey.SecretConfigured)
	require.Empty(t, resendKey.Value)
	require.Equal(t, "database", resendKey.Source)
	var falKey InstanceSettingResponse
	for _, setting := range saved.Settings {
		if setting.Key == "FAL_KEY" {
			falKey = setting
			break
		}
	}
	require.True(t, falKey.SecretConfigured)
	require.Empty(t, falKey.Value)
	require.Equal(t, "database", falKey.Source)
}

func TestInstanceSettingsAdminOverridesEnvironmentManagedValue(t *testing.T) {
	t.Setenv("OPENPOST_FEEDBACK_ENABLED", "true")
	e := newInstanceSettingsTestServer(t, true)
	initial := requestInstanceSettings(t, e, http.MethodGet, nil)
	require.Equal(t, http.StatusOK, initial.Code, initial.Body.String())
	var listed InstanceSettingsResponse
	require.NoError(t, json.Unmarshal(initial.Body.Bytes(), &listed))
	var feedback InstanceSettingResponse
	for _, setting := range listed.Settings {
		if setting.Key == "OPENPOST_FEEDBACK_ENABLED" {
			feedback = setting
			break
		}
	}
	require.Equal(t, "environment", feedback.Source)
	require.Equal(t, "OPENPOST_FEEDBACK_ENABLED", feedback.ManagedBy)
	require.True(t, feedback.Editable)
	require.False(t, feedback.DatabaseOverride)

	response := requestInstanceSettings(t, e, http.MethodPut, map[string]any{"settings": []map[string]any{
		{"key": "OPENPOST_FEEDBACK_ENABLED", "value": "false"},
	}})
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	var saved InstanceSettingsResponse
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &saved))
	for _, setting := range saved.Settings {
		if setting.Key == "OPENPOST_FEEDBACK_ENABLED" {
			feedback = setting
			break
		}
	}
	require.Equal(t, "database", feedback.Source)
	require.Equal(t, "OPENPOST_FEEDBACK_ENABLED", feedback.ManagedBy)
	require.Equal(t, "false", feedback.Value)
	require.True(t, feedback.DatabaseOverride)
	require.True(t, feedback.RequiresRestart)
}

func TestInstanceSettingsEditionControls(t *testing.T) {
	const paddle = "OPENPOST_PADDLE_API_KEY"
	const releases = "OPENPOST_UPDATE_CHECK_ENABLED"
	for _, tc := range []struct {
		name, edition, owner string
		billing, checks      bool
	}{
		{"local admin", config.EditionSelfHost, "", false, true},
		{"Cloud admin", config.EditionCloud, "another-user", false, false},
		{"Cloud owner", config.EditionCloud, "user-1", true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("OPENPOST_EDITION", tc.edition)
			t.Setenv("OPENPOST_OWNER_USER_ID", tc.owner)
			e := newInstanceSettingsTestServer(t, true)
			list := requestInstanceSettings(t, e, http.MethodGet, nil)
			require.Equal(t, http.StatusOK, list.Code)
			var body InstanceSettingsResponse
			require.NoError(t, json.Unmarshal(list.Body.Bytes(), &body))
			keys := map[string]bool{}
			for _, setting := range body.Settings {
				keys[setting.Key] = true
				if !tc.billing {
					require.NotEqual(t, "billing", setting.Group)
				}
			}
			require.True(t, keys["OPENPOST_FEEDBACK_ENABLED"])
			require.Equal(t, tc.billing, keys[paddle])
			require.Equal(t, tc.checks, keys[releases])
			for key, supported := range map[string]bool{paddle: tc.billing, releases: tc.checks} {
				if supported {
					continue
				}
				for _, change := range []map[string]any{{"key": key, "value": "true"}, {"key": key, "unset": true}} {
					save := requestInstanceSettings(t, e, http.MethodPut, map[string]any{"settings": []map[string]any{change}})
					require.Equal(t, http.StatusBadRequest, save.Code)
					require.Contains(t, save.Body.String(), key+" is not an administrator-managed setting")
				}
			}
		})
	}
}

func TestInstanceSettingsCloudOwnerSavesRedactedBillingSecret(t *testing.T) {
	t.Setenv("OPENPOST_EDITION", config.EditionCloud)
	t.Setenv("OPENPOST_OWNER_USER_ID", "user-1")
	t.Setenv("OPENPOST_POSTHOG_PROJECT_TOKEN", "phc_test")
	t.Setenv("OPENPOST_POSTHOG_API_HOST", "https://eu.i.posthog.com")
	t.Setenv("OPENPOST_PADDLE_ENVIRONMENT", "sandbox")
	t.Setenv("OPENPOST_PADDLE_CLIENT_TOKEN", "test_client")
	t.Setenv("OPENPOST_PADDLE_WEBHOOK_SECRET", "test_secret")
	for _, plan := range []string{"FOUNDER", "TEAM", "AGENCY"} {
		t.Setenv("OPENPOST_PADDLE_"+plan+"_MONTHLY_PRICE_ID", "pri_monthly")
		t.Setenv("OPENPOST_PADDLE_"+plan+"_ANNUAL_PRICE_ID", "pri_annual")
	}
	e := newInstanceSettingsTestServer(t, true)
	save := requestInstanceSettings(t, e, http.MethodPut, map[string]any{"settings": []map[string]any{
		{"key": "OPENPOST_PADDLE_API_KEY", "value": "pdl_sdbx_replacement"},
	}})
	require.Equal(t, http.StatusOK, save.Code, save.Body.String())
	require.NotContains(t, save.Body.String(), "pdl_sdbx_replacement")
	var saved InstanceSettingsResponse
	require.NoError(t, json.Unmarshal(save.Body.Bytes(), &saved))
	for _, setting := range saved.Settings {
		if setting.Key == "OPENPOST_PADDLE_API_KEY" {
			require.True(t, setting.SecretConfigured)
			require.True(t, setting.RequiresRestart)
			require.Equal(t, "database", setting.Source)
			return
		}
	}
	t.Fatal("billing key missing after save")
}
