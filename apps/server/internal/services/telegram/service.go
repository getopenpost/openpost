package telegram

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/bounded"
	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/botingress"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/uptrace/bun"
)

const (
	WebhookPath               = "/api/v1/webhooks/telegram"
	WebhookSecretHeader       = "X-Telegram-Bot-Api-Secret-Token"
	CoverageSinceInstallation = "since_installation"
	CoverageDescription       = "Channel posts are observed since bot installation; Telegram does not provide history backfill."

	replyOnlyAdminsCanConnect = "Only a chat administrator can connect this group to OpenPost."
	replyInvalidOrExpiredCode = "This connection code is invalid, expired, or meant for another chat. Generate a new code in OpenPost and try again."
)

var slugUnsafe = regexp.MustCompile(`[^a-z0-9]+`)

type ReadinessGate interface {
	DecideConnection(context.Context, string, string, providerreadiness.ExecutionIntent) providerreadiness.Decision
	DecideAccountOperation(context.Context, models.SocialAccount, providerreadiness.Operation, providerreadiness.ExecutionIntent) providerreadiness.Decision
}

type ChannelObserver interface {
	ObserveTelegramChannel(context.Context, models.BotIngressEvent) error
}

type Service struct {
	channelObserver ChannelObserver
	db              *bun.DB
	api             BotAPI
	botUsername     string
	webhookSecret   string
	readiness       ReadinessGate
	now             func() time.Time
}

func NewService(db *bun.DB, api BotAPI, botUsername, webhookSecret string) *Service {
	return &Service{
		db: db, api: api,
		botUsername:   strings.TrimPrefix(strings.TrimSpace(botUsername), "@"),
		webhookSecret: strings.TrimSpace(webhookSecret),
		now:           func() time.Time { return time.Now().UTC() },
	}
}

func (service *Service) SetChannelObserver(observer ChannelObserver) {
	service.channelObserver = observer
}

func (service *Service) SetProviderReadiness(readiness ReadinessGate) {
	service.readiness = readiness
}

func (service *Service) BotUsername() string {
	if service == nil {
		return ""
	}
	return service.botUsername
}

func (service *Service) OperationReady(ctx context.Context, operation providerreadiness.Operation) bool {
	if service == nil || service.readiness == nil {
		return false
	}
	if operation == providerreadiness.OperationConnect {
		return service.readiness.DecideConnection(ctx, capabilities.ProviderTelegram, "", providerreadiness.ExecutionIntentProduction).Connectable
	}
	return false
}

func (service *Service) Available() bool {
	return service != nil && service.db != nil && service.api != nil && service.botUsername != "" && service.webhookSecret != ""
}

func (service *Service) ConfigureWebhook(ctx context.Context, publicURL string) error {
	if !service.Available() || !service.OperationReady(ctx, providerreadiness.OperationConnect) {
		return ErrProviderUnavailable
	}
	base, err := url.Parse(strings.TrimSpace(publicURL))
	if err != nil || base.Scheme != "https" || base.Host == "" || base.User != nil || base.RawQuery != "" || base.Fragment != "" {
		return ErrProviderUnavailable
	}
	base.Path = strings.TrimRight(base.Path, "/") + WebhookPath
	return service.api.SetWebhook(ctx, SetWebhookRequest{
		URL: base.String(), SecretToken: service.webhookSecret,
		AllowedUpdates: append([]string(nil), RequiredUpdateTypes...),
	})
}

