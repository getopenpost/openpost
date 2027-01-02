package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	apiroutes "github.com/openpost/backend/internal/api"
	"github.com/openpost/backend/internal/api/handlers"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/services/apitokens"
	"github.com/openpost/backend/internal/services/auth"
	"github.com/openpost/backend/internal/services/billing"
	"github.com/openpost/backend/internal/services/botingress"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/openpost/backend/internal/services/mcpoauth"
	"github.com/openpost/backend/internal/services/mediasigner"
	"github.com/openpost/backend/internal/services/oauth2messaging"
	"github.com/openpost/backend/internal/services/providerinbox"
	telegramservice "github.com/openpost/backend/internal/services/telegram"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

const (
	limitsCaller = "limits every caller"
	needsSignIn  = "needs a sign-in"
)

// plainRouteRules says, for every route outside Huma, what stops one stranger
// from using it up: a limit, a sign-in, or the reason it needs neither.
var plainRouteRules = map[string]string{
	"POST /oauth/register": limitsCaller,
	"POST /oauth/revoke":   limitsCaller,
	"POST /oauth/token":    limitsCaller,

	"DELETE /api/v1/admin/backup/restore-points/:name": needsSignIn,
	"DELETE /api/v1/admin/backup/restore/pending":      needsSignIn,
	"GET /api/v1/admin/backup":                         needsSignIn,
	"GET /api/v1/admin/backup/export":                  needsSignIn,
	"GET /api/v1/media/metadata":                       needsSignIn,
	"POST /api/v1/admin/backup/restore/confirm":        needsSignIn,
	"POST /api/v1/admin/backup/restore/upload":         needsSignIn,
	"POST /api/v1/auth/profile/avatar":                 needsSignIn,
	"POST /api/v1/e2e/publications/:id/delivery":       needsSignIn,
	"POST /api/v1/media/batch-upload":                  needsSignIn,
	"POST /api/v1/media/upload":                        needsSignIn,
	"POST /mcp":                                        needsSignIn,
	"POST /mcp/":                                       needsSignIn,
	"POST /mcp/code":                                   needsSignIn,
	"POST /mcp/code/":                                  needsSignIn,
	"PUT /api/v1/media/upload-session/:id/content":     needsSignIn,
	"PUT /mcp/media-upload":                            needsSignIn,

	"POST /api/v1/billing/paddle/webhook":       "signed webhook",
	"POST /api/v1/email/delivery/webhook":       "signed webhook",
	"POST /api/v1/provider-inbox/meta/:appID":   "signed webhook",
	"POST /api/v1/provider-inbox/zernio":        "signed webhook",
	"POST /api/v1/webhooks/x/messaging":         "signed webhook",
	"POST " + telegramservice.WebhookPath:       "webhook with a shared secret",
	"GET /api/v1/provider-inbox/meta/:appID":    "compares one shared secret in memory",
	"GET /api/v1/webhooks/x/messaging":          "signs one short value in memory",
	"GET /avatars/:id":                          "cacheable picture",
	"HEAD /avatars/:id":                         "cacheable picture",
	"GET /media/:id":                            "file a page or a network loads many times; private ones need a sign-in or a signature",
	"HEAD /media/:id":                           "file a page or a network loads many times; private ones need a sign-in or a signature",
	"GET /media/:id/poster":                     "cacheable picture",
	"HEAD /media/:id/poster":                    "cacheable picture",
	"GET /media/:id/thumb/:size":                "cacheable picture",
	"HEAD /media/:id/thumb/:size":               "cacheable picture",
	"GET /api/v1/review-links/:link/media/:id":  "needs a signature the limited review page hands out",
	"HEAD /api/v1/review-links/:link/media/:id": "needs a signature the limited review page hands out",

	"GET /*":                                               "app files in memory",
	"HEAD /*":                                              "app files in memory",
	"GET /u/:username":                                     "public page that search engines read, one indexed lookup",
	"HEAD /u/:username":                                    "public page that search engines read, one indexed lookup",
	"GET /openapi.json":                                    "document prepared once",
	"GET /mcp":                                             "always refuses, reads nothing",
	"GET /mcp/":                                            "always refuses, reads nothing",
	"GET /mcp/code":                                        "always refuses, reads nothing",
	"GET /mcp/code/":                                       "always refuses, reads nothing",
	"GET /robots.txt":                                      "fixed text",
	"HEAD /robots.txt":                                     "fixed text",
	"GET /mcp/server-card":                                 "facts in memory",
	"HEAD /mcp/server-card":                                "facts in memory",
	"GET /.well-known/api-catalog":                         "facts in memory",
	"HEAD /.well-known/api-catalog":                        "facts in memory",
	"GET /.well-known/mcp/server-card.json":                "facts in memory",
	"HEAD /.well-known/mcp/server-card.json":               "facts in memory",
	"GET /.well-known/oauth-authorization-server":          "facts in memory",
	"GET /.well-known/oauth-protected-resource":            "facts in memory",
	"HEAD /.well-known/oauth-protected-resource":           "facts in memory",
	"GET /.well-known/oauth-protected-resource/mcp":        "facts in memory",
	"HEAD /.well-known/oauth-protected-resource/mcp":       "facts in memory",
	"GET /.well-known/oauth-protected-resource/mcp/":       "facts in memory",
	"HEAD /.well-known/oauth-protected-resource/mcp/":      "facts in memory",
	"GET /.well-known/oauth-protected-resource/mcp/code":   "facts in memory",
	"HEAD /.well-known/oauth-protected-resource/mcp/code":  "facts in memory",
	"GET /.well-known/oauth-protected-resource/mcp/code/":  "facts in memory",
	"HEAD /.well-known/oauth-protected-resource/mcp/code/": "facts in memory",

	"GET /api/v1/docs":             "fixed page",
	"GET /api/v1/openapi.json":     "document prepared once",
	"GET /api/v1/openapi-3.0.json": "document prepared once",
	"GET /api/v1/openapi.yaml":     "document prepared once",
	"GET /api/v1/openapi-3.0.yaml": "document prepared once",
	"GET /api/v1/schemas/:schema":  "facts in memory",
}

