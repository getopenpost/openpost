package telegram

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/botingress"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

type webhookReadiness struct{}

func (webhookReadiness) DecideConnection(context.Context, string, string, providerreadiness.ExecutionIntent) providerreadiness.Decision {
	return providerreadiness.Decision{Connectable: true}
}

func (webhookReadiness) DecideAccountOperation(_ context.Context, account models.SocialAccount, op providerreadiness.Operation, _ providerreadiness.ExecutionIntent) providerreadiness.Decision {
	return providerreadiness.Decision{Observable: op == providerreadiness.OperationObservation && account.ID == "channel"}
}

func TestWebhookAcknowledgesUnlinkedChannelsButRetriesUnavailableIngress(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	ctx := t.Context()
	const secret = "local-webhook-secret"
	service := NewService(db, NewHTTPBotAPI("local-token", nil), "testbot", secret)
	service.SetProviderReadiness(webhookReadiness{})
	e := echo.New()
	service.RegisterWebhook(e, botingress.New(db, []byte("local-test-signing-key")))
	deliver := func(ctx context.Context, body, header string) int {
		req := httptest.NewRequestWithContext(ctx, http.MethodPost, WebhookPath, strings.NewReader(body))
		req.Header.Set(WebhookSecretHeader, header)
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, req)
		return rec.Code
	}
	const post = `{"update_id":1,"channel_post":{"message_id":125,"text":"News","chat":{"id":-1001,"type":"channel"}}}`
	const reaction = `{"update_id":2,"message_reaction_count":{"message_id":125,"chat":{"id":-1001,"type":"channel"},"reactions":[{"total_count":3}]}}`
	require.Equal(t, http.StatusUnauthorized, deliver(ctx, post, "wrong-secret"))
	require.Equal(t, http.StatusOK, deliver(ctx, post, secret))

	now := time.Now().UTC()
	_, err := db.NewInsert().Model(&models.Workspace{ID: "ws", Name: "Team"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.SocialAccount{
		ID: "channel", WorkspaceID: "ws", Platform: "telegram", AccountID: "-1001", Slug: "news", AccessTokenEnc: []byte{}, IsActive: true, CreatedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.TelegramConnection{
		SocialAccountID: "channel", WorkspaceID: "ws", ChatID: "-1001", ChatType: "channel",
		InstalledAt: now, CoverageStartedAt: now, CoverageKind: CoverageSinceInstallation, PermissionsVerifiedAt: now, CreatedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)
	canceled, cancel := context.WithCancel(ctx)
	cancel()
	require.Equal(t, http.StatusServiceUnavailable, deliver(canceled, reaction, secret))
	service.SetProviderReadiness(nil)
	require.Equal(t, http.StatusServiceUnavailable, deliver(ctx, reaction, secret))
	service.SetProviderReadiness(webhookReadiness{})
	require.Equal(t, http.StatusOK, deliver(ctx, reaction, secret))
	require.Equal(t, http.StatusOK, deliver(ctx, reaction, secret))

	_, err = db.NewUpdate().Model((*models.SocialAccount)(nil)).Set("is_active = false").Where("id = ?", "channel").Exec(ctx)
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, deliver(ctx, strings.Replace(post, `"update_id":1`, `"update_id":3`, 1), secret))

	var accepted []models.BotIngressEvent
	require.NoError(t, db.NewSelect().Model(&accepted).Scan(ctx))
	require.Len(t, accepted, 1)
	require.Equal(t, "2", accepted[0].ProviderEventID)
	require.Equal(t, "telegram.reaction_count", accepted[0].Kind)
	require.Equal(t, "ws", accepted[0].WorkspaceID)
	require.Equal(t, "channel", accepted[0].SocialAccountID)
}