//nolint:gocyclo // Bounded webhook read, secret verification, routing, and connection redemption stay in one handler.
func (service *Service) RegisterWebhook(e *echo.Echo, ingress *botingress.Service) {
	if service == nil || e == nil || ingress == nil {
		return
	}
	normalizer := NewUpdateNormalizer(service.botUsername)
	e.POST(WebhookPath, func(c echo.Context) error {
		request := c.Request()
		request.Body = http.MaxBytesReader(c.Response(), request.Body, botingress.MaxEventBodyBytes)
		body, err := bounded.Prefix(request.Body, botingress.MaxEventBodyBytes+1)
		var tooLarge *http.MaxBytesError
		if err != nil && !errors.As(err, &tooLarge) {
			return c.JSON(http.StatusBadRequest, map[string]bool{"ok": false})
		}
		if err != nil || len(body) > botingress.MaxEventBodyBytes {
			return c.JSON(http.StatusRequestEntityTooLarge, map[string]bool{"ok": false})
		}
		verifier := botingress.SecretHeaderVerifier{HeaderName: WebhookSecretHeader, Secret: service.webhookSecret}
		if err := verifier.Verify(request.Header, body); err != nil {
			return c.JSON(http.StatusUnauthorized, map[string]bool{"ok": false})
		}
		normalized, err := normalizer.Normalize(body)
		if err != nil {
			return c.JSON(http.StatusOK, map[string]bool{"ok": true})
		}
		accept, err := service.shouldAcceptEvent(request.Context(), &normalized)
		if err != nil {
			return c.JSON(http.StatusServiceUnavailable, map[string]bool{"ok": false})
		}
		if !accept {
			return c.JSON(http.StatusOK, map[string]bool{"ok": true})
		}
		acceptReq := botingress.AcceptRequest{
			Provider: "telegram", Headers: request.Header, Body: body,
			Verifier:   verifier,
			Normalizer: verifiedUpdate{normalized},
		}
		var acceptErr error
		if normalized.Kind == "telegram.connection_requested" {
			acceptErr = service.handleConnectionWebhook(request.Context(), ingress, acceptReq, normalized)
		} else {
			_, acceptErr = ingress.Accept(request.Context(), acceptReq)
		}
		if errors.Is(acceptErr, botingress.ErrInvalidSignature) {
			return c.JSON(http.StatusUnauthorized, map[string]bool{"ok": false})
		}
		if errors.Is(acceptErr, botingress.ErrIngressUnavailable) || errors.Is(acceptErr, ErrProviderUnavailable) {
			return c.JSON(http.StatusServiceUnavailable, map[string]bool{"ok": false})
		}
		// Telegram receives one fixed acknowledgement. Connection credentials and
		// rejection details are never reflected into provider responses.
		return c.JSON(http.StatusOK, map[string]bool{"ok": true})
	})
}

func (service *Service) handleConnectionWebhook(
	ctx context.Context,
	ingress *botingress.Service,
	acceptReq botingress.AcceptRequest,
	normalized botingress.NormalizedEvent,
) error {
	admin, err := ingress.VerifyDestinationAdmin(ctx, "telegram", normalized, service)
	if err != nil {
		if errors.Is(err, botingress.ErrNotDestinationAdmin) || errors.Is(err, ErrNotChatAdmin) {
			service.replyToGroupConnectionFailure(ctx, normalized, replyOnlyAdminsCanConnect)
		}
		return err
	}
	_, err = ingress.RedeemConnection(ctx, acceptReq, admin)
	if err != nil {
		if errors.Is(err, botingress.ErrInvalidNonce) || errors.Is(err, botingress.ErrNonceExpired) ||
			errors.Is(err, botingress.ErrNonceConsumed) || errors.Is(err, botingress.ErrInvalidEvent) {
			service.replyToGroupConnectionFailure(ctx, normalized, replyInvalidOrExpiredCode)
		}
		return err
	}
	return nil
}

func (service *Service) replyToGroupConnectionFailure(ctx context.Context, event botingress.NormalizedEvent, text string) {
	if event.ParentReference != "group" && event.ParentReference != "supergroup" {
		return
	}
	publishingAPI, ok := service.api.(PublishingBotAPI)
	if !ok || strings.TrimSpace(event.SubjectReference) == "" || strings.TrimSpace(text) == "" {
		return
	}
	_, _ = publishingAPI.Send(ctx, OutboundRequest{
		Kind:                "message",
		ChatID:              event.SubjectReference,
		Text:                text,
		DisableNotification: true,
	})
}

