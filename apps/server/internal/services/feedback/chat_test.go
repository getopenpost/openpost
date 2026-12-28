package feedback

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/legalpolicy"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func TestFounderConversationRoundTrip(t *testing.T) {
	ctx := t.Context()
	db := testdb.New(t)
	_, err := db.ExecContext(ctx, `INSERT INTO users (id,email,username) VALUES ('ana','ana@example.test','ana'),('rui','rui@example.test','rui')`)
	require.NoError(t, err)
	s := NewService(db, Config{Hosted: true}, nil)
	starters, sent := 0, 0
	failed := true
	s.chat = testChatDiscord(t, func(w http.ResponseWriter, r *http.Request) {
		path := strings.TrimPrefix(r.URL.Path, "/api/v10/channels/")
		switch {
		case path == "10/messages":
			starters++
			fmt.Fprintf(w, `{"channel_id":"10","id":"%d"}`, 30+starters)
		case strings.HasSuffix(path, "/threads"):
			fmt.Fprintf(w, `{"parent_id":"10","type":11,"id":"%s"}`, strings.Split(path, "/")[2])
		case r.Method == "PUT" && strings.HasSuffix(path, "/thread-members/20"):
			w.WriteHeader(204)
		case r.Method == "POST":
			data, err := io.ReadAll(r.Body)
			require.NoError(t, err)
			require.NotContains(t, string(data), "@example.test")
			if failed {
				failed = false
				w.WriteHeader(503)
				return
			}
			sent++
			thread := strings.Split(path, "/")[0]
			if thread == "31" {
				require.Contains(t, string(data), "ana")
			} else {
				require.Contains(t, string(data), "rui")
			}
			fmt.Fprintf(w, `{"channel_id":"%s","id":"%d"}`, thread, sent+40)
		case path == "31/messages":
			if r.URL.Query().Get("after") == "51" {
				fmt.Fprint(w, "[]")
				return
			}
			fmt.Fprint(w, `[{"id":"51","channel_id":"31","author":{"id":"20"},"content":"Yes, you can.","timestamp":"2026-04-04T10:00:00Z"}]`)
		case path == "32/messages":
			w.WriteHeader(503)
		default:
			t.Fatalf("unexpected Discord request %s", path)
		}
	})
	for index, user := range []string{"ana", "ana", "rui"} {
		report := Report{UserID: user, Category: "question", Message: "Can I edit it?"}
		key := uuid.NewString()
		require.NoError(t, s.EnqueueChat(ctx, key, report))
		require.NoError(t, s.EnqueueChat(ctx, key, report))
		report.Message = "Changed"
		require.ErrorIs(t, s.EnqueueChat(ctx, key, report), ErrChatConflict)
		page, err := s.Conversation(ctx, user, 0)
		require.NoError(t, err)
		require.Equal(t, "queued", page.Messages[len(page.Messages)-1].Status)
		var jobs []string
		require.NoError(t, db.NewRaw(`SELECT j.payload FROM jobs j JOIN founder_messages m ON m.job_id=j.id WHERE j.type=? ORDER BY m.id`, jobregistry.TypeFounderMessage).Scan(ctx, &jobs))
		require.Len(t, jobs, index+1)
		payload := jobs[index]
		require.NotContains(t, payload, "Can I")
		if index == 0 {
			require.Error(t, s.DeliverChat(ctx, payload))
		}
		require.NoError(t, s.DeliverChat(ctx, payload))
		require.NoError(t, s.DeliverChat(ctx, payload))
	}
	require.Equal(t, 2, starters)
	require.Equal(t, 3, sent)
	require.Error(t, s.SyncChat(ctx), "Rui's thread fails independently")
	page, err := s.Conversation(ctx, "ana", 0)
	require.NoError(t, err)
	require.Len(t, page.Messages, 3)
	require.Equal(t, "sent", page.Messages[0].Status)
	require.True(t, page.Messages[2].FromFounder)
	require.Equal(t, "Yes, you can.", page.Messages[2].Text)
	id, err := strconv.ParseInt(page.Messages[2].ID, 10, 64)
	require.NoError(t, err)
	require.NoError(t, s.MarkRead(ctx, "rui", id))
	unread, err := s.Unread(ctx, "ana")
	require.NoError(t, err)
	require.True(t, unread)
	require.NoError(t, s.MarkRead(ctx, "ana", id))
	unread, err = s.Unread(ctx, "ana")
	require.NoError(t, err)
	require.False(t, unread)
	page, err = s.Conversation(ctx, "rui", 0)
	require.NoError(t, err)
	require.Len(t, page.Messages, 1)
	_, err = db.ExecContext(ctx, `UPDATE founder_conversations SET next_sync_at=now() WHERE user_id='ana'`)
	require.NoError(t, err)
	require.NoError(t, s.SyncChat(ctx))
	s.chat.channelID = "11"
	require.ErrorIs(t, s.EnqueueChat(ctx, uuid.NewString(), Report{UserID: "ana", Category: "bug", Message: "Private"}), ErrChatConflict)
	_, err = db.ExecContext(ctx, `DELETE FROM users WHERE id='ana'`)
	require.NoError(t, err)
	page, err = s.Conversation(ctx, "ana", 0)
	require.NoError(t, err)
	require.Empty(t, page.Messages)
}

