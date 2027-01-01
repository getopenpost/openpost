package handlers

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"syscall"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/netguard"
	"github.com/openpost/backend/internal/services/apitokens"
	servicecrypto "github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/externalwebhooks"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

type externalWebhookAuthenticator struct {
	installationID string
}

func (a externalWebhookAuthenticator) AuthenticateBearer(_ context.Context, _ string) (*middleware.Principal, error) {
	return &middleware.Principal{
		UserID:          "user-1",
		WorkspaceID:     "ws-1",
		TokenID:         "external-webhook-token",
		Scope:           apitokens.ScopeExternalApp,
		Audience:        "https://app.example/api/v1",
		InstallationID:  a.installationID,
		DelegatedScopes: "events:subscribe",
	}, nil
}

func TestExternalWebhookRefusedConnectionOmitsSecretURLFromStorageJobAndAPI(t *testing.T) {
	ctx := t.Context()
	db := testdb.New(t)
	now := time.Now().UTC()

	for _, row := range []any{
		&models.User{ID: "user-1", Email: "user@example.test", CreatedAt: now},
		&models.Workspace{ID: "ws-1", Name: "One", CreatedAt: now},
		&models.WorkspaceMember{WorkspaceID: "ws-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive},
		&models.ExternalApplication{ID: "app-1", ClientID: "client-1", Name: "App", ClientType: "confidential", AllowedScopes: "events:subscribe", CreatedAt: now, UpdatedAt: now},
		&models.ExternalAppInstallation{ID: "installation-1", ApplicationID: "app-1", SponsorUserID: "user-1", Scopes: "events:subscribe", TokenFamilyID: "family-1", CreatedAt: now, UpdatedAt: now},
		&models.ExternalAppWorkspaceGrant{InstallationID: "installation-1", WorkspaceID: "ws-1", CreatedAt: now, UpdatedAt: now},
		&models.Publication{ID: "pub-1", WorkspaceID: "ws-1", CreatedByID: "user-1"},
	} {
		_, err := db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}

	prefix, err := netguard.ParsePrivateNetworkPrefix("127.0.0.1/32")
	require.NoError(t, err)
	netguard.AllowPrivateNetworks([]netip.Prefix{prefix})
	t.Cleanup(func() { netguard.AllowPrivateNetworks(nil) })

	listener, err := (&net.ListenConfig{}).Listen(ctx, "tcp", "127.0.0.1:0")
	require.NoError(t, err)
	closedAddr := listener.Addr().String()
	require.NoError(t, listener.Close())

	const (
		secretPath  = "secret-webhook-path-9f2c"
		secretQuery = "secret-webhook-query-7a1b"
	)
	webhookURL := "https://" + closedAddr + "/hooks/" + secretPath + "?token=" + secretQuery

	service := externalwebhooks.NewService(db, servicecrypto.NewTokenEncryptor("test-webhook-key"))
	_, err = service.Create(ctx, externalwebhooks.CreateInput{
		InstallationID: "installation-1",
		WorkspaceID:    "ws-1",
		URL:            webhookURL,
		EventTypes:     []string{"published"},
	})
	require.NoError(t, err)
	require.NoError(t, externalwebhooks.EnqueueEvent(ctx, db, models.PublicationLifecycleEvent{
		ID:            "event-1",
		WorkspaceID:   "ws-1",
		PublicationID: "pub-1",
		Type:          "published",
		Status:        "succeeded",
		MetadataJSON:  `{}`,
		CreatedAt:     now,
	}))

	var job models.Job
	require.NoError(t, db.NewSelect().Model(&job).Scan(ctx))

	jobErr := service.HandleJob(ctx, job.Payload)
	require.Error(t, jobErr)
	require.ErrorIs(t, jobErr, syscall.ECONNREFUSED)
	require.NotContains(t, jobErr.Error(), secretPath, "job error must not include webhook path")
	require.NotContains(t, jobErr.Error(), secretQuery, "job error must not include webhook query")

	var delivery models.ExternalWebhookDelivery
	require.NoError(t, db.NewSelect().Model(&delivery).Scan(ctx))
	require.Equal(t, externalwebhooks.StatusFailed, delivery.Status)
	require.Contains(t, delivery.LastError, "connection refused")
	require.NotContains(t, delivery.LastError, secretPath, "stored delivery error must not include webhook path")
	require.NotContains(t, delivery.LastError, secretQuery, "stored delivery error must not include webhook query")

	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	NewExternalWebhookHandler(service, db, externalWebhookAuthenticator{installationID: "installation-1"}).RegisterRoutes(api)

	req := httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/v1/external-webhooks/deliveries?installation_id=installation-1", nil)
	req.Header.Set("Authorization", "Bearer external-webhook-token")
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), delivery.ID)
	require.NotContains(t, rec.Body.String(), secretPath, "deliveries API response must not include webhook path")
	require.NotContains(t, rec.Body.String(), secretQuery, "deliveries API response must not include webhook query")
}
