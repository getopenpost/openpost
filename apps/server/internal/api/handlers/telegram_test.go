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
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/botingress"
	"github.com/openpost/backend/internal/services/providerreadiness"
	telegramservice "github.com/openpost/backend/internal/services/telegram"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

type issueCodeReadiness struct{}

func (issueCodeReadiness) DecideConnection(context.Context, string, string, providerreadiness.ExecutionIntent) providerreadiness.Decision {
	return providerreadiness.Decision{Executable: true, Connectable: true}
}
func (issueCodeReadiness) DecideAccountOperation(context.Context, models.SocialAccount, providerreadiness.Operation, providerreadiness.ExecutionIntent) providerreadiness.Decision {
	return providerreadiness.Decision{}
}

type issueCodeBotAPI struct{}

func (issueCodeBotAPI) GetMe(context.Context) (telegramservice.User, error) {
	return telegramservice.User{ID: 7, IsBot: true, Username: "openpost_bot"}, nil
}
func (issueCodeBotAPI) GetChat(_ context.Context, chatID string) (telegramservice.Chat, error) {
	if chatID == "-1001" {
		return telegramservice.Chat{ID: -1001, Type: "channel", Title: "Launch"}, nil
	}
	return telegramservice.Chat{}, nil
}
func (issueCodeBotAPI) GetChatMember(context.Context, string, int64) (telegramservice.ChatMember, error) {
	return telegramservice.ChatMember{Status: "administrator", CanPostMessages: true}, nil
}
func (issueCodeBotAPI) GetChatAdministrators(context.Context, string) ([]telegramservice.ChatMember, error) {
	return nil, nil
}
func (issueCodeBotAPI) SetWebhook(context.Context, telegramservice.SetWebhookRequest) error {
	return nil
}

func TestTelegramConnectionCodeIsWorkspaceBoundAndReturnedOnlyAtIssuance(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	now := time.Date(2026, time.August, 31, 12, 0, 0, 0, time.UTC)
	_, err := db.NewInsert().Model(&models.User{ID: "user-1", Email: "user@example.com", CreatedAt: now}).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: "workspace-1", Name: "Launch", CreatedAt: now}).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.WorkspaceMember{
		WorkspaceID: "workspace-1", UserID: "user-1", Role: models.WorkspaceRoleEditor,
		Status: models.WorkspaceMemberStatusActive,
	}).Exec(t.Context())
	require.NoError(t, err)

	ingress := botingress.New(db, []byte("test-signing-key-that-is-not-returned"))
	ingress.SetNowForTest(func() time.Time { return now })
	telegram := telegramservice.NewService(db, issueCodeBotAPI{}, "openpost_bot", "private-webhook-secret")
	telegram.SetProviderReadiness(issueCodeReadiness{})
	require.NoError(t, ingress.RegisterProcessor("telegram", telegram))
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	NewTelegramConnectionHandler(db, testAuthenticator{}, ingress, telegram, nil).RegisterRoutes(api)

	payload := bytes.NewBufferString(`{"workspace_id":"workspace-1","expected_chat_id":"-1001"}`)
	request := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/accounts/telegram/connection-code", payload)
	request.Header.Set("Authorization", "Bearer web-token")
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	e.ServeHTTP(response, request)
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	var output IssueTelegramConnectionCodeResponse
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &output))
	require.Contains(t, output.Code, "/connect opbn1.")
	require.Equal(t, now.Add(botingress.ConnectionNonceTTL), output.ExpiresAt)

	var nonce models.BotConnectionNonce
	require.NoError(t, db.NewSelect().Model(&nonce).Scan(t.Context()))
	require.Equal(t, "workspace-1", nonce.WorkspaceID)
	require.Equal(t, "-1001", nonce.ExpectedSubjectReference)
	require.NotEmpty(t, nonce.NonceHash)
	stored, err := json.Marshal(nonce)
	require.NoError(t, err)
	require.NotContains(t, string(stored), output.Code)
	require.NotContains(t, string(stored), "private-webhook-secret")

	missingChatRequest := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/accounts/telegram/connection-code", bytes.NewBufferString(`{"workspace_id":"workspace-1"}`))
	missingChatRequest.Header.Set("Authorization", "Bearer web-token")
	missingChatRequest.Header.Set("Content-Type", "application/json")
	missingChatResponse := httptest.NewRecorder()
	e.ServeHTTP(missingChatResponse, missingChatRequest)
	require.Equal(t, http.StatusUnprocessableEntity, missingChatResponse.Code)
	count, err := db.NewSelect().Model((*models.BotConnectionNonce)(nil)).Count(t.Context())
	require.NoError(t, err)
	require.EqualValues(t, 1, count)

	// A channel has no linked account yet when its first /connect arrives.
	telegram.RegisterWebhook(e, ingress)
	body := `{"update_id":42,"channel_post":{"message_id":12,"chat":{"type":"channel","id":-1001},"text":"` + output.Code + `"}}`
	webhook := httptest.NewRequestWithContext(t.Context(), http.MethodPost, telegramservice.WebhookPath, bytes.NewBufferString(body))
	webhook.Header.Set(telegramservice.WebhookSecretHeader, "private-webhook-secret")
	ack := httptest.NewRecorder()
	e.ServeHTTP(ack, webhook)
	require.Equal(t, http.StatusOK, ack.Code)
	var event models.BotIngressEvent
	require.NoError(t, db.NewSelect().Model(&event).Where("provider_event_id = ?", "42").Scan(t.Context()))
	require.Equal(t, "telegram.connection_requested", event.Kind)
	require.Equal(t, nonce.WorkspaceID, event.WorkspaceID)
	require.Equal(t, nonce.ID, event.ConnectionNonceID)
	require.Empty(t, event.ContentText)
}

