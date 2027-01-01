package telegram

import (
	"encoding/json"
	"strconv"
	"strings"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/botingress"
)

const (
	ActorKindUser           = "user"
	ActorKindAnonymousAdmin = "anonymous_admin"
	ActorKindChannelPost    = "channel_post"
)

type update struct {
	UpdateID             int64                `json:"update_id"`
	Message              *message             `json:"message"`
	EditedMessage        *message             `json:"edited_message"`
	ChannelPost          *message             `json:"channel_post"`
	EditedChannelPost    *message             `json:"edited_channel_post"`
	MyChatMember         *membershipUpdate    `json:"my_chat_member"`
	MessageReactionCount *reactionCountUpdate `json:"message_reaction_count"`
}

type chatReference struct {
	ID   int64  `json:"id"`
	Type string `json:"type"`
}

type userReference struct {
	ID    int64 `json:"id"`
	IsBot bool  `json:"is_bot"`
}

type membershipUpdate struct {
	Date          int64         `json:"date"`
	Chat          chatReference `json:"chat"`
	NewChatMember struct {
		Status string `json:"status"`
	} `json:"new_chat_member"`
}

type message struct {
	MessageID          int64           `json:"message_id"`
	Date               int64           `json:"date"`
	EditDate           int64           `json:"edit_date"`
	From               *userReference  `json:"from"`
	SenderChat         *chatReference  `json:"sender_chat"`
	IsAutomaticForward bool            `json:"is_automatic_forward"`
	ForwardOrigin      json.RawMessage `json:"forward_origin"`
	ForwardDate        int64           `json:"forward_date"`
	ForwardFrom        json.RawMessage `json:"forward_from"`
	ForwardFromChat    json.RawMessage `json:"forward_from_chat"`
	ForwardSenderName  string          `json:"forward_sender_name"`
	MigrateToChatID    int64           `json:"migrate_to_chat_id"`
	MigrateFromChatID  int64           `json:"migrate_from_chat_id"`
	Text               string          `json:"text"`
	Caption            string          `json:"caption"`
	Chat               chatReference   `json:"chat"`
	Photo              []struct{}      `json:"photo"`
	Video              *struct{}       `json:"video"`
}

type reactionCountUpdate struct {
	Chat      chatReference `json:"chat"`
	MessageID int64         `json:"message_id"`
	Date      int64         `json:"date"`
	Reactions []struct {
		TotalCount int64 `json:"total_count"`
	} `json:"reactions"`
}

type UpdateNormalizer struct {
	botUsername string
}

func NewUpdateNormalizer(botUsername string) *UpdateNormalizer {
	return &UpdateNormalizer{botUsername: strings.TrimPrefix(strings.ToLower(strings.TrimSpace(botUsername)), "@")}
}