// VerifyDestinationAdmin confirms directly with the Telegram Bot API that the
// acting sender administers the destination chat.
//
// Authority rules follow the official Telegram Bot API specification
// (https://core.telegram.org/bots/api#chatmemberadministrator,
// https://core.telegram.org/bots/api#chatmemberowner,
// https://core.telegram.org/bots/api#message, checked 2026-04):
//   - Groups and supergroups (named sender): getChatMember(chat, user_id) must
//     report status "creator" or status "administrator" with can_manage_chat
//     (implied by any administrator privilege in Telegram).
//   - Groups and supergroups (anonymous admin): Telegram only emits
//     sender_chat.id == chat.id for anonymous administrators; getChat confirms
//     the chat identity and group/supergroup type.
//   - Channels: only administrators with posting rights can send channel_post;
//     getChat confirms the chat is a channel, and a named sender additionally
//     requires creator or administrator with can_manage_chat and
//     can_post_messages.
func (service *Service) VerifyDestinationAdmin(
	ctx context.Context,
	req botingress.DestinationAdminCheckRequest,
) (botingress.DestinationAdminCheckResult, error) {
	if !service.Available() || req.Provider != "telegram" {
		return botingress.DestinationAdminCheckResult{}, ErrProviderUnavailable
	}
	chatID := strings.TrimSpace(req.SubjectReference)
	parsedChatID, err := strconv.ParseInt(chatID, 10, 64)
	if err != nil || parsedChatID == 0 {
		return botingress.DestinationAdminCheckResult{}, ErrInvalidUpdate
	}
	chatType := strings.ToLower(strings.TrimSpace(req.ParentReference))
	chat, err := service.api.GetChat(ctx, chatID)
	if err != nil {
		return botingress.DestinationAdminCheckResult{}, ErrProviderUnavailable
	}
	chat.Type = strings.ToLower(strings.TrimSpace(chat.Type))
	if chat.ID != parsedChatID || chat.Type != chatType {
		return botingress.DestinationAdminCheckResult{}, ErrChatIdentityMismatch
	}
	switch req.ActorKind {
	case ActorKindUser:
		return service.verifyUserDestinationAdmin(ctx, chatID, chat.Type, req.ActorReference)
	case ActorKindAnonymousAdmin:
		return verifyChatScopedAdmin(chatID, req.ActorReference, ActorKindAnonymousAdmin, "anonymous:"+chatID, chat.Type == "group" || chat.Type == "supergroup")
	case ActorKindChannelPost:
		return verifyChatScopedAdmin(chatID, req.ActorReference, ActorKindChannelPost, "channel:"+chatID, chat.Type == "channel")
	default:
		return botingress.DestinationAdminCheckResult{}, ErrNotChatAdmin
	}
}

func (service *Service) verifyUserDestinationAdmin(ctx context.Context, chatID, chatType, actorRef string) (botingress.DestinationAdminCheckResult, error) {
	if chatType != "group" && chatType != "supergroup" && chatType != "channel" {
		return botingress.DestinationAdminCheckResult{}, ErrUnsupportedChat
	}
	userID, parseErr := strconv.ParseInt(strings.TrimSpace(actorRef), 10, 64)
	if parseErr != nil || userID <= 0 {
		return botingress.DestinationAdminCheckResult{}, ErrNotChatAdmin
	}
	member, err := service.api.GetChatMember(ctx, chatID, userID)
	if err != nil {
		return botingress.DestinationAdminCheckResult{}, ErrProviderUnavailable
	}
	if err := verifySenderAdministrator(chatType, userID, member); err != nil {
		return botingress.DestinationAdminCheckResult{}, err
	}
	return botingress.DestinationAdminCheckResult{
		Authorized:       true,
		SubjectReference: chatID,
		ActorReference:   strconv.FormatInt(userID, 10),
		ActorKind:        ActorKindUser,
	}, nil
}

func verifyChatScopedAdmin(chatID, actorRef, actorKind, expectedActor string, chatSupported bool) (botingress.DestinationAdminCheckResult, error) {
	if !chatSupported {
		return botingress.DestinationAdminCheckResult{}, ErrUnsupportedChat
	}
	if strings.TrimSpace(actorRef) != expectedActor {
		return botingress.DestinationAdminCheckResult{}, ErrNotChatAdmin
	}
	return botingress.DestinationAdminCheckResult{
		Authorized:       true,
		SubjectReference: chatID,
		ActorReference:   expectedActor,
		ActorKind:        actorKind,
	}, nil
}

func verifySenderAdministrator(chatType string, expectedUserID int64, member ChatMember) error {
	if member.User != nil {
		if member.User.ID != 0 && member.User.ID != expectedUserID {
			return ErrNotChatAdmin
		}
		if member.User.IsBot {
			return ErrNotChatAdmin
		}
	}
	status := strings.ToLower(strings.TrimSpace(member.Status))
	switch status {
	case "creator":
		return nil
	case "administrator":
		if !member.CanManageChat {
			return ErrNotChatAdmin
		}
		if chatType == "channel" && !member.CanPostMessages {
			return ErrNotChatAdmin
		}
		return nil
	default:
		return ErrNotChatAdmin
	}
}

