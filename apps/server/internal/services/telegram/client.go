package telegram

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/openpost/backend/internal/bounded"
	"github.com/openpost/backend/internal/netguard"
	"github.com/openpost/backend/internal/platform"
)

const (
	defaultBotAPIBaseURL = "https://api.telegram.org"
	defaultBotAPITimeout = 10 * time.Minute
)

var RequiredUpdateTypes = []string{
	"message",
	"channel_post",
	"my_chat_member",
	"message_reaction_count",
}

type BotAPI interface {
	GetMe(context.Context) (User, error)
	GetChat(context.Context, string) (Chat, error)
	GetChatMember(context.Context, string, int64) (ChatMember, error)
	GetChatAdministrators(context.Context, string) ([]ChatMember, error)
	SetWebhook(context.Context, SetWebhookRequest) error
}

type MemberCountBotAPI interface {
	GetChatMemberCount(context.Context, string) (int64, error)
}

type User struct {
	ID       int64  `json:"id"`
	IsBot    bool   `json:"is_bot"`
	Username string `json:"username"`
}

type ChatPermissions struct {
	CanSendMessages bool `json:"can_send_messages"`
}

type Chat struct {
	ID          int64           `json:"id"`
	Type        string          `json:"type"`
	Title       string          `json:"title"`
	Username    string          `json:"username"`
	Permissions ChatPermissions `json:"permissions"`
}

type ChatMember struct {
	Status          string `json:"status"`
	User            *User  `json:"user,omitempty"`
	IsAnonymous     bool   `json:"is_anonymous"`
	IsMember        bool   `json:"is_member"`
	CanManageChat   bool   `json:"can_manage_chat"`
	CanPostMessages bool   `json:"can_post_messages"`
	CanSendMessages bool   `json:"can_send_messages"`
}

type SetWebhookRequest struct {
	URL            string   `json:"url"`
	SecretToken    string   `json:"secret_token"`
	AllowedUpdates []string `json:"allowed_updates"`
}

type Message struct {
	MessageID int64 `json:"message_id"`
}

type OutboundMedia struct {
	Type       string
	MimeType   string
	Filename   string
	Reader     io.Reader
	Width      int
	Height     int
	DurationMS int64
}

// videoMetadata returns the Bot API size fields of a video. Telegram shows a
// video sent without width and height in a square frame. Media without analysis
// results has no known size, so those fields are left out.
func videoMetadata(media OutboundMedia) map[string]int64 {
	metadata := map[string]int64{}
	if media.Type != "video" {
		return metadata
	}
	if media.Width > 0 && media.Height > 0 {
		metadata["width"] = int64(media.Width)
		metadata["height"] = int64(media.Height)
	}
	if media.DurationMS > 0 {
		metadata["duration"] = (media.DurationMS-1)/1000 + 1
	}
	return metadata
}

func mediaGroupItem(index int, media OutboundMedia, caption string) map[string]any {
	item := map[string]any{"type": media.Type, "media": "attach://media_" + strconv.Itoa(index)}
	if index == 0 && caption != "" {
		item["caption"] = caption
	}
	for name, value := range videoMetadata(media) {
		item[name] = value
	}
	return item
}

type OutboundRequest struct {
	Kind                string
	ChatID              string
	Text                string
	Caption             string
	DisableNotification bool
	ProtectContent      bool
	Media               []OutboundMedia
}

type PublishingBotAPI interface {
	Send(context.Context, OutboundRequest) ([]Message, error)
}

type HTTPBotAPI struct {
	token   string
	baseURL string
	client  *http.Client
}

func NewHTTPBotAPI(token string, client *http.Client) *HTTPBotAPI {
	if client == nil {
		client = netguard.NewFixedHostClient(defaultBotAPITimeout, netguard.WithNoRedirects())
	}
	return &HTTPBotAPI{token: strings.TrimSpace(token), baseURL: defaultBotAPIBaseURL, client: client}
}

func (api *HTTPBotAPI) GetMe(ctx context.Context) (User, error) {
	var user User
	if err := api.call(ctx, "getMe", struct{}{}, &user); err != nil {
		return User{}, err
	}
	return user, nil
}

