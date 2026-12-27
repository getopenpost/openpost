package passwordmail

import (
	"context"
	"errors"
	"html"
	"net/mail"
	"net/url"
	"strings"
)

// SendOwnerEmail keeps personal mail separate from the configured sender used
// for account recovery. Each request has exactly one recipient.
func (s *ResendSender) SendOwnerEmail(ctx context.Context, recipient, subject, message, unsubscribeURL, key string) error {
	address, err := mail.ParseAddress(recipient)
	if err != nil || address.Address != recipient || strings.ContainsAny(subject+key, "\r\n") || strings.TrimSpace(key) == "" {
		return errors.New("invalid owner email envelope")
	}
	link, err := url.Parse(unsubscribeURL)
	if err != nil || link.Scheme != "https" || link.Hostname() == "" || link.User != nil || strings.ContainsAny(unsubscribeURL, "<> \t") {
		return errors.New("invalid owner email unsubscribe link")
	}

	const unsubscribe = "Stop check-in emails from Rodrigo"
	body := strings.ReplaceAll(html.EscapeString(message), "\n", "<br>")
	payload := map[string]any{
		"from":     "Rodrigo <rodrigo@openpo.st>",
		"reply_to": "rodrigo@openpo.st",
		"to":       []string{recipient},
		"subject":  subject,
		"text":     message + "\n\n" + unsubscribe + "\n" + unsubscribeURL,
		"html":     `<p dir="auto">` + body + `</p><p><small><a href="` + html.EscapeString(unsubscribeURL) + `">` + unsubscribe + `</a></small></p>`,
		"headers": map[string]string{
			"List-Unsubscribe":      "<" + unsubscribeURL + ">",
			"List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
		},
	}
	headers := map[string]string{"Authorization": "Bearer " + s.apiKey, "Idempotency-Key": key}
	// A rejection may echo private content or an unsubscribe token.
	if err := sendJSON(ctx, s.client, s.baseURL+"/emails", headers, payload, "Resend"); err != nil {
		return errors.New("owner email was not confirmed by Resend")
	}
	return nil
}