// Preserve the destination verified at receipt, even if a channel is
// disconnected or transferred while the job is waiting.
type verifiedUpdate struct{ event botingress.NormalizedEvent }

func (v verifiedUpdate) Normalize([]byte) (botingress.NormalizedEvent, error) {
	return v.event, nil
}

func (service *Service) shouldAcceptEvent(ctx context.Context, event *botingress.NormalizedEvent) (bool, error) {
	switch event.Kind {
	case "telegram.connection_requested", "telegram.membership_changed":
		if service.OperationReady(ctx, providerreadiness.OperationConnect) {
			return true, nil
		}
	case "telegram.chat_migrated":
		var account models.SocialAccount
		err := service.db.NewSelect().Model(&account).
			Join("JOIN telegram_connections AS tc ON tc.social_account_id = social_account.id AND tc.workspace_id = social_account.workspace_id AND tc.chat_id = social_account.account_id").
			Where("tc.chat_id = ? AND tc.chat_type = 'group' AND social_account.is_active", event.SubjectReference).
			Scan(ctx)
		if errors.Is(err, sql.ErrNoRows) {
			return false, nil
		}
		if err != nil {
			return false, err
		}
		if service.OperationReady(ctx, providerreadiness.OperationConnect) {
			event.WorkspaceID = account.WorkspaceID
			event.SocialAccountID = account.ID
			return true, nil
		}
	case "telegram.channel_post", "telegram.reaction_count":
		var account models.SocialAccount
		err := service.db.NewSelect().Model(&account).
			Join("JOIN telegram_connections AS tc ON tc.social_account_id = social_account.id AND tc.workspace_id = social_account.workspace_id AND tc.chat_id = social_account.account_id").
			Where("tc.chat_id = ? AND tc.chat_type = 'channel' AND social_account.is_active", event.SubjectReference).
			Scan(ctx)
		if errors.Is(err, sql.ErrNoRows) {
			// A bot can see traffic before /connect or after disconnection. There
			// is no destination for it, so acknowledge without storing or retrying.
			return false, nil
		}
		if err != nil {
			return false, err
		}
		if service.readiness != nil && service.readiness.DecideAccountOperation(ctx, account, providerreadiness.OperationObservation, providerreadiness.ExecutionIntentProduction).Observable {
			event.WorkspaceID = account.WorkspaceID
			event.SocialAccountID = account.ID
			return true, nil
		}
	}
	return false, ErrProviderUnavailable
}

