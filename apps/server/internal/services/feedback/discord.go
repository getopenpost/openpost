package feedback

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"mime/multipart"
	"net/http"
	"strings"

	"github.com/openpost/backend/internal/discordwebhook"
)

type DiscordDestination struct {
	delivery   discordwebhook.Delivery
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
	payload.Embeds[0].Fields = withDiagnostics(payload.Embeds[0].Fields, report.Diagnostics)
	body, contentType, err := discordRequestBody(payload, report.Screenshot)
	if err != nil {
		return err
	}
	return d.delivery.SendBody(ctx, d.client, d.webhookURL, body, contentType)
}

func withDiagnostics(fields []discordEmbedField, diagnostics *Diagnostics) []discordEmbedField {
	if diagnostics != nil {
		summary, _ := json.Marshal(diagnostics)
		value := string(summary)
		if len(value) > 1000 {
			value = value[:1000] + "…"
		}
		fields = append(fields, discordEmbedField{
			Name:  "Approved diagnostics",
			Value: "```json\n" + value + "\n```",
		})
	}
	return fields
}

func discordRequestBody(payload any, shot *Screenshot) (io.Reader, string, error) {
	payloadJSON, err := json.Marshal(payload)
	if err != nil {
		return nil, "", errors.New("failed to encode feedback destination payload")
	}

	if shot == nil {
		return bytes.NewReader(payloadJSON), "application/json", nil
	}

	screenshot, err := base64.StdEncoding.DecodeString(shot.Data)
	if err != nil {
		return nil, "", errors.New("invalid feedback screenshot")
	}
	var multipartBody bytes.Buffer
	writer := multipart.NewWriter(&multipartBody)
	if err := writer.WriteField("payload_json", string(payloadJSON)); err != nil {
		return nil, "", errors.New("failed to encode feedback destination payload")
	}
	extension := "png"
	if shot.MIMEType == "image/jpeg" {
		extension = "jpg"
	}
	part, err := writer.CreateFormFile("files[0]", "openpost-feedback."+extension)
	if err != nil {
		return nil, "", errors.New("failed to encode feedback screenshot")
	}
	if _, err := part.Write(screenshot); err != nil {
		return nil, "", errors.New("failed to encode feedback screenshot")
	}
	if err := writer.Close(); err != nil {
		return nil, "", errors.New("failed to finish feedback payload")
	}
	return &multipartBody, writer.FormDataContentType(), nil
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