// Huma's own operations are checked by TestPublicOperationsLimitEveryCaller.
// This covers the rest of the server: the plain routes, the pages and the
// documents Huma adds by itself.
func TestPlainRoutesSayWhatLimitsStrangers(t *testing.T) {
	db := testdb.New(t)
	authService := auth.NewService("secret")
	authenticator := middleware.NewJWTAuthenticator(authService)
	tokens := apitokens.NewService(db)
	apps := externalapps.NewService(db, tokens, "https://openpost.test")
	apps.SetDynamicRegistrationEnabled(true)
	oauth := handlers.NewMCPOAuthHandler(mcpoauth.NewService(db, tokens), authenticator, "https://openpost.test")
	oauth.SetExternalApplicationService(apps)
	media := handlers.NewMediaHandler(db, nil, authService, authenticator, mediasigner.New("secret"))
	mcp := handlers.NewMCPHandler(db, authenticator)
	mcp.SetMediaHandler(media)

	var developmentBuild bool
	newServer := func(withMetadata bool) *echo.Echo {
		e := echo.New()
		if withMetadata {
			middleware.UseTrustedProxies(e, nil)
		}
		api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), apiroutes.OpenAPIConfig("1.0.0"))
		plainRoutes{
			openAPI: api.OpenAPI, inbox: providerinbox.NewService(db, nil),
			xMessaging: handlers.NewXMessagingHandler(authenticator, oauth2messaging.NewService(db, nil, oauth2messaging.Config{}, nil)),
			telegram:   telegramservice.NewService(db, nil, "openpost_bot", "secret"), botIngress: botingress.New(db, []byte("key")),
			media: media, instanceBackup: handlers.NewInstanceBackupHandler(db, authenticator, handlers.InstanceBackupConfig{}),
			profile:       handlers.NewProfileHandler(db, authenticator, nil),
			billing:       handlers.NewBillingHandler(billing.NewService(db, "secret"), db, authenticator),
			emailDelivery: handlers.NewEmailDeliveryWebhookHandler(nil, ""),
			discovery:     handlers.NewPublicDiscoveryHandler("https://openpost.test", "1.0.0"),
			mcp:           mcp, mcpOAuth: oauth,
		}.register(e)
		developmentBuild = registerE2EDeliveryProjection(e, db, authenticator, true) == nil
		registerSpaRoutesFromFS(e, withAppRoutes(fstest.MapFS{"index.html": {Data: []byte("<!doctype html>")}}, "/"), db, "", false, true, nil)
		return e
	}
	known, unknown := newServer(true), newServer(false)
	status := func(e *echo.Echo, route string) int {
		method, path, _ := strings.Cut(route, " ")
		req := httptest.NewRequestWithContext(t.Context(), method, path, nil)
		req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
		req.Header.Set(echo.HeaderAccept, "application/json, text/event-stream")
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, req)
		return rec.Code
	}

	registered := map[string]bool{}
	for _, route := range known.Routes() {
		if route.Method != echo.RouteNotFound {
			registered[route.Method+" "+route.Path] = true
		}
	}
	require.Greater(t, len(registered), 60, "the walk must see the whole server")
	for route := range registered {
		t.Run(route, func(t *testing.T) {
			switch rule := plainRouteRules[route]; rule {
			case "":
				t.Fatal("give this route a caller limit, a sign-in or the reason it needs neither")
			case limitsCaller:
				require.Equal(t, http.StatusTooManyRequests, status(unknown, route), "a caller the server cannot name must be refused")
				require.NotEqual(t, http.StatusTooManyRequests, status(known, route), "a first request must pass the limit")
			case needsSignIn:
				require.Equal(t, http.StatusUnauthorized, status(known, route))
			}
		})
	}
	for route := range plainRouteRules {
		if developmentBuild || !strings.Contains(route, "/e2e/") {
			require.True(t, registered[route], "%s is gone, remove its rule", route)
		}
	}
}