//nolint:gocyclo // Identity, admin re-check, membership, and destination permission checks remain one pre-persistence boundary.
func (service *Service) Process(ctx context.Context, event models.BotIngressEvent) error {
	if !service.Available() || event.Provider != "telegram" {
		return ErrInvalidUpdate
	}
	switch event.Kind {
	case "telegram.membership_changed":
		if !service.OperationReady(ctx, providerreadiness.OperationConnect) {
			return ErrProviderUnavailable
		}
		return service.recordMembership(ctx, event)
	case "telegram.chat_migrated":
		if !service.OperationReady(ctx, providerreadiness.OperationConnect) {
			return ErrProviderUnavailable
		}
		return service.migrateChat(ctx, event)
	case "telegram.channel_post", "telegram.reaction_count":
		if service.channelObserver == nil || event.WorkspaceID == "" || event.SocialAccountID == "" {
			return nil
		}
		return service.channelObserver.ObserveTelegramChannel(ctx, event)
	case "telegram.connection_requested":
		if event.WorkspaceID == "" || event.ConnectionNonceID == "" || event.ActorReference == "" || event.ActorKind == "" {
			return ErrInvalidUpdate
		}
		if !service.OperationReady(ctx, providerreadiness.OperationConnect) {
			return ErrProviderUnavailable
		}
	default:
		return ErrInvalidUpdate
	}
	chatID := strings.TrimSpace(event.SubjectReference)
	parsedChatID, err := strconv.ParseInt(chatID, 10, 64)
	if err != nil || parsedChatID == 0 {
		return ErrInvalidUpdate
	}
	// Re-verify administrator authority right before saving the connection,
	// so a sender demoted after webhook delivery cannot claim the chat.
	admin, err := botingress.VerifyDestinationAdmin(ctx, botingress.DestinationAdminCheckRequest{
		Provider:         event.Provider,
		ProviderEventID:  event.ProviderEventID,
		SubjectReference: chatID,
		ParentReference:  event.ParentReference,
		ActorReference:   event.ActorReference,
		ActorKind:        event.ActorKind,
	}, service)
	if err != nil {
		if errors.Is(err, botingress.ErrNotDestinationAdmin) || errors.Is(err, ErrNotChatAdmin) {
			service.replyToGroupConnectionFailure(ctx, botingress.NormalizedEvent{
				SubjectReference: chatID, ParentReference: event.ParentReference,
			}, replyOnlyAdminsCanConnect)
			return ErrNotChatAdmin
		}
		return err
	}

	bot, err := service.api.GetMe(ctx)
	if err != nil || bot.ID == 0 {
		return ErrProviderUnavailable
	}
	chat, err := service.api.GetChat(ctx, chatID)
	if err != nil {
		return ErrProviderUnavailable
	}
	chat.Type = strings.ToLower(strings.TrimSpace(chat.Type))
	if chat.ID != parsedChatID || chat.Type != event.ParentReference {
		return ErrChatIdentityMismatch
	}
	if chat.Type != "channel" && chat.Type != "group" && chat.Type != "supergroup" {
		return ErrUnsupportedChat
	}
	member, err := service.api.GetChatMember(ctx, chatID, bot.ID)
	if err != nil {
		return ErrProviderUnavailable
	}
	if err := verifyDestinationPermissions(chat, member); err != nil {
		return err
	}

	installedAt := event.OccurredAt.UTC()
	now := service.now().UTC()
	if installedAt.IsZero() || installedAt.After(now) {
		installedAt = now
	}
	installedAt = service.coverageStart(ctx, chatID, chat.Type, installedAt)
	return service.saveConnection(ctx, event.WorkspaceID, chat, admin, installedAt, now)
}

