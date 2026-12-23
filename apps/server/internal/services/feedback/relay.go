package feedback

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/openpost/backend/internal/config"
	"github.com/openpost/backend/internal/discordwebhook"
	"github.com/uptrace/bun"
)

// Only the public receiver address ships with self-hosted installations.
const receiverURL = "https://app.openpo.st/api/v1/feedback/ingest"

type openPostDestination struct{ client *http.Client }

// RelayReport excludes the sender, their workspace, job metadata and routing.
type RelayReport struct {
	Category    string       `json:"category" enum:"bug,idea,question"`
	Message     string       `json:"message" minLength:"1" maxLength:"4000"`
	AppVersion  string       `json:"app_version" minLength:"1" maxLength:"64"`
	Diagnostics *Diagnostics `json:"diagnostics,omitempty"`
	Screenshot  *Screenshot  `json:"screenshot,omitempty"`
}

func NewConfiguredService(db *bun.DB, cfg Config, webhook string) (*Service, error) {
	if !cfg.Enabled {
		return NewService(db, cfg, nil), nil
	}
	cfg.Recipient = strings.TrimSpace(cfg.Recipient)
	webhook = strings.TrimSpace(webhook)
	if err := config.ValidateFeedbackDestination(cfg.Hosted, cfg.Recipient, webhook); err != nil {
		return nil, err
	}
	if webhook == "" {
		cfg.Recipient = "the OpenPost team on Discord"
		return NewService(db, cfg, &openPostDestination{client: &http.Client{
			Timeout:       13 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		}}), nil
	}
	destination := &DiscordDestination{webhookURL: webhook, client: discordwebhook.NewClient()}
	return NewService(db, cfg, destination), nil
}

func (d *openPostDestination) Deliver(ctx context.Context, report Report) error {
	body, err := json.Marshal(RelayReport{
		Category: report.Category, Message: report.Message, AppVersion: report.AppVersion,
		Diagnostics: report.Diagnostics, Screenshot: report.Screenshot,
	})
	if err != nil {
		return errors.New("failed to encode feedback report")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, receiverURL, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := d.client.Do(req)
	if err != nil {
		return errors.New("OpenPost feedback receiver is unavailable")
	}
	defer resp.Body.Close()
	// A proxy fallback page must not silently complete the delivery job.
	if resp.StatusCode != http.StatusNoContent {
		return fmt.Errorf("OpenPost feedback receiver returned HTTP %d", resp.StatusCode)
	}
	return nil
}

func (s *Service) ReceivesFeedback() bool {
	return s != nil && s.config.Hosted && s.config.Enabled && !s.toOpenPost
}

// The sending instance owns retries. Only acknowledge after Discord accepts
// the report so failures stay visible in the sender's job history.
func (s *Service) Receive(ctx context.Context, input RelayReport) error {
	if !s.ReceivesFeedback() {
		return errors.New("feedback receiver is disabled")
	}
	report := Report{
		Category: input.Category, Message: input.Message, AppVersion: input.AppVersion,
		Diagnostics: input.Diagnostics, Screenshot: input.Screenshot,
		CreatedAt: s.now().Format(time.RFC3339),
	}
	if err := SanitizeReport(&report); err != nil {
		return fmt.Errorf("%w: %w", ErrInvalidReport, err)
	}
	return s.destination.Deliver(ctx, report)
}

var ErrInvalidReport = errors.New("invalid feedback report")
