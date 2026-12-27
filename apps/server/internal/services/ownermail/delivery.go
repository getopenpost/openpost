package ownermail

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/url"
	"strings"

	"github.com/uptrace/bun"
)

type Sender interface {
	SendOwnerEmail(ctx context.Context, recipient, subject, message, unsubscribeURL, key string) error
}

type Service struct {
	sender    Sender
	db        *bun.DB
	publicURL string
}

func New(sender Sender, db *bun.DB, publicURL string) *Service {
	return &Service{sender: sender, db: db, publicURL: strings.TrimRight(publicURL, "/")}
}

type delivery struct {
	Recipient, Subject, Message, UnsubscribeToken string
	Eligible, Expired                             bool
}

// Deliver reads the reviewed address again on every attempt. The job carries
// only a receipt ID. Resend deduplicates that ID for 24 hours, including if
// the worker stopped after provider acceptance but before saving the receipt.
func (s *Service) Deliver(ctx context.Context, payload string, lastAttempt bool) error {
	var job struct {
		ID string `json:"id"`
	}
	if json.Unmarshal([]byte(payload), &job) != nil || job.ID == "" {
		return errors.New("invalid owner email job")
	}
	var d delivery
	err := s.db.NewRaw(`SELECT e.recipient, e.subject, e.message, e.unsubscribe_token,
  e.created_at <= now() - interval '23 hours' AS expired,
  u.email = e.recipient AND u.email_verified_at IS NOT NULL AND u.id <> e.actor_id
    AND NOT u.is_break_glass AND NOT u.is_admin AND o.user_id IS NULL AS eligible
 FROM owner_emails e JOIN users u ON u.id=e.user_id
 LEFT JOIN owner_email_optouts o ON o.user_id=e.user_id
 WHERE e.id=? AND e.status='queued'`, job.ID).Scan(ctx, &d)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if !d.Eligible {
		return s.finish(ctx, job.ID, "skipped")
	}
	if d.Expired {
		return s.finish(ctx, job.ID, "failed")
	}

	err = s.send(ctx, job.ID, d)
	if err == nil {
		return s.finish(ctx, job.ID, "accepted")
	}
	if lastAttempt {
		if saveErr := s.finish(ctx, job.ID, "failed"); saveErr != nil {
			return saveErr
		}
	}
	return err
}

func (s *Service) send(ctx context.Context, id string, d delivery) error {
	base, err := url.Parse(s.publicURL)
	if s.sender == nil || err != nil || base.Scheme != "https" || base.Hostname() == "" || base.User != nil || base.RawQuery != "" || base.Fragment != "" || d.UnsubscribeToken == "" {
		return errors.New("owner email is not configured")
	}
	unsubscribeURL := s.publicURL + "/api/v1/owner-email/unsubscribe/" + url.PathEscape(d.UnsubscribeToken)
	return s.sender.SendOwnerEmail(ctx, d.Recipient, d.Subject, d.Message, unsubscribeURL, "owner-email-"+id)
}

func (s *Service) finish(ctx context.Context, id, status string) error {
	_, err := s.db.ExecContext(ctx, `UPDATE owner_emails SET status=?, message='', updated_at=now() WHERE id=? AND status='queued'`, status, id)
	return err
}