// migrateChat updates an active group connection when Telegram upgrades the
// group to a supergroup with a new chat ID, keeping the workspace's ownership
// intact so the upgraded chat cannot be claimed elsewhere.
//
//nolint:gocyclo // Migration identity, bot permission check, and atomic table updates form one boundary.
func (service *Service) migrateChat(ctx context.Context, event models.BotIngressEvent) error {
	if event.WorkspaceID == "" || event.SocialAccountID == "" {
		return ErrInvalidUpdate
	}
	oldChatID := strings.TrimSpace(event.SubjectReference)
	newChatID := strings.TrimSpace(event.ParentReference)
	parsedOld, oldErr := strconv.ParseInt(oldChatID, 10, 64)
	parsedNew, newErr := strconv.ParseInt(newChatID, 10, 64)
	if oldErr != nil || newErr != nil || parsedOld == 0 || parsedNew == 0 || parsedOld == parsedNew {
		return ErrInvalidUpdate
	}
	bot, err := service.api.GetMe(ctx)
	if err != nil || bot.ID == 0 {
		return ErrProviderUnavailable
	}
	chat, err := service.api.GetChat(ctx, newChatID)
	if err != nil {
		return ErrProviderUnavailable
	}
	chat.Type = strings.ToLower(strings.TrimSpace(chat.Type))
	if chat.ID != parsedNew || chat.Type != "supergroup" {
		return ErrChatIdentityMismatch
	}
	member, err := service.api.GetChatMember(ctx, newChatID, bot.ID)
	if err != nil {
		return ErrProviderUnavailable
	}
	if err := verifyDestinationPermissions(chat, member); err != nil {
		return err
	}
	now := service.now().UTC()
	return service.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		var existing models.TelegramConnection
		err := tx.NewSelect().Model(&existing).
			Where("social_account_id = ? AND workspace_id = ? AND chat_id = ? AND chat_type = 'group'", event.SocialAccountID, event.WorkspaceID, oldChatID).
			Scan(txCtx)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return ErrPersistenceFailed
		}
		var conflict models.TelegramConnection
		if err := tx.NewSelect().Model(&conflict).Where("chat_id = ?", newChatID).Scan(txCtx); err == nil {
			if conflict.WorkspaceID != event.WorkspaceID {
				return ErrChatAlreadyConnected
			}
			return nil
		} else if !errors.Is(err, sql.ErrNoRows) {
			return ErrPersistenceFailed
		}

		var account models.SocialAccount
		if err := tx.NewSelect().Model(&account).
			Where("id = ? AND workspace_id = ? AND account_id = ? AND is_active = ?", event.SocialAccountID, event.WorkspaceID, oldChatID, true).
			Scan(txCtx); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return nil
			}
			return ErrPersistenceFailed
		}
		capability := map[string]string{}
		_ = json.Unmarshal([]byte(account.CapabilityState), &capability)
		capability["chat_type"] = "supergroup"
		capability["permissions_verified_at"] = now.Format(time.RFC3339)
		encoded, err := json.Marshal(capability)
		if err != nil {
			return ErrPersistenceFailed
		}
		if _, err := tx.NewUpdate().Model((*models.SocialAccount)(nil)).
			Set("account_id = ?", newChatID).
			Set("capability_state_json = ?", string(encoded)).
			Set("capability_checked_at = ?", now).
			Where("id = ? AND workspace_id = ? AND is_active = ?", account.ID, event.WorkspaceID, true).
			Exec(txCtx); err != nil {
			return ErrPersistenceFailed
		}
		if _, err := tx.NewUpdate().Model((*models.TelegramConnection)(nil)).
			Set("chat_id = ?", newChatID).
			Set("chat_type = 'supergroup'").
			Set("permissions_verified_at = ?", now).
			Where("social_account_id = ? AND workspace_id = ? AND chat_id = ?", account.ID, event.WorkspaceID, oldChatID).
			Exec(txCtx); err != nil {
			return ErrPersistenceFailed
		}
		var installation models.TelegramChatInstallation
		if err := tx.NewSelect().Model(&installation).Where("chat_id = ?", oldChatID).Scan(txCtx); err == nil {
			migrated := &models.TelegramChatInstallation{
				ChatID:           newChatID,
				ChatType:         "supergroup",
				MembershipStatus: installation.MembershipStatus,
				InstalledAt:      installation.InstalledAt,
				UpdatedAt:        now,
			}
			if _, err := tx.NewInsert().Model(migrated).
				On("CONFLICT (chat_id) DO UPDATE").
				Set("chat_type = EXCLUDED.chat_type").
				Set("membership_status = EXCLUDED.membership_status").
				Set("installed_at = EXCLUDED.installed_at").
				Set("updated_at = EXCLUDED.updated_at").Exec(txCtx); err != nil {
				return ErrPersistenceFailed
			}
		}
		return nil
	})
}

//nolint:gocyclo // Membership transition validation and bounded persistence stay at one provider boundary.
func (service *Service) recordMembership(ctx context.Context, event models.BotIngressEvent) error {
	chatID := strings.TrimSpace(event.SubjectReference)
	parsedChatID, err := strconv.ParseInt(chatID, 10, 64)
	parts := strings.Split(event.ParentReference, ":")
	if err != nil || parsedChatID == 0 || len(parts) != 2 || !validMembershipStatus(parts[1]) {
		return ErrInvalidUpdate
	}
	chat, err := service.api.GetChat(ctx, chatID)
	if err != nil {
		return ErrProviderUnavailable
	}
	chat.Type = strings.ToLower(strings.TrimSpace(chat.Type))
	if chat.ID != parsedChatID || chat.Type != parts[0] {
		return ErrChatIdentityMismatch
	}
	now := service.now().UTC()
	occurredAt := event.OccurredAt.UTC()
	if occurredAt.IsZero() || occurredAt.After(now) {
		occurredAt = now
	}
	var existing models.TelegramChatInstallation
	loadErr := service.db.NewSelect().Model(&existing).Where("chat_id = ?", chatID).Scan(ctx)
	if loadErr != nil && !errors.Is(loadErr, sql.ErrNoRows) {
		return ErrPersistenceFailed
	}
	installedAt := existing.InstalledAt
	if membershipInstalled(parts[1]) && (errors.Is(loadErr, sql.ErrNoRows) || !membershipInstalled(existing.MembershipStatus)) {
		installedAt = occurredAt
	}
	row := &models.TelegramChatInstallation{
		ChatID: chatID, ChatType: chat.Type, MembershipStatus: parts[1],
		InstalledAt: installedAt, UpdatedAt: now,
	}
	if _, err := service.db.NewInsert().Model(row).
		On("CONFLICT (chat_id) DO UPDATE").
		Set("chat_type = EXCLUDED.chat_type").
		Set("membership_status = EXCLUDED.membership_status").
		Set("installed_at = EXCLUDED.installed_at").
		Set("updated_at = EXCLUDED.updated_at").Exec(ctx); err != nil {
		return ErrPersistenceFailed
	}
	if membershipInstalled(parts[1]) && !installedAt.IsZero() {
		if _, err := service.db.NewUpdate().Model((*models.TelegramConnection)(nil)).
			Set("installed_at = ?", installedAt).
			Set("coverage_started_at = ?", installedAt).
			Where("chat_id = ? AND coverage_started_at > ?", chatID, installedAt).Exec(ctx); err != nil {
			return ErrPersistenceFailed
		}
	}
	return nil
}

