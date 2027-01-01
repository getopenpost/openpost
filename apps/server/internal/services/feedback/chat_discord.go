package feedback

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/openpost/backend/internal/bounded"
	"github.com/openpost/backend/internal/discordwebhook"
)

// ChatDiscord uses one bot in a staff-only text channel. Each conversation
// starts on a message whose ID is also the ID of its public thread.
type ChatDiscord struct {
	token, channelID, founderID string
	client                      *http.Client
}

type ChatReply struct {
	ID, Text  string
	CreatedAt time.Time
}

func NewChatDiscord(token, channelID, founderID string) *ChatDiscord {
	client := discordwebhook.NewClient()
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &ChatDiscord{token: token, channelID: channelID, founderID: founderID, client: client}
}

var (
	errInvalidChatResponse = errors.New("invalid Discord chat response")
	errThreadExists        = errors.New("a Discord thread already exists")
)

func validSnowflake(id string) bool {
	n, err := strconv.ParseUint(id, 10, 64)
	return err == nil && n > 0 && id[0] != '0'
}

func (d *ChatDiscord) request(ctx context.Context, method, path string, payload any, shot *Screenshot, result any) error {
	var body io.Reader
	var contentType string
	if payload != nil {
		var err error
		body, contentType, err = discordRequestBody(payload, shot)
		if err != nil {
			return err
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, "https://discord.com/api/v10/channels/"+path, body)
	if err != nil {
		return errors.New("invalid Discord chat request")
	}
	req.Header.Set("Authorization", "Bot "+d.token)
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	res, err := d.client.Do(req)
	if err != nil {
		return errors.New("cannot reach Discord chat")
	}
	defer res.Body.Close()
	return decodeChatResponse(res, result)
}

func decodeChatResponse(res *http.Response, result any) error {
	const maxResponse = 4 << 20
	data, err := bounded.Prefix(res.Body, maxResponse+1)
	if err != nil || len(data) > maxResponse {
		return errInvalidChatResponse
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		var failure struct{ Code int }
		if res.StatusCode == http.StatusBadRequest && json.Unmarshal(data, &failure) == nil && failure.Code == 160004 {
			return errThreadExists
		}
		return fmt.Errorf("unexpected Discord chat status HTTP %d", res.StatusCode)
	}
	if result == nil && res.StatusCode == http.StatusNoContent {
		return nil
	}
	if json.Unmarshal(data, result) != nil {
		return errInvalidChatResponse
	}
	return nil
}

func (d *ChatDiscord) Start(ctx context.Context, key, name string) (string, error) {
	return d.post(ctx, d.channelID, key, "OpenPost · "+discordwebhook.PlainText(name), nil, nil)
}

func (d *ChatDiscord) Thread(ctx context.Context, starterID, name string) error {
	if !validSnowflake(d.channelID) || !validSnowflake(starterID) || !validSnowflake(d.founderID) {
		return errors.New("invalid Discord channel or starter")
	}
	var thread struct {
		ID       string
		ParentID string `json:"parent_id"`
		Type     int
	}
	path := d.channelID + "/messages/" + starterID + "/threads"
	err := d.request(ctx, http.MethodPost, path, map[string]string{"name": name}, nil, &thread)
	if errors.Is(err, errThreadExists) {
		// The previous attempt may have succeeded before its response was lost.
		err = d.request(ctx, http.MethodGet, starterID, nil, nil, &thread)
	}
	if err != nil {
		return err
	}
	if thread.ID != starterID || thread.ParentID != d.channelID || thread.Type != 11 {
		return errInvalidChatResponse
	}
	// Include the founder so each new thread appears in their Discord sidebar.
	return d.request(ctx, http.MethodPut, starterID+"/thread-members/"+d.founderID, nil, nil, nil)
}

type signupProfile struct {
	name, username, email string
	createdAt             time.Time
}

func (p signupProfile) person() sender {
	person := sender{name: p.name, email: p.email}
	if chatName(person) == "" {
		person.name = p.username
	}
	return person
}

func (p signupProfile) notification(userID string, cfg Config) string {
	name := chatName(p.person())
	header := "**New Cloud signup**"
	if name != "" {
		header += " · " + discordwebhook.PlainText(name)
	}
	details := discordwebhook.CodeText(p.email)
	if handle := chatName(sender{name: p.username, email: p.email}); handle != "" && !strings.EqualFold(handle, name) {
		details += " · " + discordwebhook.CodeText("@"+handle)
	}
	joined := fmt.Sprintf("Joined <t:%d:f>", p.createdAt.Unix())
	if cfg.OwnerInbox && strings.HasPrefix(cfg.PublicURL, "https://") {
		customer := strings.TrimRight(cfg.PublicURL, "/") + "/settings?tab=owner&section=customers&user=" + url.QueryEscape(userID)
		joined += " · [View customer](" + customer + ")"
	}
	return header + "\n" + details + "\n" + joined
}

func chatName(person sender) string {
	name := strings.Join(strings.Fields(person.name), " ")
	if strings.EqualFold(name, person.email) || strings.Contains(name, "@") {
		return ""
	}
	return name
}

func chatTopic(id int64, person sender) string {
	name := []rune(chatName(person))
	if len(name) == 0 {
		return fmt.Sprintf("Conversation %d", id)
	}
	return fmt.Sprintf("%s · %d", string(name[:min(32, len(name))]), id)
}

func (d *ChatDiscord) Send(ctx context.Context, threadID, key string, report Report) (string, error) {
	embed := discordEmbed{Title: "OpenPost · " + report.Category, Description: report.Message}
	name := chatName(report.sender)
	for _, field := range []discordEmbedField{
		{Name: "From", Value: discordwebhook.PlainText(name), Inline: true},
		{Name: "Workspace", Value: discordwebhook.PlainText(report.sender.workspace), Inline: true},
		{Name: "OpenPost version", Value: report.AppVersion, Inline: true},
	} {
		if field.Value != "" {
			embed.Fields = append(embed.Fields, field)
		}
	}
	embed.Fields = withDiagnostics(embed.Fields, report.Diagnostics)
	return d.post(ctx, threadID, key, "", []discordEmbed{embed}, report.Screenshot)
}

func (d *ChatDiscord) post(ctx context.Context, channelID, key, content string, embeds []discordEmbed, shot *Screenshot) (string, error) {
	if !validSnowflake(channelID) || len(key) == 0 || len(key) > 25 {
		return "", errors.New("invalid Discord channel or nonce")
	}
	payload := struct {
		Content         string          `json:"content,omitempty"`
		Embeds          []discordEmbed  `json:"embeds,omitempty"`
		AllowedMentions discordMentions `json:"allowed_mentions"`
		Nonce           string          `json:"nonce"`
		EnforceNonce    bool            `json:"enforce_nonce"`
	}{content, embeds, discordMentions{Parse: []string{}}, key, true}
	var message struct {
		ID        string
		ChannelID string `json:"channel_id"`
	}
	if err := d.request(ctx, http.MethodPost, channelID+"/messages", payload, shot, &message); err != nil {
		return "", err
	}
	if message.ChannelID != channelID || !validSnowflake(message.ID) {
		return "", errInvalidChatResponse
	}
	return message.ID, nil
}

type discordChatMessage struct {
	ID        uint64 `json:"id,string"`
	ChannelID string `json:"channel_id"`
	WebhookID string `json:"webhook_id"`
	Type      int
	Content   string
	Timestamp time.Time
	Author    struct {
		ID     string
		Bot    bool
		System bool
	}
}

func (msg discordChatMessage) isReplyFrom(founderID string) bool {
	return msg.Author.ID == founderID && !msg.Author.Bot && !msg.Author.System && msg.WebhookID == "" &&
		(msg.Type == 0 || msg.Type == 19) && strings.TrimSpace(msg.Content) != ""
}

func (d *ChatDiscord) Replies(ctx context.Context, threadID, after string) ([]ChatReply, string, error) {
	if after == "" {
		after = threadID
	}
	if !validSnowflake(threadID) || !validSnowflake(after) || !validSnowflake(d.founderID) {
		return nil, after, errors.New("invalid Discord conversation or founder")
	}
	var page []discordChatMessage
	if err := d.request(ctx, http.MethodGet, threadID+"/messages?after="+after+"&limit=100", nil, nil, &page); err != nil {
		return nil, after, err
	}
	// Discord returns an after-page newest first. Process the entire page,
	// including ignored messages, before moving the high-water mark.
	slices.SortFunc(page, func(a, b discordChatMessage) int { return cmp.Compare(a.ID, b.ID) })
	cursor, _ := strconv.ParseUint(after, 10, 64)
	var replies []ChatReply
	for _, msg := range page {
		if msg.ChannelID != threadID || msg.ID == 0 {
			return nil, after, errInvalidChatResponse
		}
		if msg.ID <= cursor {
			continue
		}
		cursor = msg.ID
		if !msg.isReplyFrom(d.founderID) {
			continue
		}
		if msg.Timestamp.IsZero() {
			return nil, after, errInvalidChatResponse
		}
		replies = append(replies, ChatReply{ID: strconv.FormatUint(msg.ID, 10), Text: msg.Content, CreatedAt: msg.Timestamp})
	}
	return replies, strconv.FormatUint(cursor, 10), nil
}
