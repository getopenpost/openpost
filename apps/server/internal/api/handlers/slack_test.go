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
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

type slackTestProvider struct{ platform.SlackAdapter }

func (*slackTestProvider) Channel(_ context.Context, _, channel string) (*platform.UserProfile, error) {
	return &platform.UserProfile{ID: channel, Username: "#updates", CapabilityState: map[string]string{"slack_bot": "T01:U01"}}, nil
}

func TestSlackBotSetupAndScheduling(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := newMCPTestServerOnDB(t, testdb.New(t), nil).db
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
	readiness := providerreadiness.NewService(providerreadiness.NewRepository(db), providerreadiness.ServiceOptions{Configurations: runtime, DefaultControl: providerreadiness.RuntimeControlStateEnabled})
	encryptor := crypto.NewTokenEncryptor("test-master-key")
	h := NewOAuthHandler(db, encryptor, providers, browserSessionTestAuthenticator(), false, "")
	h.SetProviderReadiness(readiness)
	h.selfHostedConnections = true
	h.ListProviders(api)
	h.RegisterSlack(api)
	response := publicationApplicationRequest(ctx, t, e, http.MethodGet, "/api/v1/accounts/providers?workspace_id=ws-1", nil)
	require.Equal(t, 200, response.Code)
	var infos []ProviderInfo
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &infos))
	var found bool
	for _, p := range infos {
		if p.Platform == "slack" {
			found = true
			require.True(t, p.Readiness.Connectable, "%+v", p.Readiness)
		}
	}
	require.True(t, found)
	const token = "xoxb-unit-fake"
	saved := publicationApplicationRequest(ctx, t, e, http.MethodPost, "/api/v1/accounts/slack/channel", map[string]string{"workspace_id": "ws-1", "bot_token": token, "channel_id": "C1234567"})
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
