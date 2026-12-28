package feedback

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/legalpolicy"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func ownerChat(t *testing.T) *Service {
	t.Helper()
	db := testdb.New(t)
	_, err := db.ExecContext(t.Context(), `INSERT INTO users (id,email,username,email_verified_at)
 VALUES ('ana','ana@test.com','ana',now()), ('rui','rui@test.com','rui',now()), ('owner','owner@test.com','owner',now()), ('pending','pending@test.com','pending',NULL)`)
	require.NoError(t, err)
	return NewService(db, Config{Hosted: true, OwnerInbox: true}, nil)
}

func TestOwnerInbox(t *testing.T) {
	ctx, s := t.Context(), ownerChat(t)
	due := time.Now().UTC().Add(time.Hour).Truncate(time.Second)
	require.NoError(t, s.UpdateInbox(ctx, "owner", "ana", InboxChange{Priority: "high", FollowUpAt: &due}))
	key := uuid.NewString()
	for range 2 {
		require.NoError(t, s.AddInboxNote(ctx, "owner", "ana", key, "private details"))
	}
	_, err := s.db.ExecContext(ctx, "INSERT INTO owner_test_accounts(user_id) VALUES ('ana')")
	require.NoError(t, err)
	page, err := s.InboxThread(ctx, "owner", "ana", 0, 0)
	require.NoError(t, err)
	require.True(t, page.Person.Test)
	require.Len(t, page.Notes, 1)
	require.Equal(t, "none", page.Person.Status)
	require.Equal(t, "", page.Person.LastMessage)
	require.Equal(t, "high", page.Person.Priority)
	require.True(t, due.Equal(*page.Person.FollowUpAt))
	history, err := s.Conversation(ctx, "ana", 0)
	require.NoError(t, err)
	require.Empty(t, history.Messages)
	unread, err := s.Unread(ctx, "ana")
	require.NoError(t, err)
	require.False(t, unread)
	require.Error(t, s.SendInboxMessage(ctx, "owner", "pending", uuid.NewString(), "Hello"))
	require.Error(t, s.SendInboxMessage(ctx, "owner", "owner", uuid.NewString(), "Hello"))
	key = uuid.NewString()
	var wg sync.WaitGroup
	results := make(chan error, 4)
	for range 4 {
		wg.Go(func() { results <- s.SendInboxMessage(ctx, "owner", "ana", key, "Hello") })
	}
	wg.Wait()
	close(results)
	for err := range results {
		require.NoError(t, err)
	}
	require.ErrorIs(t, s.SendInboxMessage(ctx, "owner", "ana", key, "Changed"), ErrChatConflict)
	require.ErrorIs(t, s.SendInboxMessage(ctx, "owner", "rui", key, "Hello"), ErrChatConflict)
	history, err = s.Conversation(ctx, "ana", 0)
	require.NoError(t, err)
	require.Len(t, history.Messages, 1)
	require.Equal(t, "Hello", history.Messages[0].Text)
	require.Equal(t, "sent", history.Messages[0].Status)
	unread, err = s.Unread(ctx, "ana")
	require.NoError(t, err)
	require.True(t, unread)
	change := InboxChange{Status: "resolved", LastMessageID: history.Messages[0].ID}
	require.NoError(t, s.UpdateInbox(ctx, "owner", "ana", change))
	page, err = s.InboxThread(ctx, "owner", "ana", 0, 0)
	require.NoError(t, err)
	require.Equal(t, "resolved", page.Person.Status)
	require.NoError(t, s.EnqueueChat(ctx, uuid.NewString(), Report{UserID: "ana", Category: "question", Message: "Another question"}))
	require.ErrorIs(t, s.UpdateInbox(ctx, "owner", "ana", change), ErrChatConflict)
	require.NoError(t, s.AddInboxNote(ctx, "owner", "ana", uuid.NewString(), "Still private"))
	require.NoError(t, s.SendInboxMessage(ctx, "owner", "ana", key, "Hello"))
	list, err := s.Inbox(ctx, "owner", "ana", "needs_reply", "high", 0)
	require.NoError(t, err)
	require.Len(t, list.People, 1)
	require.Equal(t, "Another question", list.People[0].LastMessage)
	require.True(t, due.Equal(*list.People[0].FollowUpAt))
	require.NoError(t, s.SendInboxMessage(ctx, "owner", "ana", uuid.NewString(), "Answer"))
	list, err = s.Inbox(ctx, "owner", "", "waiting", "", 0)
	require.NoError(t, err)
	require.Len(t, list.People, 1)
	require.NoError(t, s.UpdateInbox(ctx, "owner", "ana", InboxChange{ClearFollowUp: true}))
	list, err = s.Inbox(ctx, "owner", "", "reminders", "", 0)
	require.NoError(t, err)
	require.Empty(t, list.People)
	var jobs int
	require.NoError(t, s.db.NewRaw(`SELECT count(*) FROM jobs WHERE type=?`, jobregistry.TypeFounderMessage).Scan(ctx, &jobs))
	require.Zero(t, jobs)
}

