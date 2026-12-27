package feedback

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/uptrace/bun"
)

type OwnerInboxPerson struct {
	UserID          string     `json:"user_id"`
	Name            string     `json:"name"`
	Email           string     `json:"email"`
	Test            bool       `json:"test"`
	CanMessage      bool       `json:"can_message"`
	Status          string     `json:"status" enum:"needs_reply,waiting,resolved,none"`
	Priority        string     `json:"priority" enum:"urgent,high,normal,low"`
	FollowUpAt      *time.Time `json:"follow_up_at,omitempty"`
	LastMessageAt   *time.Time `json:"last_message_at,omitempty"`
	LastMessage     string     `json:"last_message"`
	LastMessageID   string     `json:"last_message_id"`
	NeedsReplySince *time.Time `json:"needs_reply_since,omitempty"`
}

type OwnerInboxList struct {
	People  []OwnerInboxPerson `json:"people" nullable:"false"`
	HasMore bool               `json:"has_more"`
}

const inboxPersonSQL = `SELECT u.id AS user_id,coalesce(nullif(u.display_name,''),nullif(u.username,''),u.email) AS name,
 u.email, EXISTS (SELECT 1 FROM owner_test_accounts t WHERE t.user_id=u.id) AS test, u.email_verified_at IS NOT NULL AND u.id<>? AS can_message,
 coalesce(i.status,'none') AS status,coalesce(i.priority,'normal') AS priority,
 i.follow_up_at,i.last_message_at,left(coalesce(i.last_message,''),240) AS last_message,
 coalesce(i.last_message_id::text,'') AS last_message_id,i.needs_reply_since
 FROM users u LEFT JOIN owner_inbox i ON i.user_id=u.id WHERE NOT u.is_break_glass`

const inboxPageSize = 50

func (s *Service) Inbox(ctx context.Context, actor, query, status, priority string, offset int) (OwnerInboxList, error) {
	out := OwnerInboxList{People: []OwnerInboxPerson{}}
	query = strings.TrimSpace(query)
	stmt, args := inboxPersonSQL, []any{actor}
	switch status {
	case "customers":
		stmt += ` AND u.email_verified_at IS NOT NULL AND u.id<>?`
		args = append(args, actor)
	case "reminders":
		stmt += ` AND i.follow_up_at IS NOT NULL`
	case "", "all":
		stmt += ` AND (i.last_message_id IS NOT NULL OR i.follow_up_at IS NOT NULL OR EXISTS (SELECT 1 FROM owner_inbox_notes n WHERE n.user_id=u.id))`
	default:
		stmt += ` AND i.status=?`
		args = append(args, status)
	}
	if priority != "" {
		stmt += ` AND coalesce(i.priority,'normal')=?`
		args = append(args, priority)
	}
	if query != "" {
		stmt += ` AND strpos(lower(concat_ws(' ',u.display_name,u.username,u.email)),lower(?))>0`
		args = append(args, query)
	}
	switch status {
	case "customers":
		stmt += ` ORDER BY lower(u.email),u.id`
	case "reminders":
		stmt += ` ORDER BY i.follow_up_at,u.id`
	default:
		stmt += ` ORDER BY (i.status='needs_reply') DESC,
  CASE i.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
  CASE WHEN i.status='needs_reply' THEN i.needs_reply_since END ASC,
  i.last_message_at DESC NULLS LAST,u.id`
	}
	err := s.db.NewRaw(stmt+` LIMIT ? OFFSET ?`, append(args, inboxPageSize+1, offset)...).Scan(ctx, &out.People)
	if len(out.People) > inboxPageSize {
		out.HasMore = true
		out.People = out.People[:inboxPageSize]
	}
	return out, err
}

type OwnerInboxItem struct {
	ID             string    `json:"id"`
	Text           string    `json:"text"`
	CreatedAt      time.Time `json:"created_at"`
	FromFounder    bool      `json:"from_founder"`
	HasScreenshot  bool      `json:"has_screenshot"`
	HasDiagnostics bool      `json:"has_diagnostics"`
	Mirror         string    `json:"mirror" enum:"off,queued,sent,failed,discord"`
}

type OwnerInboxNote struct {
	ID        string    `json:"id"`
	Text      string    `json:"text"`
	CreatedAt time.Time `json:"created_at"`
}