func TestFounderHistoryKeepsPagesAndReadReceiptsSeparate(t *testing.T) {
	ctx, db := t.Context(), testdb.New(t)
	service := NewService(db, Config{Hosted: true}, nil)
	service.ConfigureChat("test", "10", "20")
	_, err := db.ExecContext(ctx, `INSERT INTO users (id,email,username) VALUES ('ana','ana@example.test','ana')`)
	require.NoError(t, err)
	require.NoError(t, service.EnqueueChat(ctx, uuid.NewString(), Report{UserID: "ana", Category: "bug", Message: "First message"}))
	_, err = db.ExecContext(ctx, `UPDATE jobs SET status='failed' WHERE type=?`, jobregistry.TypeFounderMessage)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO founder_messages (user_id,from_founder,body,discord_id)
 SELECT 'ana',true,'Reply '||n,n::text FROM generate_series(1,51) AS replies(n) ORDER BY replies.n`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `UPDATE founder_conversations SET last_reply=(SELECT max(id) FROM founder_messages) WHERE user_id='ana'`)
	require.NoError(t, err)
	page, err := service.Conversation(ctx, "ana", 0)
	require.NoError(t, err)
	require.Len(t, page.Messages, 50)
	require.True(t, page.HasOlder)
	require.Equal(t, "Reply 2", page.Messages[0].Text)
	require.Equal(t, "Reply 51", page.Messages[49].Text)
	id := func(m FounderChatMessage) int64 {
		n, err := strconv.ParseInt(m.ID, 10, 64)
		require.NoError(t, err)
		return n
	}
	older, err := service.Conversation(ctx, "ana", id(page.Messages[0]))
	require.NoError(t, err)
	require.Len(t, older.Messages, 2)
	require.False(t, older.HasOlder)
	require.Equal(t, "failed", older.Messages[0].Status)
	require.Equal(t, "Reply 1", older.Messages[1].Text)
	require.NoError(t, service.MarkRead(ctx, "ana", id(page.Messages[48])))
	unread, err := service.Unread(ctx, "ana")
	require.NoError(t, err)
	require.True(t, unread, "an unseen new reply must remain unread")
	require.NoError(t, service.MarkRead(ctx, "ana", id(page.Messages[49])))
	require.NoError(t, service.MarkRead(ctx, "ana", id(older.Messages[1])))
	unread, err = service.Unread(ctx, "ana")
	require.NoError(t, err)
	require.False(t, unread, "a delayed receipt cannot move the read marker back")
}

func TestFounderCanWriteFirstAfterSignup(t *testing.T) {
	ctx := t.Context()
	db := testdb.New(t)
	_, err := db.ExecContext(ctx, `INSERT INTO users (id,email,username,display_name,email_verified_at,created_at,privacy_version,legal_accepted_at)
		VALUES ('ana','ana@example.test','ana','Ana Dias',now(),'2026-01-01T00:00:00Z',?,now()), ('rui','rui@example.test','rui','Rui',NULL,now(),?,now())`, legalpolicy.PrivacyVersion, legalpolicy.PrivacyVersion)
	require.NoError(t, err)
	s := NewService(db, Config{Hosted: true, OwnerInbox: true, PublicURL: "https://app.example.test/"}, nil)
	signup := func(user string) error {
		return db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error { return s.EnqueueSignup(ctx, tx, user) })
	}
	require.NoError(t, signup("ana")) // Not configured.
	starters, threads, messages := 0, 0, 0
	s.chat = testChatDiscord(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + strings.TrimPrefix(r.URL.Path, "/api/v10/channels/") {
		case "POST 10/messages":
			starters++
			data, err := io.ReadAll(r.Body)
			require.NoError(t, err)
			var post struct {
				Content  string
				Mentions discordMentions `json:"allowed_mentions"`
			}
			require.NoError(t, json.Unmarshal(data, &post))
			require.Contains(t, post.Content, "Ana Dias")
			require.Contains(t, post.Content, "ana@example.test")
			require.Contains(t, post.Content, "@ana")
			require.Contains(t, post.Content, "[View customer](https://app.example.test/settings?tab=owner&section=customers&user=ana)")
			require.Contains(t, post.Content, "<t:1767225600:f>")
			require.NotContains(t, post.Content, "rui")
			require.Equal(t, []string{}, post.Mentions.Parse)
			fmt.Fprint(w, `{"channel_id":"10","id":"31"}`)
		case "POST 10/messages/31/threads":
			threads++
			var topic struct{ Name string }
			require.NoError(t, json.NewDecoder(r.Body).Decode(&topic))
			require.Contains(t, topic.Name, "Ana Dias")
			require.NotContains(t, topic.Name, "@")
			if threads == 1 {
				w.WriteHeader(503)
				return
			}
			fmt.Fprint(w, `{"parent_id":"10","type":11,"id":"31"}`)
		case "PUT 31/thread-members/20":
			w.WriteHeader(204)
		case "GET 31/messages":
			fmt.Fprint(w, `[{"id":"51","channel_id":"31","author":{"id":"20"},"content":"How's it going?","timestamp":"2026-04-04T10:00:00Z"}]`)
		case "POST 31/messages":
			messages++
			fmt.Fprint(w, `{"channel_id":"31","id":"52"}`)
		default:
			t.Fatalf("unexpected Discord request %s %s", r.Method, r.URL.Path)
		}
	})
	require.NoError(t, signup("rui"))
	require.NoError(t, signup("ana"))
	require.NoError(t, signup("ana"))
	var jobs []string
	require.NoError(t, db.NewRaw(`SELECT payload FROM jobs WHERE type=?`, jobregistry.TypeFounderMessage).Scan(ctx, &jobs))
	require.Len(t, jobs, 1)
	require.NotContains(t, jobs[0], "ana")
	require.Error(t, s.DeliverChat(ctx, jobs[0]))
	require.NoError(t, s.DeliverChat(ctx, jobs[0]))
	require.NoError(t, s.DeliverChat(ctx, jobs[0]))
	require.Zero(t, messages)
	page, err := s.Conversation(ctx, "ana", 0)
	require.NoError(t, err)
	require.Empty(t, page.Messages)
	require.NoError(t, s.SyncChat(ctx))
	page, err = s.Conversation(ctx, "ana", 0)
	require.NoError(t, err)
	require.Len(t, page.Messages, 1)
	require.True(t, page.Messages[0].FromFounder)
	require.Equal(t, "How's it going?", page.Messages[0].Text)
	for user, want := range map[string]bool{"ana": true, "rui": false} {
		got, err := s.Unread(ctx, user)
		require.NoError(t, err)
		require.Equal(t, want, got)
	}
	require.NoError(t, s.EnqueueChat(ctx, uuid.NewString(), Report{UserID: "ana", Category: "question", Message: "Good!"}))
	var response string
	require.NoError(t, db.NewRaw(`SELECT j.payload FROM jobs j JOIN founder_messages m ON m.job_id=j.id`).Scan(ctx, &response))
	require.NoError(t, s.DeliverChat(ctx, response))
	require.Equal(t, 1, starters)
	require.Equal(t, 2, threads)
	require.Equal(t, 1, messages)
}

func TestFounderCustomerMessageBeatsSignupJob(t *testing.T) {
	for _, revoked := range []bool{false, true} {
		t.Run(fmt.Sprintf("verification_revoked=%t", revoked), func(t *testing.T) {
			ctx, db := t.Context(), testdb.New(t)
			_, err := db.ExecContext(ctx, `INSERT INTO users (id,email,username,display_name,email_verified_at,privacy_version,legal_accepted_at)
				VALUES ('ana','ana@example.test','ana','ana@example.test',now(),?,now())`, legalpolicy.PrivacyVersion)
			require.NoError(t, err)
			s := NewService(db, Config{Hosted: true}, nil)
			var starters, replies int
			s.chat = testChatDiscord(t, func(w http.ResponseWriter, r *http.Request) {
				switch r.Method + " " + strings.TrimPrefix(r.URL.Path, "/api/v10/channels/") {
				case "POST 10/messages":
					starters++
					var post struct{ Content string }
					require.NoError(t, json.NewDecoder(r.Body).Decode(&post))
					require.NotContains(t, post.Content, "View customer")
					if revoked {
						require.NotContains(t, post.Content, "ana@example.test")
					} else {
						require.Contains(t, post.Content, "New Cloud signup** · ana")
						require.Contains(t, post.Content, "ana@example.test")
					}
					fmt.Fprint(w, `{"channel_id":"10","id":"31"}`)
				case "POST 10/messages/31/threads":
					var topic struct{ Name string }
					require.NoError(t, json.NewDecoder(r.Body).Decode(&topic))
					require.NotContains(t, topic.Name, "@")
					if !revoked {
						require.Contains(t, topic.Name, "ana · ")
					}
					fmt.Fprint(w, `{"parent_id":"10","type":11,"id":"31"}`)
				case "PUT 31/thread-members/20":
					w.WriteHeader(204)
				case "POST 31/messages":
					replies++
					data, err := io.ReadAll(r.Body)
					require.NoError(t, err)
					require.NotContains(t, string(data), "ana@example.test")
					fmt.Fprint(w, `{"channel_id":"31","id":"52"}`)
				default:
					t.Fatalf("unexpected Discord request %s %s", r.Method, r.URL.Path)
				}
			})
			require.NoError(t, db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error { return s.EnqueueSignup(ctx, tx, "ana") }))
			var signup, message string
			require.NoError(t, db.NewRaw(`SELECT payload FROM jobs WHERE type=?`, jobregistry.TypeFounderMessage).Scan(ctx, &signup))
			require.NoError(t, s.EnqueueChat(ctx, uuid.NewString(), Report{UserID: "ana", Category: "question", Message: "Hi!"}))
			require.NoError(t, db.NewRaw(`SELECT j.payload FROM jobs j JOIN founder_messages m ON m.job_id=j.id`).Scan(ctx, &message))
			if revoked {
				_, err = db.ExecContext(ctx, "UPDATE users SET email_verified_at=NULL WHERE id='ana'")
				require.NoError(t, err)
			}
			require.NoError(t, s.DeliverChat(ctx, message))
			require.NoError(t, s.DeliverChat(ctx, signup))
			require.Equal(t, 1, starters)
			require.Equal(t, 1, replies)
		})
	}
}