func (api *HTTPBotAPI) GetChat(ctx context.Context, chatID string) (Chat, error) {
	var chat Chat
	if err := api.call(ctx, "getChat", map[string]string{"chat_id": chatID}, &chat); err != nil {
		return Chat{}, err
	}
	return chat, nil
}

func (api *HTTPBotAPI) GetChatMember(ctx context.Context, chatID string, userID int64) (ChatMember, error) {
	var member ChatMember
	if err := api.call(ctx, "getChatMember", map[string]any{"chat_id": chatID, "user_id": userID}, &member); err != nil {
		return ChatMember{}, err
	}
	return member, nil
}

func (api *HTTPBotAPI) GetChatAdministrators(ctx context.Context, chatID string) ([]ChatMember, error) {
	var admins []ChatMember
	if err := api.call(ctx, "getChatAdministrators", map[string]string{"chat_id": chatID}, &admins); err != nil {
		return nil, err
	}
	return admins, nil
}

func (api *HTTPBotAPI) GetChatMemberCount(ctx context.Context, chatID string) (int64, error) {
	var count int64
	if err := api.call(ctx, "getChatMemberCount", map[string]string{"chat_id": chatID}, &count); err != nil {
		return 0, err
	}
	return count, nil
}

func (api *HTTPBotAPI) SetWebhook(ctx context.Context, request SetWebhookRequest) error {
	return api.call(ctx, "setWebhook", request, &struct{}{})
}

func (api *HTTPBotAPI) Send(ctx context.Context, request OutboundRequest) ([]Message, error) {
	if request.Kind == "message" {
		var message Message
		err := api.call(ctx, "sendMessage", map[string]any{
			"chat_id": request.ChatID, "text": request.Text,
			"disable_notification": request.DisableNotification, "protect_content": request.ProtectContent,
		}, &message)
		if err != nil {
			return nil, err
		}
		return []Message{message}, nil
	}
	method := map[string]string{"photo": "sendPhoto", "video": "sendVideo", "document": "sendDocument", "media_group": "sendMediaGroup"}[request.Kind]
	if method == "" || len(request.Media) == 0 {
		return nil, ErrProviderUnavailable
	}
	fields := map[string]string{
		"chat_id":              request.ChatID,
		"disable_notification": strconv.FormatBool(request.DisableNotification),
		"protect_content":      strconv.FormatBool(request.ProtectContent),
	}
	if request.Kind == "media_group" {
		items := make([]map[string]any, 0, len(request.Media))
		for index, media := range request.Media {
			items = append(items, mediaGroupItem(index, media, request.Caption))
		}
		encoded, err := json.Marshal(items)
		if err != nil {
			return nil, ErrProviderUnavailable
		}
		fields["media"] = string(encoded)
	} else {
		fields[request.Kind] = "attach://media_0"
		if request.Caption != "" {
			fields["caption"] = request.Caption
		}
		for name, value := range videoMetadata(request.Media[0]) {
			fields[name] = strconv.FormatInt(value, 10)
		}
	}
	var messages []Message
	if request.Kind == "media_group" {
		if err := api.callMultipart(ctx, method, fields, request.Media, &messages); err != nil {
			return nil, err
		}
		return messages, nil
	}
	var message Message
	if err := api.callMultipart(ctx, method, fields, request.Media, &message); err != nil {
		return nil, err
	}
	return []Message{message}, nil
}

type botAPIParameters struct {
	MigrateToChatID int64 `json:"migrate_to_chat_id"`
}

type botAPIEnvelope struct {
	OK         bool             `json:"ok"`
	Result     json.RawMessage  `json:"result"`
	Parameters botAPIParameters `json:"parameters"`
}

