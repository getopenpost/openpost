package main

import (
	"encoding/json"
	"net/http"
	"sync"

	"github.com/danielgtaylor/huma/v2"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/handlers"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/botingress"
	"github.com/openpost/backend/internal/services/providerinbox"
	telegramservice "github.com/openpost/backend/internal/services/telegram"
)

// plainRoutes are the routes that do not go through Huma: provider webhooks,
// files, OAuth and MCP. Every one is registered here, where
// TestPlainRoutesSayWhatLimitsStrangers sees it.
type plainRoutes struct {
	openAPI           func() *huma.OpenAPI
	inbox             *providerinbox.Service
	providerApps      []platform.AppConfig
	zernioSecret      string
	zernioFingerprint string
	xMessaging        *handlers.XMessagingHandler
	telegram          *telegramservice.Service
	botIngress        *botingress.Service
	media             *handlers.MediaHandler
	instanceBackup    *handlers.InstanceBackupHandler
	profile           *handlers.ProfileHandler
	billing           *handlers.BillingHandler
	emailDelivery     *handlers.EmailDeliveryWebhookHandler
	discovery         *handlers.PublicDiscoveryHandler
	mcp               *handlers.MCPHandler
	mcpOAuth          *handlers.MCPOAuthHandler
}

func (r plainRoutes) register(e *echo.Echo) {
	registerMetaInbox(e, r.inbox, r.providerApps)
	registerZernioInbox(e, r.inbox, r.zernioSecret, r.zernioFingerprint)
	r.xMessaging.RegisterWebhook(e)
	r.telegram.RegisterWebhook(e, r.botIngress)
	r.media.RegisterLegacyRoutes(e)
	r.instanceBackup.RegisterRoutes(e)
	r.profile.RegisterLegacyRoutes(e)
	r.billing.RegisterRoutes(e)
	r.emailDelivery.RegisterRoutes(e)
	r.discovery.RegisterRoutes(e)
	r.mcp.RegisterRoutes(e)
	r.mcpOAuth.RegisterEchoRoutes(e)

	// The first request arrives after every operation is registered.
	document := sync.OnceValues(func() ([]byte, error) { return json.Marshal(r.openAPI()) })
	e.GET("/openapi.json", func(c echo.Context) error {
		data, err := document()
		if err != nil {
			return c.JSON(http.StatusInternalServerError, map[string]string{"error": "failed to marshal spec"})
		}
		return c.Blob(http.StatusOK, "application/json", data)
	})
}
