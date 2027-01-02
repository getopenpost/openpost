package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	apiroutes "github.com/openpost/backend/internal/api"
	"github.com/openpost/backend/internal/api/handlers"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/config"
	"github.com/openpost/backend/internal/diagnostics"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

type ownerSession struct{}

func (ownerSession) AuthenticateBearer(context.Context, string) (*middleware.Principal, error) {
	return &middleware.Principal{UserID: "owner", SessionID: "owner-session", Email: "owner@example.test"}, nil
}

func TestReportsReachOwnerConsoleWhateverDiscordDoes(t *testing.T) {
	var requests atomic.Int32
	discord := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { requests.Add(1); w.WriteHeader(http.StatusNotFound) }))
	defer discord.Close()
	for name, tc := range map[string]struct{ webhook, status string }{
		"rejected webhook": {discord.URL + "/webhooks/123/private-token", "rejected"},
		"no webhook":       {"", ""},
	} {
		t.Run(name, func(t *testing.T) {
			db := testdb.New(t)
			_, err := db.ExecContext(t.Context(), `INSERT INTO users (id,email,is_admin,email_verified_at) VALUES ('owner','owner@example.test',true,now())`)
			require.NoError(t, err)
			cfg := &config.Config{Edition: config.EditionCloud, OwnerUserID: "owner", JWTSecret: "local-only", DiagnosticsIngestEnabled: true, DiagnosticsDiscordWebhookURL: tc.webhook}
			receiver := newDiagnosticsIngester(cfg, db)
			e := echo.New()
			api := humaecho.NewV4(e, apiroutes.OpenAPIConfig("1"))
			handlers.NewIngestHandler(receiver).RegisterRoutes(api)
			apiroutes.RegisterHealth(api, db, apiroutes.NewReadiness(), nil, receiver)
			handlers.RegisterOwner(api, db, ownerSession{}, cfg.Edition, cfg.OwnerUserID, nil, nil, nil, "", false, receiver)
			server := httptest.NewServer(e)
			defer server.Close()
			reporter := diagnostics.NewReporter(diagnostics.Config{Enabled: true, InstallationIDFile: filepath.Join(t.TempDir(), "id"), Version: "1.2.3", ReceiverURL: server.URL + "/diagnostics/ingest", PublicURL: server.URL, DeploymentSecret: cfg.JWTSecret})
			defer reporter.Close()
			reporter.ReportStartupFailureSync("db_init")
			require.Eventually(t, func() bool { return receiver.AlertStatus() == tc.status }, 3*time.Second, 5*time.Millisecond)
			reporter.ReportStartupFailureSync("db_migrate")
			for _, path := range []string{"/ready", "/admin/owner/overview"} {
				r := httptest.NewRequestWithContext(t.Context(), http.MethodGet, path, nil)
				r.Header.Set("Authorization", "Bearer owner")
				w := httptest.NewRecorder()
				e.ServeHTTP(w, r)
				require.Equal(t, http.StatusOK, w.Code, w.Body.String())
				var body struct {
					AlertDelivery string `json:"alert_delivery"`
				}
				require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
				require.Equal(t, tc.status, body.AlertDelivery, path)
				require.NotContains(t, w.Body.String(), "private-token")
			}
			count, err := db.NewSelect().Table("owner_issues").Count(t.Context())
			require.NoError(t, err)
			require.EqualValues(t, 2, count)
		})
	}
	require.EqualValues(t, 1, requests.Load(), "a rejected webhook is called once")
}