type OwnerInboxThread struct {
	Person        OwnerInboxPerson `json:"person"`
	Messages      []OwnerInboxItem `json:"messages" nullable:"false"`
	Notes         []OwnerInboxNote `json:"notes" nullable:"false"`
	HasOlder      bool             `json:"has_older"`
	HasOlderNotes bool             `json:"has_older_notes"`
}

func (s *Service) InboxThread(ctx context.Context, actor, userID string, before, beforeNote int64) (OwnerInboxThread, error) {
	out := OwnerInboxThread{Messages: []OwnerInboxItem{}, Notes: []OwnerInboxNote{}}
	err := s.db.RunInTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true}, func(ctx context.Context, tx bun.Tx) error {
		if err := tx.NewRaw(inboxPersonSQL+` AND u.id=?`, actor, userID).Scan(ctx, &out.Person); err != nil {
			return err
		}
		if err := tx.NewRaw(`SELECT m.id::text AS id, m.body AS text,m.created_at,m.from_founder,m.has_screenshot,m.has_diagnostics,
   CASE WHEN m.discord_id IS NOT NULL THEN CASE WHEN m.from_founder AND m.request_id IS NULL THEN 'discord' ELSE 'sent' END
   WHEN m.job_id IS NULL THEN 'off' WHEN j.status IN ('pending','processing') THEN 'queued' ELSE 'failed' END AS mirror
   FROM founder_messages m LEFT JOIN jobs j ON j.id=m.job_id
   WHERE m.user_id=? AND (?=0 OR m.id<?) ORDER BY m.id DESC LIMIT ?`, userID, before, before, inboxPageSize+1).Scan(ctx, &out.Messages); err != nil {
			return err
		}
		return tx.NewRaw(`SELECT n.id::text AS id,n.body AS text,n.created_at FROM owner_inbox_notes n
   WHERE n.user_id=? AND (?=0 OR n.id<?) ORDER BY n.id DESC LIMIT ?`, userID, beforeNote, beforeNote, inboxPageSize+1).Scan(ctx, &out.Notes)
	})
	if len(out.Messages) > inboxPageSize {
		out.HasOlder = true
		out.Messages = out.Messages[:inboxPageSize]
	}
	if len(out.Notes) > inboxPageSize {
		out.HasOlderNotes = true
		out.Notes = out.Notes[:inboxPageSize]
	}
	slices.Reverse(out.Messages)
	slices.Reverse(out.Notes)
	return out, err
}

// All writers lock the same conversation before allocating message IDs or
// changing status. A notes-only conversation has no Discord destination yet.
func (s *Service) lockConversation(ctx context.Context, tx bun.Tx, userID string, mirror bool) error {
	if _, err := tx.ExecContext(ctx, `INSERT INTO founder_conversations(user_id,channel_id,founder_id)
 VALUES(?,'','') ON CONFLICT DO NOTHING`, userID); err != nil {
		return err
	}
	var channel, founder string
	if err := tx.NewRaw(`SELECT channel_id,founder_id FROM founder_conversations WHERE user_id=? FOR UPDATE`, userID).Scan(ctx, &channel, &founder); err != nil {
		return err
	}
	if !mirror || !s.ChatEnabled() {
		return nil
	}
	if channel == "" && founder == "" {
		_, err := tx.ExecContext(ctx, `UPDATE founder_conversations SET channel_id=?,founder_id=? WHERE user_id=?`, s.chat.channelID, s.chat.founderID, userID)
		return err
	}
	if channel != s.chat.channelID || founder != s.chat.founderID {
		return ErrChatConflict
	}
	return nil
}

func (s *Service) editInbox(ctx context.Context, actor, userID string, send bool, edit func(bun.Tx) error) error {
	if !s.ChatHosted() || actor == "" {
		return ErrChatConflict
	}
	return s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		var verified bool
		if err := tx.NewRaw(`SELECT email_verified_at IS NOT NULL FROM users WHERE id=? AND NOT is_break_glass FOR SHARE`, userID).Scan(ctx, &verified); err != nil {
			return err
		}
		if send && (!verified || actor == userID) {
			return ErrChatConflict
		}
		if err := s.lockConversation(ctx, tx, userID, send); err != nil {
			return err
		}
		return edit(tx)
	})
}

func validInboxText(key, text string) bool {
	return uuid.Validate(key) == nil && text != "" && utf8.RuneCountInString(text) <= maxMessageRunes && !strings.ContainsRune(text, 0)
}

