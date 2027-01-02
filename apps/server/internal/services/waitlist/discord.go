package waitlist

import (
	"context"
	"errors"
	"time"
)

func (s *Service) notifyDiscord(ctx context.Context, item entry) error {
	if s.webhookURL == "" {
		return errors.New("waitlist Discord webhook is not configured")
	}
	return s.delivery.Send(ctx, s.client, s.webhookURL, map[string]any{
		"username":         "OpenPost waitlist",
		"allowed_mentions": map[string]any{"parse": []string{}},
		"embeds": []map[string]any{{
			"title":       "New Hosted waitlist signup",
			"description": item.Email,
			"timestamp":   item.CreatedAt.Format(time.RFC3339),
		}},
	})
}
