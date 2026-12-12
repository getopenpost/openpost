package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/stretchr/testify/require"
)

type slackTestProvider struct{ platform.SlackAdapter }

func (*slackTestProvider) Channel(_ context.Context, _, channel string) (*platform.UserProfile, error) {
	return &platform.UserProfile{ID: channel, Username: "#updates", CapabilityState: map[string]string{"slack_bot": "T01:U01"}}, nil
}

func TestSlackBotSetupAndScheduling(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := newMCPTestServer(t).db
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	_, err := db.ExecContext(ctx, "UPDATE users SET is_admin = TRUE WHERE id='user-1'")
	require.NoError(t, err)
	apps := []platform.AppConfig{{Provider: "slack"}}
	providers, _, err := platform.BuildAdapterRegistry(apps, platform.RegistryOptions{})
	require.NoError(t, err)
	require.IsType(t, &platform.SlackAdapter{}, providers["slack"])
	providers["slack"] = &slackTestProvider{}
	runtime, err := providerreadiness.NewConfigurationCatalog(providerreadiness.OperatorRuntimeApps(apps, providerreadiness.ProviderEnvironmentProduction))
	require.NoError(t, err)
	readiness := providerreadiness.NewService(providerreadiness.NewRepository(db), providerreadiness.ServiceOptions{ManagedProduction: true, Configurations: runtime, DefaultControl: providerreadiness.RuntimeControlStateEnabled})
	encryptor := crypto.NewTokenEncryptor("test-master-key")
	h := NewOAuthHandler(db, encryptor, providers, browserSessionTestAuthenticator(), false, "")
	h.SetProviderReadiness(readiness)
	h.ListProviders(api)
	h.RegisterSlack(api)
	h.registerZernio(api, &zernioStub{})
	setupSignIn(t, e, []string{"slack"})
	slackOption := func() ProviderInfo {
		t.Helper()
		response := publicationApplicationRequest(ctx, t, e, http.MethodGet, "/api/v1/accounts/providers?workspace_id=ws-1", nil)
		require.Equal(t, http.StatusOK, response.Code)
		var infos []ProviderInfo
		require.NoError(t, json.Unmarshal(response.Body.Bytes(), &infos))
		var options []ProviderInfo
		for _, p := range infos {
			if p.Platform == "slack" {
				options = append(options, p)
			}
		}
		require.Len(t, options, 1)
		return options[0]
	}
	admin := slackOption()
	require.True(t, admin.Readiness.Connectable, "%+v", admin.Readiness)
	require.Equal(t, "bot", admin.AuthMode)
	require.True(t, admin.ZernioAvailable)
	require.True(t, admin.ZernioManage)
	const token = "xoxb-unit-fake"
	input := map[string]string{"workspace_id": "ws-1", "bot_token": token, "channel_id": "C1234567"}
	saved := publicationApplicationRequest(ctx, t, e, http.MethodPost, "/api/v1/accounts/slack/channel", input)
	require.NotContains(t, saved.Body.String(), token)
	require.Equal(t, 200, saved.Code, saved.Body.String())
	var account models.SocialAccount
	require.NoError(t, db.NewSelect().Model(&account).Where("workspace_id='ws-1' AND platform='slack'").Scan(ctx))
	require.Equal(t, "C1234567", account.AccountID)
	require.NotEmpty(t, account.OAuthGrantID)
	require.Empty(t, account.PublishingConnectionID)
	require.Empty(t, account.AccessTokenEnc)
	var grant models.OAuthGrant
	require.NoError(t, db.NewSelect().Model(&grant).Where("id = ? AND workspace_id = ?", account.OAuthGrantID, account.WorkspaceID).Scan(ctx))
	require.NotContains(t, string(grant.AccessTokenEnc), token)
	decrypted, err := encryptor.Decrypt(grant.AccessTokenEnc)
	require.NoError(t, err)
	require.Equal(t, token, decrypted)
	_, err = db.ExecContext(ctx, "UPDATE workspace_members SET role='editor' WHERE user_id='user-1' AND workspace_id='ws-1'")
	require.NoError(t, err)
	member := slackOption()
	require.Equal(t, "zernio", member.AuthMode)
	require.True(t, member.ZernioAvailable)
	require.False(t, member.ZernioManage)
	denied := publicationApplicationRequest(ctx, t, e, http.MethodPost, "/api/v1/accounts/slack/channel", input)
	require.Equal(t, http.StatusForbidden, denied.Code)
	require.NotContains(t, denied.Body.String(), token)

	handler := NewPublicationHandler(db, testAuthenticator{}, nil)
	handler.SetProviderReadiness(readiness)
	handler.RegisterRoutes(api)
	draft := publicationApplicationRequest(ctx, t, e, http.MethodPost, "/api/v1/publications", map[string]any{
		"workspace_id": "ws-1", "content_profile": "short_text", "title": "Orchard", "source_text": "Orchard in bloom", "segments": []map[string]any{{"body": "Orchard in bloom"}}, "scheduled_at": time.Now().UTC().Add(time.Hour),
		"renditions": []map[string]any{{"social_account_id": account.ID}},
	})
	require.Equal(t, 200, draft.Code, draft.Body.String())
	var pub PublicationResponse
	require.NoError(t, json.Unmarshal(draft.Body.Bytes(), &pub))
	scheduled := publicationApplicationRequest(ctx, t, e, http.MethodPost, "/api/v1/publications/"+pub.ID+"/schedule", map[string]any{"expected_revision": pub.Revision})
	require.Equal(t, 200, scheduled.Code, scheduled.Body.String())
}