//nolint:gocyclo // Update-shape exclusivity, sender attribution, and chat-type checks form one authentication-adjacent parser boundary.
func (normalizer *UpdateNormalizer) Normalize(body []byte) (botingress.NormalizedEvent, error) {
	var incoming update
	if err := json.Unmarshal(body, &incoming); err != nil || incoming.UpdateID <= 0 {
		return botingress.NormalizedEvent{}, ErrInvalidUpdate
	}
	shapes := 0
	for _, present := range []bool{
		incoming.Message != nil,
		incoming.EditedMessage != nil,
		incoming.ChannelPost != nil,
		incoming.EditedChannelPost != nil,
		incoming.MyChatMember != nil,
		incoming.MessageReactionCount != nil,
	} {
		if present {
			shapes++
		}
	}
	if shapes != 1 {
		return botingress.NormalizedEvent{}, ErrInvalidUpdate
	}
	// Edited messages and edited channel posts never connect a chat or emit
	// observation events.
	if incoming.EditedMessage != nil || incoming.EditedChannelPost != nil {
		return botingress.NormalizedEvent{}, ErrInvalidUpdate
	}
	if incoming.MyChatMember != nil {
		return normalizeMembershipUpdate(incoming.UpdateID, incoming.MyChatMember)
	}
	if incoming.MessageReactionCount != nil {
		return normalizeReactionCount(incoming.UpdateID, incoming.MessageReactionCount)
	}

	isChannelPost := incoming.ChannelPost != nil
	item := incoming.Message
	if isChannelPost {
		item = incoming.ChannelPost
	}
	if item == nil || item.Chat.ID == 0 || item.MessageID <= 0 {
		return botingress.NormalizedEvent{}, ErrInvalidUpdate
	}
	chatType := strings.ToLower(strings.TrimSpace(item.Chat.Type))
	if isChannelPost && chatType != "channel" {
		return botingress.NormalizedEvent{}, ErrInvalidUpdate
	}
	if !isChannelPost && chatType != "group" && chatType != "supergroup" {
		return botingress.NormalizedEvent{}, ErrUnsupportedChat
	}
	if !isChannelPost && chatType == "group" && item.MigrateToChatID != 0 {
		if item.MigrateToChatID == item.Chat.ID {
			return botingress.NormalizedEvent{}, ErrInvalidUpdate
		}
		return botingress.NormalizedEvent{
			ProviderEventID:  strconv.FormatInt(incoming.UpdateID, 10),
			Kind:             "telegram.chat_migrated",
			SubjectReference: strconv.FormatInt(item.Chat.ID, 10),
			ParentReference:  strconv.FormatInt(item.MigrateToChatID, 10),
			OccurredAt:       telegramUpdateTime(item.Date),
		}, nil
	}
	if credential, ok := normalizer.connectionCredential(item.Text); ok {
		if item.EditDate != 0 || item.MigrateToChatID != 0 || item.MigrateFromChatID != 0 || isForwardedMessage(item) {
			return botingress.NormalizedEvent{}, ErrInvalidUpdate
		}
		actorRef, actorKind, err := connectionActor(isChannelPost, item, chatType)
		if err != nil {
			return botingress.NormalizedEvent{}, err
		}
		return botingress.NormalizedEvent{
			ProviderEventID:      strconv.FormatInt(incoming.UpdateID, 10),
			Kind:                 "telegram.connection_requested",
			SubjectReference:     strconv.FormatInt(item.Chat.ID, 10),
			ParentReference:      chatType,
			ActorReference:       actorRef,
			ActorKind:            actorKind,
			OccurredAt:           telegramUpdateTime(item.Date),
			ConnectionCredential: credential,
		}, nil
	}
	if !isChannelPost {
		// Ordinary group conversation is deliberately outside analytics and ingress.
		return botingress.NormalizedEvent{}, ErrInvalidUpdate
	}
	text := item.Text
	if text == "" {
		text = item.Caption
	}
	return botingress.NormalizedEvent{
		ProviderEventID: strconv.FormatInt(incoming.UpdateID, 10), Kind: "telegram.channel_post",
		SubjectReference: strconv.FormatInt(item.Chat.ID, 10), ParentReference: strconv.FormatInt(item.MessageID, 10),
		ContentProfile: telegramMessageProfile(item), ContentText: text, OccurredAt: telegramUpdateTime(item.Date),
	}, nil
}

// connectionActor extracts the acting sender from a Telegram connection
// command according to the Telegram Bot API Message specification
// (https://core.telegram.org/bots/api#message, checked 2026-04).
//
// In groups and supergroups:
//   - When sender_chat is present and sender_chat.id == chat.id (and not an
//     automatic forward), Telegram guarantees the sender is an anonymous
//     administrator acting on behalf of the group.
//   - Any other sender_chat (such as a linked channel or another channel) is
//     not proof of group administration and is refused.
//   - Otherwise, from must identify a non-bot user, whom
//     VerifyDestinationAdmin looks up among the group's administrators.
//
// In channels:
//   - Only channel administrators with posting rights can emit a channel_post.
//   - When sender_chat is present, sender_chat.id must match chat.id and type
//     must be channel.
func connectionActor(isChannelPost bool, item *message, chatType string) (string, string, error) {
	chatID := strconv.FormatInt(item.Chat.ID, 10)
	if isChannelPost {
		return channelConnectionActor(item, chatID)
	}
	return groupConnectionActor(item, chatID, chatType)
}

func channelConnectionActor(item *message, chatID string) (string, string, error) {
	if item.SenderChat != nil {
		senderType := strings.ToLower(strings.TrimSpace(item.SenderChat.Type))
		if item.SenderChat.ID != item.Chat.ID || (senderType != "" && senderType != "channel") {
			return "", "", ErrNotChatAdmin
		}
	}
	if item.From != nil {
		if item.From.IsBot || item.From.ID <= 0 {
			return "", "", ErrNotChatAdmin
		}
		return strconv.FormatInt(item.From.ID, 10), ActorKindUser, nil
	}
	return "channel:" + chatID, ActorKindChannelPost, nil
}