func (s *Service) AddInboxNote(ctx context.Context, actor, userID, key, text string) error {
	text = strings.TrimSpace(text)
	if !validInboxText(key, text) {
		return ErrInvalidReport
	}
	return s.editInbox(ctx, actor, userID, false, func(tx bun.Tx) error {
		result, err := tx.ExecContext(ctx, `INSERT INTO owner_inbox_notes(user_id,operator_id,request_id,body) VALUES(?,?,?,?)
    ON CONFLICT(request_id) DO NOTHING`, userID, actor, key, text)
		if err != nil {
			return err
		}
		if n, err := result.RowsAffected(); err != nil || n != 0 {
			return err
		}
		var same bool
		if err := tx.NewRaw(`SELECT user_id=? AND operator_id=? AND body=? FROM owner_inbox_notes WHERE request_id=?`, userID, actor, text, key).Scan(ctx, &same); err != nil {
			return err
		}
		if !same {
			return ErrChatConflict
		}
		return nil
	})
}

func (s *Service) SendInboxMessage(ctx context.Context, actor, userID, key, text string) error {
	text = strings.TrimSpace(text)
	if !validInboxText(key, text) {
		return ErrInvalidReport
	}
	return s.editInbox(ctx, actor, userID, true, func(tx bun.Tx) error {
		var jobID *string
		if s.ChatEnabled() {
			jobID = new(uuid.NewString())
		}
		var id int64
		err := tx.NewRaw(`INSERT INTO founder_messages(user_id,from_founder,operator_id,body,request_id,job_id,created_at)
    VALUES(?,true,?,?,?,?,clock_timestamp()) ON CONFLICT DO NOTHING RETURNING id`, userID, actor, text, key, jobID).Scan(ctx, &id)
		if errors.Is(err, sql.ErrNoRows) {
			var same bool
			err = tx.NewRaw(`SELECT EXISTS(SELECT 1 FROM founder_messages WHERE user_id=? AND operator_id=? AND body=? AND request_id=? AND from_founder)`, userID, actor, text, key).Scan(ctx, &same)
			if err == nil && !same {
				return ErrChatConflict
			}
			return err
		}
		if err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, `UPDATE founder_conversations SET last_reply=?,last_activity=now() WHERE user_id=?`, id, userID); err != nil {
			return err
		}
		if jobID == nil {
			return nil
		}
		return enqueueMirror(ctx, tx, *jobID, id)
	})
}

func enqueueMirror(ctx context.Context, tx bun.Tx, jobID string, id int64) error {
	payload, _ := json.Marshal(delivery{ID: id})
	_, _, err := jobregistry.Enqueue(ctx, tx, jobregistry.Spec{Type: jobregistry.TypeFounderMessage, ID: jobID, Payload: string(payload)})
	return err
}

type InboxChange struct {
	Status        string     `json:"status,omitempty" enum:"needs_reply,waiting,resolved"`
	LastMessageID string     `json:"last_message_id,omitempty" pattern:"^[1-9][0-9]{0,18}$"`
	Priority      string     `json:"priority,omitempty" enum:"urgent,high,normal,low"`
	FollowUpAt    *time.Time `json:"follow_up_at,omitempty"`
	ClearFollowUp bool       `json:"clear_follow_up,omitempty"`
}

func (s *Service) UpdateInbox(ctx context.Context, actor, userID string, change InboxChange) error {
	if (change.FollowUpAt != nil && (change.ClearFollowUp || !change.FollowUpAt.After(s.now()))) ||
		(change.FollowUpAt == nil && !change.ClearFollowUp && change.Priority == "" && change.Status == "") {
		return ErrInvalidReport
	}
	return s.editInbox(ctx, actor, userID, false, func(tx bun.Tx) error {
		result, err := tx.ExecContext(ctx, `UPDATE founder_conversations c SET updated_by=?,
   priority=coalesce(nullif(?,''),c.priority),
   follow_up_at=CASE WHEN ? THEN NULL ELSE coalesce(?,c.follow_up_at) END,
   owner_status=coalesce(nullif(?,''),c.owner_status),
   owner_status_message=CASE WHEN ?='' THEN c.owner_status_message ELSE i.last_message_id END
   FROM owner_inbox i WHERE c.user_id=? AND i.user_id=c.user_id AND (?='' OR i.last_message_id::text=?)`,
			actor, change.Priority, change.ClearFollowUp, change.FollowUpAt, change.Status, change.Status, userID, change.Status, change.LastMessageID)
		if err != nil {
			return err
		}
		n, err := result.RowsAffected()
		if err == nil && n == 0 {
			return ErrChatConflict
		}
		return err
	})
}
