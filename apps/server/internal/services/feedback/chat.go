package feedback

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/legalpolicy"
	"github.com/uptrace/bun"
)

func (s *Service) ConfigureChat(token, channelID, founderID string) {
	if s.config.Hosted && token != "" && validSnowflake(channelID) && validSnowflake(founderID) {
		s.chat = NewChatDiscord(token, channelID, founderID)
	}
}

func (s *Service) ChatEnabled() bool { return s != nil && s.config.Hosted && s.chat != nil }

type FounderChatMessage struct {
	ID             string    `json:"id"`
	FromFounder    bool      `json:"from_founder"`
	Text           string    `json:"text"`
	CreatedAt      time.Time `json:"created_at"`
	Status         string    `json:"status" enum:"queued,sent,failed"`
	HasScreenshot  bool      `json:"has_screenshot"`
	HasDiagnostics bool      `json:"has_diagnostics"`
}

type FounderConversation struct {
	Messages []FounderChatMessage `json:"messages" nullable:"false"`
	HasOlder bool                 `json:"has_older"`
}

func (s *Service) Conversation(ctx context.Context, userID string, before int64) (FounderConversation, error) {
	const size = 50
	page := FounderConversation{Messages: []FounderChatMessage{}}
	err := s.db.NewRaw(`SELECT m.id::text AS id, m.from_founder, m.body AS text, m.created_at,
 m.has_screenshot,m.has_diagnostics, CASE WHEN m.from_founder OR ? OR m.discord_id IS NOT NULL THEN 'sent'
 WHEN j.status IN ('pending','processing') THEN 'queued' ELSE 'failed' END AS status
 FROM founder_messages m LEFT JOIN jobs j ON j.id=m.job_id
 WHERE m.user_id=? AND (?=0 OR m.id<?)
 ORDER BY m.id DESC LIMIT ?`, s.config.OwnerInbox, userID, before, before, size+1).Scan(ctx, &page.Messages)
	if len(page.Messages) > size {
		page.HasOlder = true
		page.Messages = page.Messages[:size]
	}
	slices.Reverse(page.Messages)
	return page, err
}

func (s *Service) Unread(ctx context.Context, userID string) (bool, error) {
	var unread bool
	err := database.ScanPrepared(ctx, s.db, `SELECT EXISTS(SELECT 1 FROM founder_conversations WHERE user_id=$1 AND last_reply>read_through)`, []any{userID}, &unread)
	return unread, err
}

func (s *Service) MarkRead(ctx context.Context, userID string, id int64) error {
	_, err := s.db.ExecContext(ctx, `UPDATE founder_conversations SET read_through=? WHERE user_id=? AND read_through<?
 AND EXISTS (SELECT 1 FROM founder_messages WHERE id=? AND user_id=? AND from_founder)`, id, userID, id, id, userID)
	return err
}

var ErrChatConflict = errors.New("conversation destination or message changed")
var ErrChatLimit = errors.New("too many messages")

type delivery struct {
	ID             int64 `json:"id,omitempty"`
	ConversationID int64 `json:"conversation_id,omitempty"`
}