func groupConnectionActor(item *message, chatID, chatType string) (string, string, error) {
	if item.SenderChat != nil {
		senderType := strings.ToLower(strings.TrimSpace(item.SenderChat.Type))
		if item.SenderChat.ID != item.Chat.ID || (senderType != "" && senderType != chatType) {
			return "", "", ErrNotChatAdmin
		}
		return "anonymous:" + chatID, ActorKindAnonymousAdmin, nil
	}
	if item.From == nil || item.From.ID <= 0 || item.From.IsBot {
		return "", "", ErrNotChatAdmin
	}
	return strconv.FormatInt(item.From.ID, 10), ActorKindUser, nil
}

func isForwardedMessage(item *message) bool {
	return item.IsAutomaticForward ||
		item.ForwardDate != 0 ||
		strings.TrimSpace(item.ForwardSenderName) != "" ||
		hasJSONValue(item.ForwardOrigin) ||
		hasJSONValue(item.ForwardFrom) ||
		hasJSONValue(item.ForwardFromChat)
}

func hasJSONValue(raw json.RawMessage) bool {
	trimmed := strings.TrimSpace(string(raw))
	return trimmed != "" && trimmed != "null"
}

func normalizeReactionCount(updateID int64, reaction *reactionCountUpdate) (botingress.NormalizedEvent, error) {
	chatType := strings.ToLower(strings.TrimSpace(reaction.Chat.Type))
	if reaction.Chat.ID == 0 || reaction.MessageID <= 0 || chatType != "channel" || len(reaction.Reactions) > 100 {
		return botingress.NormalizedEvent{}, ErrInvalidUpdate
	}
	var total int64
	for _, count := range reaction.Reactions {
		if count.TotalCount < 0 || total > (1<<63-1)-count.TotalCount {
			return botingress.NormalizedEvent{}, ErrInvalidUpdate
		}
		total += count.TotalCount
	}
	metrics, err := json.Marshal(platform.AnalyticsValues{platform.MetricReactions: total})
	if err != nil {
		return botingress.NormalizedEvent{}, ErrInvalidUpdate
	}
	return botingress.NormalizedEvent{
		ProviderEventID: strconv.FormatInt(updateID, 10), Kind: "telegram.reaction_count",
		SubjectReference: strconv.FormatInt(reaction.Chat.ID, 10), ParentReference: strconv.FormatInt(reaction.MessageID, 10),
		MetricsJSON: string(metrics), OccurredAt: telegramUpdateTime(reaction.Date),
	}, nil
}

func telegramMessageProfile(item *message) string {
	switch {
	case len(item.Photo) > 0:
		return models.ContentProfileImagePost
	case item.Video != nil:
		return models.ContentProfileShortVideo
	default:
		return models.ContentProfileShortText
	}
}

func telegramUpdateTime(unix int64) time.Time {
	if unix > 0 {
		return time.Unix(unix, 0).UTC()
	}
	return time.Now().UTC()
}

func normalizeMembershipUpdate(updateID int64, membership *membershipUpdate) (botingress.NormalizedEvent, error) {
	chatType := strings.ToLower(strings.TrimSpace(membership.Chat.Type))
	status := strings.ToLower(strings.TrimSpace(membership.NewChatMember.Status))
	if membership.Chat.ID == 0 || (chatType != "channel" && chatType != "group" && chatType != "supergroup") || !validMembershipStatus(status) {
		return botingress.NormalizedEvent{}, ErrInvalidUpdate
	}
	return botingress.NormalizedEvent{
		ProviderEventID: strconv.FormatInt(updateID, 10), Kind: "telegram.membership_changed",
		SubjectReference: strconv.FormatInt(membership.Chat.ID, 10),
		ParentReference:  chatType + ":" + status, OccurredAt: telegramUpdateTime(membership.Date),
	}, nil
}

func validMembershipStatus(status string) bool {
	switch status {
	case "creator", "administrator", "member", "restricted", "left", "kicked":
		return true
	default:
		return false
	}
}

func (normalizer *UpdateNormalizer) connectionCredential(text string) (string, bool) {
	fields := strings.Fields(strings.TrimSpace(text))
	if len(fields) != 2 {
		return "", false
	}
	command := strings.ToLower(fields[0])
	if command != "/connect" {
		parts := strings.Split(command, "@")
		if len(parts) != 2 || parts[0] != "/connect" || normalizer.botUsername == "" || parts[1] != normalizer.botUsername {
			return "", false
		}
	}
	credential := strings.TrimSpace(fields[1])
	if !strings.HasPrefix(credential, "opbn1.") || len(credential) > 2048 {
		return "", false
	}
	return credential, true
}