func TestOwnerInboxMirror(t *testing.T) {
	ctx, s := t.Context(), ownerChat(t)
	attempts := 0
	s.chat = testChatDiscord(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + strings.TrimPrefix(r.URL.Path, "/api/v10/channels/") {
		case "POST 10/messages":
			data, err := io.ReadAll(r.Body)
			require.NoError(t, err)
			require.NotContains(t, string(data), "ana")
			fmt.Fprint(w, `{"channel_id":"10","id":"31"}`)
		case "POST 10/messages/31/threads":
			fmt.Fprint(w, `{"parent_id":"10","type":11,"id":"31"}`)
		case "PUT 31/thread-members/20":
			w.WriteHeader(204)
		case "POST 31/messages":
			attempts++
			data, err := io.ReadAll(r.Body)
			require.NoError(t, err)
			require.Contains(t, string(data), "Founder reply")
			require.Contains(t, string(data), "Hello")
			require.Contains(t, string(data), `"enforce_nonce":true`)
			require.NotContains(t, string(data), "Private")
			if attempts == 1 {
				w.WriteHeader(503)
				return
			}
			fmt.Fprint(w, `{"channel_id":"31","id":"32"}`)
		case "GET 31/messages":
			fmt.Fprint(w, `[{"id":"32","channel_id":"31","author":{"id":"20","bot":true},"content":"echo"},{"id":"33","channel_id":"31","author":{"id":"20"},"content":"Earlier","timestamp":"2020-12-01T10:00:00Z"}]`)
		default:
			t.Fatalf("unexpected Discord request %s %s", r.Method, r.URL.Path)
		}
	})
	require.NoError(t, s.AddInboxNote(ctx, "owner", "ana", uuid.NewString(), "Private"))
	key := uuid.NewString()
	for range 2 {
		require.NoError(t, s.SendInboxMessage(ctx, "owner", "ana", key, "Hello"))
	}
	var jobs []string
	require.NoError(t, s.db.NewRaw(`SELECT payload FROM jobs WHERE type=?`, jobregistry.TypeFounderMessage).Scan(ctx, &jobs))
	require.Len(t, jobs, 1)
	require.NotContains(t, jobs[0], "Hello")
	require.Error(t, s.DeliverChat(ctx, jobs[0]))
	page, err := s.InboxThread(ctx, "owner", "ana", 0, 0)
	require.NoError(t, err)
	require.Equal(t, "queued", page.Messages[0].Mirror)
	history, err := s.Conversation(ctx, "ana", 0)
	require.NoError(t, err)
	require.Len(t, history.Messages, 1)
	require.Equal(t, "sent", history.Messages[0].Status)
	require.NoError(t, s.DeliverChat(ctx, jobs[0]))
	require.NoError(t, s.DeliverChat(ctx, jobs[0]))
	require.Equal(t, 2, attempts)
	require.NoError(t, s.EnqueueChat(ctx, uuid.NewString(), Report{UserID: "ana", Category: "question", Message: "Recent"}))
	for range 2 {
		_, err = s.db.ExecContext(ctx, `UPDATE founder_conversations SET next_sync_at=now(),discord_cursor='' WHERE user_id='ana'`)
		require.NoError(t, err)
		require.NoError(t, s.SyncChat(ctx))
	}
	page, err = s.InboxThread(ctx, "owner", "ana", 0, 0)
	require.NoError(t, err)
	require.Len(t, page.Messages, 3)
	require.Equal(t, "sent", page.Messages[0].Mirror)
	require.Equal(t, "discord", page.Messages[2].Mirror)
	require.Equal(t, "Recent", page.Person.LastMessage)
	require.Equal(t, "needs_reply", page.Person.Status)
}

func TestOwnerInboxDoesNotLoseSignupOrAcceptUnsupportedAttachments(t *testing.T) {
	ctx, s := t.Context(), ownerChat(t)
	require.NoError(t, s.AddInboxNote(ctx, "owner", "pending", uuid.NewString(), "Private before verification"))
	err := s.EnqueueChat(ctx, uuid.NewString(), Report{UserID: "ana", Category: "question", Message: "With diagnostics", Diagnostics: &Diagnostics{}})
	require.ErrorIs(t, err, ErrInvalidReport)
	history, err := s.Conversation(ctx, "ana", 0)
	require.NoError(t, err)
	require.Empty(t, history.Messages)
	s.ConfigureChat("test", "10", "20")
	_, err = s.db.ExecContext(ctx, `UPDATE users SET email_verified_at=now(),legal_accepted_at=now(),privacy_version=? WHERE id='pending'`, legalpolicy.PrivacyVersion)
	require.NoError(t, err)
	for range 2 {
		err = s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error { return s.EnqueueSignup(ctx, tx, "pending") })
		require.NoError(t, err)
	}
	var jobs []string
	require.NoError(t, s.db.NewRaw(`SELECT payload FROM jobs WHERE type=?`, jobregistry.TypeFounderMessage).Scan(ctx, &jobs))
	require.Len(t, jobs, 1)
	require.NotContains(t, jobs[0], "Private")
}