// EnqueueSignup reserves the conversation at verification. A social sign-in
// can create the user before they acknowledge the Cloud privacy notice.
func (s *Service) EnqueueSignup(ctx context.Context, tx bun.Tx, userID string) error {
	if !s.ChatEnabled() {
		return nil
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO founder_conversations(user_id,channel_id,founder_id,signup_state)
   SELECT id,?,?,'waiting' FROM users WHERE id=? AND email_verified_at IS NOT NULL AND NOT is_break_glass
   ON CONFLICT (user_id) DO UPDATE SET channel_id=excluded.channel_id,founder_id=excluded.founder_id,signup_state='waiting'
   WHERE founder_conversations.channel_id='' AND founder_conversations.founder_id=''`, s.chat.channelID, s.chat.founderID, userID)
	if err != nil {
		return err
	}
	return s.ResumeSignup(ctx, tx, userID)
}

// ResumeSignup runs in the transaction that finishes either prerequisite.
// A policy renewal alone never creates a conversation or repeats a notice.
func (s *Service) ResumeSignup(ctx context.Context, tx bun.Tx, userID string) error {
	if !s.ChatEnabled() {
		return nil
	}
	var item delivery
	err := tx.NewRaw(`UPDATE founder_conversations c SET signup_state='queued'
   FROM users u WHERE c.user_id=u.id AND c.user_id=? AND c.channel_id=? AND c.founder_id=?
   AND c.signup_state='waiting' AND c.thread_id IS NULL AND u.email_verified_at IS NOT NULL
   AND u.legal_accepted_at IS NOT NULL AND u.privacy_version=? AND NOT u.is_break_glass
   RETURNING c.id`, userID, s.chat.channelID, s.chat.founderID, legalpolicy.PrivacyVersion).Scan(ctx, &item.ConversationID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	payload, _ := json.Marshal(item)
	_, _, err = jobregistry.Enqueue(ctx, tx, jobregistry.Spec{Type: jobregistry.TypeFounderMessage, ID: uuid.NewString(), Payload: string(payload)})
	return err
}

func (s *Service) EnqueueChat(ctx context.Context, key string, report Report) error {
	if err := s.validateChatReport(&report); err != nil {
		return err
	}
	body, err := json.Marshal(report)
	if err != nil {
		return err
	}
	hash := fmt.Sprintf("%x", sha256.Sum256(body))
	report.AppVersion = s.config.AppVersion
	report.CreatedAt = s.now().Format(time.RFC3339)
	pending, err := json.Marshal(report)
	if err != nil {
		return err
	}
	return s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if err := s.lockConversation(ctx, tx, report.UserID, true); err != nil {
			return err
		}
		var previous string
		err := tx.NewRaw(`SELECT coalesce(request_hash,'') FROM founder_messages WHERE user_id=? AND request_id=?`, report.UserID, key).Scan(ctx, &previous)
		if err == nil {
			if previous != hash {
				return ErrChatConflict
			}
			return nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		allowed, err := allowSubmission(ctx, tx, report.UserID, 10, time.Minute, s.now())
		if err != nil {
			return err
		}
		if !allowed {
			return ErrChatLimit
		}
		if !s.ChatEnabled() {
			_, err = tx.ExecContext(ctx, `INSERT INTO founder_messages(user_id,body,request_id,request_hash,created_at)
    VALUES(?,?,?,?,clock_timestamp())`, report.UserID, report.Message, key, hash)
			return err
		}
		jobID := uuid.NewString()
		var id int64
		err = tx.NewRaw(`INSERT INTO founder_messages(user_id,body,request_id,request_hash,job_id,has_screenshot,has_diagnostics,pending_report,created_at)
 VALUES(?,?,?,?,?,?,?,?::jsonb,clock_timestamp()) RETURNING id`, report.UserID, report.Message, key, hash, jobID, report.Screenshot != nil, report.Diagnostics != nil, string(pending)).Scan(ctx, &id)
		if err != nil {
			return err
		}
		return enqueueMirror(ctx, tx, jobID, id)
	})
}

func (s *Service) DeliverChat(ctx context.Context, payload string) error {
	if !s.ChatEnabled() {
		return ErrChatConflict
	}
	var item delivery
	if json.Unmarshal([]byte(payload), &item) != nil || (item.ID > 0) == (item.ConversationID > 0) {
		return errors.New("invalid founder message job")
	}
	if item.ConversationID > 0 {
		return s.openSignupThread(ctx, item.ConversationID)
	}
	return s.mirrorMessage(ctx, item.ID)
}

func (s *Service) mirrorMessage(ctx context.Context, id int64) error {
	var pending string
	var founder bool
	var report Report
	err := s.db.NewRaw(`SELECT user_id,from_founder,body,coalesce(pending_report::text,'')
  FROM founder_messages WHERE id=? AND discord_id IS NULL AND job_id IS NOT NULL
  AND (from_founder OR pending_report IS NOT NULL)`, id).Scan(ctx, &report.UserID, &founder, &report.Message, &pending)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if founder {
		// Outreach does not grant consent to share a customer's profile with Discord.
		report.Category = "Founder reply"
	} else {
		if json.Unmarshal([]byte(pending), &report) != nil {
			return ErrInvalidReport
		}
		report.sender, err = s.readSender(ctx, report)
		if err != nil {
			return err
		}
	}
	conversation, thread, topic, err := s.ensureStarter(ctx, report.UserID, report.sender)
	if err != nil {
		return err
	}
	return s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		var ready, sent bool
		err := tx.NewRaw(`SELECT c.thread_ready, m.discord_id IS NOT NULL
            FROM founder_conversations c JOIN founder_messages m ON m.user_id = c.user_id
            WHERE c.id = ? AND c.thread_id = ? AND m.id = ?
            FOR UPDATE OF c, m`, conversation, thread, id).Scan(ctx, &ready, &sent)
		if err != nil || sent {
			return err
		}
		if !ready {
			if err = s.chat.Thread(ctx, thread, topic); err != nil {
				return err
			}
		}
		discordID, err := s.chat.Send(ctx, thread, "fm-"+strconv.FormatInt(id, 10), report)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `UPDATE founder_messages SET discord_id=?,pending_report=NULL WHERE id=?`, discordID, id)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `UPDATE founder_conversations SET thread_ready=true, signup_state='', last_activity=now(),next_sync_at=now() WHERE id=?`, conversation)
		return err
	})
}

// Save the starter before creating its thread. Discord assigns both the same
// ID, so a failed delivery can resume without opening another conversation.
func (s *Service) ensureStarter(ctx context.Context, userID string, person sender) (int64, string, string, error) {
	var conversation int64
	var thread, topic string
	err := s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		var signup bool
		err := tx.NewRaw(`SELECT id,coalesce(thread_id,''),signup_state='queued' FROM founder_conversations
			WHERE user_id=? AND channel_id=? AND founder_id=? FOR UPDATE`, userID, s.chat.channelID, s.chat.founderID).Scan(ctx, &conversation, &thread, &signup)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrChatConflict
		}
		if err != nil {
			return err
		}
		// A chat message may win the race with the signup job. Whichever
		// worker opens the conversation uses the same verified starter.
		var profile signupProfile
		if signup {
			err = tx.NewRaw(`SELECT coalesce(display_name,''),username,email,created_at FROM users
				WHERE id=? AND email_verified_at IS NOT NULL AND NOT is_break_glass
				AND legal_accepted_at IS NOT NULL AND privacy_version=?`, userID, legalpolicy.PrivacyVersion).
				Scan(ctx, &profile.name, &profile.username, &profile.email, &profile.createdAt)
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}
			signup = err == nil
			if signup {
				person = profile.person()
			}
		}
		topic = chatTopic(conversation, person)
		if thread != "" {
			return nil
		}
		key := fmt.Sprintf("fc-%d", conversation)
		if signup {
			thread, err = s.chat.post(ctx, s.chat.channelID, key, profile.notification(userID, s.config), nil, nil)
		} else {
			thread, err = s.chat.Start(ctx, key, topic)
		}
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `UPDATE founder_conversations SET thread_id=? WHERE id=?`, thread, conversation)
		return err
	})
	return conversation, thread, topic, err
}

func (s *Service) openSignupThread(ctx context.Context, id int64) error {
	var userID string
	err := s.db.NewRaw(`SELECT user_id FROM founder_conversations WHERE id=? AND NOT thread_ready`, id).Scan(ctx, &userID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	conversation, thread, topic, err := s.ensureStarter(ctx, userID, sender{name: "New signup"})
	if err != nil {
		return err
	}
	return s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		var ready bool
		if err := tx.NewRaw(`SELECT thread_ready FROM founder_conversations WHERE id=? AND thread_id=? FOR UPDATE`, conversation, thread).Scan(ctx, &ready); err != nil || ready {
			return err
		}
		if err := s.chat.Thread(ctx, thread, topic); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `UPDATE founder_conversations SET thread_ready=true, signup_state='', next_sync_at=now() WHERE id=?`, conversation)
		return err
	})
}

type chatPoll struct {
	UserID        string
	ThreadID      string
	DiscordCursor string
	LastActivity  time.Time
}

// A busy conversation is checked each sweep. Cold threads remain eligible
// for late replies, with a slower cadence to bound Discord traffic.
func (s *Service) SyncChat(ctx context.Context) error {
	if !s.ChatEnabled() {
		return nil
	}
	_, err := s.db.ExecContext(ctx, `UPDATE founder_messages m SET pending_report=NULL WHERE pending_report IS NOT NULL
 AND created_at<now()-interval '1 day' AND NOT EXISTS(SELECT 1 FROM jobs WHERE id=m.job_id AND status IN ('pending','processing'))`)
	if err != nil {
		return err
	}
	var due []chatPoll
	err = s.db.NewRaw(`SELECT user_id,thread_id,discord_cursor,last_activity FROM founder_conversations
 WHERE thread_ready AND channel_id=? AND founder_id=? AND next_sync_at<=now() ORDER BY next_sync_at LIMIT 20`, s.chat.channelID, s.chat.founderID).Scan(ctx, &due)
	if err != nil {
		return err
	}
	var failures []error
	for _, p := range due {
		if ctx.Err() != nil {
			return errors.Join(ctx.Err(), errors.Join(failures...))
		}
		if err := s.syncThread(ctx, p); err != nil {
			failures = append(failures, err)
		}
	}
	return errors.Join(failures...)
}

func (s *Service) syncThread(ctx context.Context, p chatPoll) error {
	replies, cursor, fetchErr := s.chat.Replies(ctx, p.ThreadID, p.DiscordCursor)
	now := s.now()
	interval := 10 * time.Second
	switch {
	case fetchErr != nil:
		interval = time.Minute
	case len(replies) > 0:
		p.LastActivity = now
	case now.Sub(p.LastActivity) > 24*time.Hour:
		interval = 15 * time.Minute
	case now.Sub(p.LastActivity) > 15*time.Minute:
		interval = time.Minute
	}
	if fetchErr != nil {
		_, err := s.db.ExecContext(ctx, `UPDATE founder_conversations SET next_sync_at=? WHERE thread_id=? AND discord_cursor=?`, now.Add(interval), p.ThreadID, p.DiscordCursor)
		return errors.Join(fetchErr, err)
	}
	return s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		// Compare the original cursor so concurrent polls cannot replay a batch.
		result, err := tx.ExecContext(ctx, `UPDATE founder_conversations SET discord_cursor=?,next_sync_at=?,last_activity=greatest(last_activity,?)
 WHERE thread_id=? AND discord_cursor=?`, cursor, now.Add(interval), p.LastActivity, p.ThreadID, p.DiscordCursor)
		if err != nil {
			return err
		}
		if n, err := result.RowsAffected(); err != nil || n == 0 {
			return err
		}
		var last int64
		for _, reply := range replies {
			var id int64
			err := tx.NewRaw(`INSERT INTO founder_messages(user_id,from_founder,body,created_at,discord_id)
 VALUES(?,true,?,?,?) ON CONFLICT(discord_id) DO NOTHING RETURNING id`, p.UserID, reply.Text, reply.CreatedAt, reply.ID).Scan(ctx, &id)
			if errors.Is(err, sql.ErrNoRows) {
				continue
			}
			if err != nil {
				return err
			}
			last = id
		}
		if last != 0 {
			_, err = tx.ExecContext(ctx, `UPDATE founder_conversations SET last_reply=? WHERE thread_id=?`, last, p.ThreadID)
		}
		return err
	})
}

func (s *Service) ChatHosted() bool { return s != nil && s.config.Hosted }

func (s *Service) validateChatReport(report *Report) error {
	if !s.ChatHosted() || (!s.ChatEnabled() && !s.config.OwnerInbox) {
		return ErrChatConflict
	}
	if !s.ChatEnabled() && (report.Screenshot != nil || report.Diagnostics != nil) {
		return fmt.Errorf("%w: attachments are unavailable", ErrInvalidReport)
	}
	if err := SanitizeReport(report); err != nil {
		return fmt.Errorf("%w: %w", ErrInvalidReport, err)
	}
	return nil
}