func membershipInstalled(status string) bool {
	return status != "" && status != "left" && status != "kicked"
}

func (service *Service) coverageStart(ctx context.Context, chatID, chatType string, fallback time.Time) time.Time {
	var installation models.TelegramChatInstallation
	if err := service.db.NewSelect().Model(&installation).
		Where("chat_id = ? AND chat_type = ?", chatID, chatType).Scan(ctx); err != nil {
		return fallback
	}
	if !membershipInstalled(installation.MembershipStatus) || installation.InstalledAt.IsZero() || installation.InstalledAt.After(fallback) {
		return fallback
	}
	return installation.InstalledAt.UTC()
}

func verifyDestinationPermissions(chat Chat, member ChatMember) error {
	status := strings.ToLower(strings.TrimSpace(member.Status))
	switch chat.Type {
	case "channel":
		if status != "administrator" && status != "creator" {
			return ErrBotNotMember
		}
		if status != "creator" && !member.CanPostMessages {
			return ErrInsufficientPermissions
		}
	case "group", "supergroup":
		switch status {
		case "creator", "administrator":
			return nil
		case "member":
			if chat.Permissions.CanSendMessages {
				return nil
			}
			return ErrInsufficientPermissions
		case "restricted":
			if member.IsMember && member.CanSendMessages {
				return nil
			}
			return ErrInsufficientPermissions
		default:
			return ErrBotNotMember
		}
	default:
		return ErrUnsupportedChat
	}
	return nil
}

func ensureConnectionOwnership(ctx context.Context, tx bun.Tx, workspaceID, chatID string) error {
	var owner struct {
		SocialAccountID string `bun:"social_account_id"`
		WorkspaceID     string `bun:"workspace_id"`
		IsActive        bool   `bun:"is_active"`
	}
	err := tx.NewSelect().
		TableExpr("telegram_connections AS tc").
		Column("tc.social_account_id", "tc.workspace_id", "sa.is_active").
		Join("JOIN social_accounts AS sa ON sa.id = tc.social_account_id").
		Where("tc.chat_id = ?", chatID).
		Scan(ctx, &owner)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return ErrPersistenceFailed
	}
	if owner.WorkspaceID == workspaceID {
		return nil
	}
	if owner.IsActive {
		return ErrChatAlreadyConnected
	}
	// Release an inactive connection left after another workspace
	// disconnected so a verified chat administrator can connect it.
	if _, err := tx.NewDelete().Model((*models.TelegramConnection)(nil)).
		Where("social_account_id = ? AND chat_id = ?", owner.SocialAccountID, chatID).Exec(ctx); err != nil {
		return ErrPersistenceFailed
	}
	return nil
}