func TestTelegramQueuedConnectCannotUndoLaterDisconnect(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	ctx := t.Context()
	t0 := time.Date(2026, time.August, 31, 12, 0, 0, 0, time.UTC)
	now := t0
	_, err := db.NewInsert().Model(&models.User{ID: "user-1", Email: "user@example.com", CreatedAt: t0}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: "workspace-1", Name: "Launch", CreatedAt: t0}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.WorkspaceMember{
		WorkspaceID: "workspace-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin,
		Status: models.WorkspaceMemberStatusActive,
	}).Exec(ctx)
	require.NoError(t, err)

	ingress := botingress.New(db, []byte("test-signing-key"))
	ingress.SetNowForTest(func() time.Time { return now })
	telegram := telegramservice.NewService(db, issueCodeBotAPI{}, "openpost_bot", "private-webhook-secret")
	telegram.SetProviderReadiness(issueCodeReadiness{})
	require.NoError(t, ingress.RegisterProcessor("telegram", telegram))
	require.NoError(t, ingress.RegisterProcessor("telegram", telegram))

	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	telegram.RegisterWebhook(e, ingress)
	oauthHandler := NewOAuthHandler(db, nil, nil, testAuthenticator{}, false, "https://app.openpost.test")
	oauthHandler.RevokeAccountGrant(api)

	// Seed an active Telegram channel connection.
	_, err = db.NewInsert().Model(&models.SocialAccount{
		ID: "tg-acc-1", WorkspaceID: "workspace-1", Slug: "telegram-launch", Platform: "telegram",
		AccountID: "-1001", AccountUsername: "Launch", AccessTokenEnc: []byte{}, IsActive: true, CreatedAt: t0,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.TelegramConnection{
		SocialAccountID: "tg-acc-1", WorkspaceID: "workspace-1", ChatID: "-1001", ChatType: "channel",
		InstalledAt: t0, CoverageStartedAt: t0, CoverageKind: telegramservice.CoverageSinceInstallation,
		PermissionsVerifiedAt: t0, CreatedAt: t0,
	}).Exec(ctx)
	require.NoError(t, err)

	// A /connect arrives at t0 + 1s and is queued before being processed.
	now = t0.Add(time.Second)
	issued, err := ingress.IssueNonce(ctx, botingress.IssueNonceInput{
		Provider: "telegram", WorkspaceID: "workspace-1", CreatedByUserID: "user-1", ExpectedSubjectReference: "-1001",
	})
	require.NoError(t, err)
	body := `{"update_id":501,"channel_post":{"message_id":21,"date":1788177601,"chat":{"type":"channel","id":-1001},"text":"/connect ` + issued.Credential + `"}}`
	webhook := httptest.NewRequestWithContext(ctx, http.MethodPost, telegramservice.WebhookPath, bytes.NewBufferString(body))
	webhook.Header.Set(telegramservice.WebhookSecretHeader, "private-webhook-secret")
	ack := httptest.NewRecorder()
	e.ServeHTTP(ack, webhook)
	require.Equal(t, http.StatusOK, ack.Code)

	// Workspace admin disconnects the Telegram account AFTER the /connect was received.
	disconnectReq := httptest.NewRequestWithContext(ctx, http.MethodDelete, "/api/v1/accounts/tg-acc-1/grant", nil)
	disconnectReq.Header.Set("Authorization", "Bearer web-token")
	disconnectRec := httptest.NewRecorder()
	e.ServeHTTP(disconnectRec, disconnectReq)
	require.Equal(t, http.StatusNoContent, disconnectRec.Code, disconnectRec.Body.String())

	// Now the queued /connect job runs: it must NOT reactivate the disconnected account.
	var jobs []models.Job
	require.NoError(t, db.NewSelect().Model(&jobs).Order("created_at ASC").Scan(ctx))
	require.Len(t, jobs, 1)
	_ = ingress.HandleJob(ctx, jobs[0].Type, jobs[0].Payload)

	var account models.SocialAccount
	require.NoError(t, db.NewSelect().Model(&account).Where("id = ?", "tg-acc-1").Scan(ctx))
	require.False(t, account.IsActive, "a /connect received before disconnect must not undo the disconnect")

	// Counter-case: a fresh /connect received AFTER the disconnect reconnects the chat.
	now = time.Now().UTC().Add(time.Second)
	fresh, err := ingress.IssueNonce(ctx, botingress.IssueNonceInput{
		Provider: "telegram", WorkspaceID: "workspace-1", CreatedByUserID: "user-1", ExpectedSubjectReference: "-1001",
	})
	require.NoError(t, err)
	freshBody := `{"update_id":502,"channel_post":{"message_id":22,"date":1788177602,"chat":{"type":"channel","id":-1001},"text":"/connect ` + fresh.Credential + `"}}`
	freshReq := httptest.NewRequestWithContext(ctx, http.MethodPost, telegramservice.WebhookPath, bytes.NewBufferString(freshBody))
	freshReq.Header.Set(telegramservice.WebhookSecretHeader, "private-webhook-secret")
	freshRec := httptest.NewRecorder()
	e.ServeHTTP(freshRec, freshReq)
	require.Equal(t, http.StatusOK, freshRec.Code)

	jobs = nil
	require.NoError(t, db.NewSelect().Model(&jobs).Order("created_at ASC").Scan(ctx))
	for _, job := range jobs {
		_ = ingress.HandleJob(ctx, job.Type, job.Payload)
	}
	require.NoError(t, db.NewSelect().Model(&account).Where("id = ?", "tg-acc-1").Scan(ctx))
	require.True(t, account.IsActive, "a /connect received after disconnect should reconnect the chat")
}