//nolint:gocyclo // Every provider transport failure collapses into one credential-safe error boundary.
func (api *HTTPBotAPI) call(ctx context.Context, method string, input, output any) error {
	if api == nil || api.client == nil || api.token == "" || api.baseURL == "" {
		return ErrProviderUnavailable
	}
	payload, err := json.Marshal(input)
	if err != nil {
		return ErrProviderUnavailable
	}
	// Telegram's Bot API requires the instance-owned token in its provider path.
	// Request URLs and transport errors are never returned or logged by this boundary.
	endpoint := api.baseURL + "/bot" + url.PathEscape(api.token) + "/" + method
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return ErrProviderUnavailable
	}
	req.Header.Set("Content-Type", "application/json")
	response, err := api.client.Do(req)
	if err != nil {
		return ErrProviderUnavailable
	}
	defer response.Body.Close()
	body, err := bounded.Prefix(response.Body, 1<<20)
	if err != nil {
		return ErrProviderUnavailable
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		var envelope botAPIEnvelope
		if json.Unmarshal(body, &envelope) == nil && envelope.Parameters.MigrateToChatID != 0 {
			return ErrChatIdentityMismatch
		}
		return platform.NewHTTPError(response.StatusCode, response.Header, body)
	}
	var envelope botAPIEnvelope
	if err := json.Unmarshal(body, &envelope); err != nil || !envelope.OK {
		return ErrProviderUnavailable
	}
	if len(envelope.Result) == 0 || string(envelope.Result) == "true" {
		return nil
	}
	if err := json.Unmarshal(envelope.Result, output); err != nil {
		return ErrProviderUnavailable
	}
	return nil
}

//nolint:gocyclo // Streaming multipart setup and credential-safe error collapse share one transport boundary.
func (api *HTTPBotAPI) callMultipart(ctx context.Context, method string, fields map[string]string, media []OutboundMedia, output any) error {
	if api == nil || api.client == nil || api.token == "" || api.baseURL == "" {
		return ErrProviderUnavailable
	}
	reader, writer := io.Pipe()
	multipartWriter := multipart.NewWriter(writer)
	writeDone := make(chan error, 1)
	go func() {
		var writeErr error
		for name, value := range fields {
			if writeErr = multipartWriter.WriteField(name, value); writeErr != nil {
				break
			}
		}
		if writeErr == nil {
			for index, item := range media {
				filename := filepath.Base(strings.TrimSpace(item.Filename))
				if filename == "." || filename == "" {
					filename = "media-" + strconv.Itoa(index)
				}
				part, err := multipartWriter.CreateFormFile("media_"+strconv.Itoa(index), filename)
				if err != nil {
					writeErr = err
					break
				}
				if item.Reader == nil {
					writeErr = io.ErrUnexpectedEOF
					break
				}
				if _, err := io.Copy(part, item.Reader); err != nil {
					writeErr = err
					break
				}
			}
		}
		if closeErr := multipartWriter.Close(); writeErr == nil {
			writeErr = closeErr
		}
		_ = writer.CloseWithError(writeErr)
		writeDone <- writeErr
	}()

	endpoint := api.baseURL + "/bot" + url.PathEscape(api.token) + "/" + method
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, reader)
	if err != nil {
		_ = reader.Close()
		return ErrProviderUnavailable
	}
	req.Header.Set("Content-Type", multipartWriter.FormDataContentType())
	response, err := api.client.Do(req)
	if err != nil {
		_ = reader.Close()
		return ErrProviderUnavailable
	}
	defer response.Body.Close()
	if writeErr := <-writeDone; writeErr != nil {
		return ErrProviderUnavailable
	}
	body, err := bounded.Prefix(response.Body, 1<<20)
	if err != nil {
		return ErrProviderUnavailable
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		var envelope botAPIEnvelope
		if json.Unmarshal(body, &envelope) == nil && envelope.Parameters.MigrateToChatID != 0 {
			return ErrChatIdentityMismatch
		}
		return platform.NewHTTPError(response.StatusCode, response.Header, body)
	}
	var envelope botAPIEnvelope
	if err := json.Unmarshal(body, &envelope); err != nil || !envelope.OK || len(envelope.Result) == 0 {
		return ErrProviderUnavailable
	}
	if err := json.Unmarshal(envelope.Result, output); err != nil {
		return ErrProviderUnavailable
	}
	return nil
}
