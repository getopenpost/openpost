// Package ownermail queues and delivers individually addressed founder emails.
package ownermail

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/mail"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/uptrace/bun"
)

type Recipient struct {
	UserID string `json:"user_id" minLength:"1" maxLength:"100"`
	Email  string `json:"email" minLength:"3" maxLength:"320"`
}
type Batch struct {
	OperationID string      `json:"operation_id" format:"uuid"`
	Recipients  []Recipient `json:"recipients" minItems:"1" maxItems:"20"`
	Subject     string      `json:"subject" minLength:"1" maxLength:"180"`
	Message     string      `json:"message" minLength:"1" maxLength:"6000"`
}

var (
	ErrInvalid  = errors.New("invalid email request")
	ErrConflict = errors.New("selection or email changed")
)

func (b Batch) validate() error {
	if len(b.Recipients) == 0 || len(b.Recipients) > 20 || b.Subject == "" || b.Message == "" || strings.ContainsAny(b.Subject, "\r\n\x00") || strings.ContainsRune(b.Message, 0) || uuid.Validate(b.OperationID) != nil {
		return ErrInvalid
	}
	seen := make(map[string]bool)
	for _, r := range b.Recipients {
		addr, err := mail.ParseAddress(r.Email)
		if err != nil || addr.Address != r.Email || seen[strings.ToLower(r.Email)] {
			return ErrInvalid
		}
		seen[strings.ToLower(r.Email)] = true
	}
	return nil
}

// Queue saves the exact selection the owner reviewed and schedules one delivery
// per customer. A stale selection rolls back the entire batch.
func Queue(ctx context.Context, db *bun.DB, actor string, b Batch) error {
	b.Subject = strings.TrimSpace(b.Subject)
	b.Message = strings.TrimSpace(b.Message)
	if err := b.validate(); err != nil {
		return err
	}
	raw, err := json.Marshal(b)
	if err != nil {
		return err
	}
	hash := fmt.Sprintf("%x", sha256.Sum256(raw))
	return db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		res, err := tx.ExecContext(ctx, "INSERT INTO owner_email_batches (id,actor_id,request_hash) VALUES (?,?,?) ON CONFLICT DO NOTHING", b.OperationID, actor, hash)
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if n == 0 {
			var same bool
			if err := tx.NewRaw("SELECT actor_id=? AND request_hash=? FROM owner_email_batches WHERE id=?", actor, hash, b.OperationID).Scan(ctx, &same); err != nil {
				return err
			}
			if !same {
				return ErrConflict
			}
			return nil
		}
		now := time.Now().UTC()
		for i, r := range b.Recipients {
			if err := b.enqueue(ctx, tx, actor, r, now.Add(time.Duration(i)*time.Second)); err != nil {
				return err
			}
		}
		return nil
	})
}

func (b Batch) enqueue(ctx context.Context, tx bun.Tx, actor string, r Recipient, due time.Time) error {
	id := uuid.NewString()
	res, err := tx.ExecContext(ctx, `INSERT INTO owner_emails(id,batch_id,actor_id,user_id,recipient,subject,message,unsubscribe_token)
 SELECT ?,?,?,u.id,u.email,?,?,? FROM users u WHERE u.id=? AND u.id<>? AND NOT u.is_break_glass AND NOT u.is_admin
 AND u.email=? AND u.email_verified_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM owner_email_optouts WHERE user_id=u.id)`,
		id, b.OperationID, actor, b.Subject, b.Message, rand.Text(), r.UserID, actor, r.Email)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return ErrConflict
	}
	_, _, err = jobregistry.Enqueue(ctx, tx, jobregistry.Spec{Type: jobregistry.TypeOwnerEmail, ID: id, Payload: fmt.Sprintf(`{"id":%q}`, id), RunAt: due})
	return err
}
