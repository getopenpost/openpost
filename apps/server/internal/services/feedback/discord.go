package feedback

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"mime/multipart"
	"net/http"
	"strings"

	"github.com/openpost/backend/internal/discordwebhook"
)

type DiscordDestination struct {
	webhookURL string
	client     *http.Client
}

type discordWebhookPayload struct {
	Username        string          `json:"username,omitempty"`
	AllowedMentions discordMentions `json:"allowed_mentions"`
	Embeds          []discordEmbed  `json:"embeds"`
}

// An empty list lets nothing in a report ping the channel.
type discordMentions struct {
	Parse []string `json:"parse"`
}

type discordEmbed struct {
	Title       string              `json:"title"`
	Description string              `json:"description"`
	Fields      []discordEmbedField `json:"fields,omitempty"`
}

type discordEmbedField struct {
	Name   string `json:"name"`
	Value  string `json:"value"`
	Inline bool   `json:"inline,omitempty"`
}

func (d *DiscordDestination) Deliver(ctx context.Context, report Report) error {
	category := strings.ToUpper(report.Category[:1]) + report.Category[1:]
	title := category + " report"
	if report.hosted {
		title = "Cloud message for Rodrigo · " + category
	}
	payload := discordWebhookPayload{
		Username:        "OpenPost feedback",
		AllowedMentions: discordMentions{Parse: []string{}},
		Embeds: []discordEmbed{{
			Title:       title,
			Description: report.Message,
			Fields: append(senderFields(report),
				discordEmbedField{Name: "OpenPost version", Value: report.AppVersion, Inline: true},
				discordEmbedField{Name: "Received", Value: report.CreatedAt, Inline: true},
			),
		}},
	}
	if report.Diagnostics != nil {
		summary, _ := json.Marshal(report.Diagnostics)
		value := string(summary)
		if len(value) > 1000 {
			value = value[:1000] + "…"
		}
		payload.Embeds[0].Fields = append(payload.Embeds[0].Fields, discordEmbedField{
			Name:  "Approved diagnostics",
			Value: "```json\n" + value + "\n```",
		})
	}
	payloadJSON, err := json.Marshal(payload)
	if err != nil {
		return errors.New("failed to encode feedback destination payload")
	}

	if report.Screenshot == nil {
		return discordwebhook.SendBody(ctx, d.client, d.webhookURL, bytes.NewReader(payloadJSON), "application/json")
	}

	screenshot, err := base64.StdEncoding.DecodeString(report.Screenshot.Data)
	if err != nil {
		return errors.New("invalid feedback screenshot")
	}
	var multipartBody bytes.Buffer
	writer := multipart.NewWriter(&multipartBody)
	if err := writer.WriteField("payload_json", string(payloadJSON)); err != nil {
		return errors.New("failed to encode feedback destination payload")
	}
	extension := "png"
	if report.Screenshot.MIMEType == "image/jpeg" {
		extension = "jpg"
	}
	part, err := writer.CreateFormFile("files[0]", "openpost-feedback."+extension)
	if err != nil {
		return errors.New("failed to encode feedback screenshot")
	}
	if _, err := part.Write(screenshot); err != nil {
		return errors.New("failed to encode feedback screenshot")
	}
	if err := writer.Close(); err != nil {
		return errors.New("failed to finish feedback payload")
	}
	// Multipart uploads keep their own body shape; the POST, bounded drain,
	// and status check still go through the shared sender.
	return discordwebhook.SendBody(ctx, d.client, d.webhookURL, &multipartBody, writer.FormDataContentType())
}

// senderFields says who wrote the report. Reports relayed from self-hosted
// installations never name anyone.
func senderFields(report Report) []discordEmbedField {
	if report.UserID == "" {
		return []discordEmbedField{{Name: "Source", Value: "Self-hosted", Inline: true}}
	}
	if report.sender.email == "" {
		// The account was deleted before delivery.
		return []discordEmbedField{{Name: "User", Value: report.UserID, Inline: true}}
	}
	var fields []discordEmbedField
	for _, field := range []discordEmbedField{
		{Name: "From", Value: discordwebhook.PlainText(report.sender.name), Inline: true},
		{Name: "Email", Value: discordwebhook.CodeText(report.sender.email), Inline: true},
		{Name: "Workspace", Value: discordwebhook.PlainText(report.sender.workspace), Inline: true},
	} {
		// Discord rejects a field without a value.
		if field.Value != "" {
			fields = append(fields, field)
		}
	}
	return fields
}
