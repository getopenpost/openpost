package main

import (
	"context"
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
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

type alertMailbox struct {
	notifications.EmailDeliveryPort
	messages chan notifications.EmailMessage
}

func (m alertMailbox) DeliverNotificationEmail(_ context.Context, msg notifications.EmailMessage) error {
	m.messages <- msg
	return nil
}

type ownerSession struct{}

func (ownerSession) AuthenticateBearer(context.Context, string) (*middleware.Principal, error) {
	return &middleware.Principal{UserID: "owner", SessionID: "owner-session", Email: "owner@example.test"}, nil
}

func TestRejectedDiscordAlertReachesOwner(t *testing.T) {
	db := testdb.New(t)
	_, err := db.ExecContext(t.Context(), `INSERT INTO users (id,email,is_admin,email_verified_at) VALUES ('owner','owner@example.test',true,now())`)
	require.NoError(t, err)
	var requests atomic.Int32
	discord := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { requests.Add(1); w.WriteHeader(http.StatusNotFound) }))
	defer discord.Close()
	mail := alertMailbox{messages: make(chan notifications.EmailMessage, 4)}
	cfg := &config.Config{Edition: config.EditionCloud, OwnerUserID: "owner", JWTSecret: "local-only", DiagnosticsIngestEnabled: true, DiagnosticsDiscordWebhookURL: discord.URL + "/webhooks/123/private-token"}
	receiver := newDiagnosticsIngester(cfg, db, mail)
	e := echo.New()
	api := humaecho.NewV4(e, apiroutes.OpenAPIConfig("1"))
	handlers.NewIngestHandler(receiver).RegisterRoutes(api)
	apiroutes.RegisterHealth(api, db, apiroutes.NewReadiness(), nil, receiver)
	handlers.RegisterOwner(api, db, ownerSession{}, cfg.Edition, cfg.OwnerUserID, nil, nil, nil, "", false, receiver)
	server := httptest.NewServer(e)
	defer server.Close()
	reporter := diagnostics.NewReporter(diagnostics.Config{Enabled: true, InstallationIDFile: filepath.Join(t.TempDir(), "id"), Version: "1.2.3", ReceiverURL: server.URL + "/diagnostics/ingest", PublicURL: server.URL, DeploymentSecret: cfg.JWTSecret})
	defer reporter.Close()
	reporter.ReportStartupFailureSync("db_init", diagnostics.CodeStartupFailed)
	select {
	case message := <-mail.messages:
		require.Equal(t, "owner@example.test", message.Recipient)
		require.Contains(t, message.Body, "OPENPOST_DIAGNOSTICS_DISCORD_WEBHOOK_URL")
		require.NotContains(t, message.Body, "private-token")
	case <-time.After(3 * time.Second):
		t.Fatal("owner received no warning")
	}
	reporter.ReportStartupFailureSync("db_migrate", diagnostics.CodeStartupFailed)
	for _, path := range []string{"/ready", "/admin/owner/overview"} {
		r := httptest.NewRequestWithContext(t.Context(), http.MethodGet, path, nil)
		r.Header.Set("Authorization", "Bearer owner")
		w := httptest.NewRecorder()
		e.ServeHTTP(w, r)
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
		require.Contains(t, w.Body.String(), `"alert_delivery":"rejected"`)
		require.NotContains(t, w.Body.String(), "private-token")
	}
	count, err := db.NewSelect().Table("owner_issues").Count(t.Context())
	require.NoError(t, err)
	require.EqualValues(t, 2, count)
	require.EqualValues(t, 1, requests.Load())
	require.Empty(t, mail.messages)
}