func (service *Service) saveConnection(
	ctx context.Context,
	workspaceID string,
	chat Chat,
	admin botingress.VerifiedDestinationAdmin,
	installedAt, now time.Time,
) error {
	chatID := strconv.FormatInt(chat.ID, 10)
	if !admin.Valid() || admin.Provider() != "telegram" || admin.SubjectReference() != chatID {
		return ErrNotChatAdmin
	}
	return service.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		if err := ensureConnectionOwnership(txCtx, tx, workspaceID, chatID); err != nil {
			return err
		}

		account, exists, err := service.telegramAccount(txCtx, tx, workspaceID, chatID)
		if err != nil {
			return ErrPersistenceFailed
		}
		capability, err := json.Marshal(map[string]string{
			"connection_mode":              "bot",
			"chat_type":                    chat.Type,
			"connected_by_actor":           admin.ActorReference(),
			"connected_by_kind":            admin.ActorKind(),
			"content_coverage":             CoverageSinceInstallation,
			"content_coverage_started_at":  installedAt.Format(time.RFC3339),
			"group_conversation_analytics": "disabled",
			"permissions_verified_at":      now.Format(time.RFC3339),
		})
		if err != nil {
			return ErrPersistenceFailed
		}
		name := strings.TrimSpace(chat.Title)
		if name == "" {
			name = strings.TrimPrefix(strings.TrimSpace(chat.Username), "@")
		}
		if !exists {
			slug, err := service.availableSlug(txCtx, tx, workspaceID, name, chatID)
			if err != nil {
				return ErrPersistenceFailed
			}
			account = models.SocialAccount{
				ID: uuid.NewString(), WorkspaceID: workspaceID,
				Slug:     slug,
				Platform: "telegram", AccountID: chatID, AccountUsername: name,
				AccessTokenEnc: []byte{}, CapabilityState: string(capability),
				CapabilityCheckedAt: now, IsActive: true, CreatedAt: now,
			}
			if _, err := tx.NewInsert().Model(&account).Exec(txCtx); err != nil {
				return ErrPersistenceFailed
			}
		} else {
			account.AccountUsername = name
			account.CapabilityState = string(capability)
			account.CapabilityCheckedAt = now
			account.IsActive = true
			account.ErrorMessage = ""
			if _, err := tx.NewUpdate().Model(&account).
				Column("account_username", "capability_state_json", "capability_checked_at", "is_active", "error_message").
				WherePK().Exec(txCtx); err != nil {
				return ErrPersistenceFailed
			}
		}

		connection := &models.TelegramConnection{
			SocialAccountID: account.ID, WorkspaceID: workspaceID, ChatID: chatID, ChatType: chat.Type,
			ConnectedByActor: admin.ActorReference(), ConnectedByKind: admin.ActorKind(),
			InstalledAt: installedAt, CoverageStartedAt: installedAt,
			CoverageKind: CoverageSinceInstallation, PermissionsVerifiedAt: now, CreatedAt: now,
		}
		if _, err := tx.NewInsert().Model(connection).
			On("CONFLICT (social_account_id) DO UPDATE").
			Set("workspace_id = EXCLUDED.workspace_id").Set("chat_id = EXCLUDED.chat_id").
			Set("chat_type = EXCLUDED.chat_type").
			Set("connected_by_actor = EXCLUDED.connected_by_actor").
			Set("connected_by_kind = EXCLUDED.connected_by_kind").
			Set("installed_at = EXCLUDED.installed_at").
			Set("coverage_started_at = EXCLUDED.coverage_started_at").
			Set("coverage_kind = EXCLUDED.coverage_kind").
			Set("permissions_verified_at = EXCLUDED.permissions_verified_at").Exec(txCtx); err != nil {
			return ErrPersistenceFailed
		}
		return nil
	})
}

func (service *Service) telegramAccount(ctx context.Context, db bun.IDB, workspaceID, chatID string) (models.SocialAccount, bool, error) {
	var account models.SocialAccount
	err := db.NewSelect().Model(&account).
		Where("workspace_id = ? AND platform = ? AND account_id = ?", workspaceID, "telegram", chatID).
		Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return models.SocialAccount{}, false, nil
	}
	return account, err == nil, err
}

func (service *Service) availableSlug(ctx context.Context, db bun.IDB, workspaceID, name, chatID string) (string, error) {
	base := strings.Trim(slugUnsafe.ReplaceAllString(strings.ToLower("telegram-"+name), "-"), "-")
	if base == "telegram" || base == "" {
		base = "telegram-" + strings.TrimLeft(chatID, "-")
	}
	if len(base) > 55 {
		base = strings.Trim(base[:55], "-")
	}
	for suffix := 1; ; suffix++ {
		candidate := base
		if suffix > 1 {
			candidate = fmt.Sprintf("%s-%d", base, suffix)
		}
		count, err := db.NewSelect().Model((*models.SocialAccount)(nil)).
			Where("workspace_id = ? AND slug = ? AND is_active = ?", workspaceID, candidate, true).Count(ctx)
		if err != nil {
			return "", err
		}
		if count == 0 {
			return candidate, nil
		}
	}
}
