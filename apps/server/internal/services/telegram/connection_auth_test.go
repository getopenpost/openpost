package telegram

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/botingress"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type fakeBotAPIState struct {
	mu               sync.Mutex
	botID            int64
	botUsername      string
	chats            map[string]string
	chatErrors       map[string]string
	members          map[string]map[int64]string
	admins           map[string][]string
	sentReplies      []map[string]any
	failMethod       string
	failStatus       int
	hangMethod       string
	getChatCnt       int
	getChatMemberCnt int
	getChatAdminsCnt int
}

func newFakeBotAPIServer(t *testing.T, state *fakeBotAPIState) *httptest.Server {
	t.Helper()
	stop := make(chan struct{})
	var closeOnce sync.Once
	stopServer := func() { closeOnce.Do(func() { close(stop) }) }
	t.Cleanup(stopServer)
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method := strings.TrimPrefix(r.URL.Path, "/botlocal-test-token/")
		state.mu.Lock()
		failMethod := state.failMethod
		failStatus := state.failStatus
		hangMethod := state.hangMethod
		state.mu.Unlock()

		if hangMethod == method {
			_, _ = io.Copy(io.Discard, r.Body)
			timer := time.NewTimer(2 * time.Second)
			defer timer.Stop()
			select {
			case <-r.Context().Done():
			case <-stop:
			case <-timer.C:
			}
			return
		}
		if failMethod == method {
			status := failStatus
			if status == 0 {
				status = http.StatusInternalServerError
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(status)
			_, _ = fmt.Fprintf(w, `{"ok":false,"error_code":%d,"description":"provider error"}`, status)
			return
		}

		w.Header().Set("Content-Type", "application/json")
		switch method {
		case "getMe":
			state.mu.Lock()
			botID, botUser := state.botID, state.botUsername
			state.mu.Unlock()
			_, _ = fmt.Fprintf(w, `{"ok":true,"result":{"id":%d,"is_bot":true,"first_name":"OpenPost","username":%q}}`, botID, botUser)
		case "getChat":
			var req struct {
				ChatID string `json:"chat_id"`
			}
			require.NoError(t, json.NewDecoder(r.Body).Decode(&req))
			state.mu.Lock()
			state.getChatCnt++
			errRaw, hasErr := state.chatErrors[req.ChatID]
			raw, ok := state.chats[req.ChatID]
			state.mu.Unlock()
			if hasErr {
				w.WriteHeader(http.StatusBadRequest)
				_, _ = io.WriteString(w, errRaw)
				return
			}
			if !ok {
				w.WriteHeader(http.StatusBadRequest)
				_, _ = io.WriteString(w, `{"ok":false,"error_code":400,"description":"Bad Request: chat not found"}`)
				return
			}
			_, _ = fmt.Fprintf(w, `{"ok":true,"result":%s}`, raw)
		case "getChatMember":
			var req struct {
				ChatID string `json:"chat_id"`
				UserID int64  `json:"user_id"`
			}
			require.NoError(t, json.NewDecoder(r.Body).Decode(&req))
			state.mu.Lock()
			state.getChatMemberCnt++
			raw, ok := state.members[req.ChatID][req.UserID]
			state.mu.Unlock()
			if !ok {
				w.WriteHeader(http.StatusBadRequest)
				_, _ = io.WriteString(w, `{"ok":false,"error_code":400,"description":"Bad Request: user not found"}`)
				return
			}
			_, _ = fmt.Fprintf(w, `{"ok":true,"result":%s}`, raw)
		case "getChatAdministrators":
			var req struct {
				ChatID string `json:"chat_id"`
			}
			require.NoError(t, json.NewDecoder(r.Body).Decode(&req))
			state.mu.Lock()
			state.getChatAdminsCnt++
			explicit, hasExplicit := state.admins[req.ChatID]
			membersMap := state.members[req.ChatID]
			var items []string
			if hasExplicit {
				items = append(items, explicit...)
			} else {
				for _, raw := range membersMap {
					var probe struct {
						Status string `json:"status"`
					}
					if json.Unmarshal([]byte(raw), &probe) == nil && (probe.Status == "creator" || probe.Status == "administrator") {
						items = append(items, raw)
					}
				}
			}
			state.mu.Unlock()
			_, _ = fmt.Fprintf(w, `{"ok":true,"result":[%s]}`, strings.Join(items, ","))
		case "sendMessage":
			var req map[string]any
			require.NoError(t, json.NewDecoder(r.Body).Decode(&req))
			state.mu.Lock()
			state.sentReplies = append(state.sentReplies, req)
			state.mu.Unlock()
			_, _ = io.WriteString(w, `{"ok":true,"result":{"message_id":999}}`)
		default:
			t.Errorf("unexpected Bot API method %q", method)
			http.Error(w, "unexpected method", http.StatusBadRequest)
		}
	}))
}

func seedConnectionWorkspace(t *testing.T, db *bun.DB, userID, workspaceID string) {
	t.Helper()
	now := time.Now().UTC()
	_, err := db.NewInsert().Model(&models.User{ID: userID, Email: userID + "@example.test", CreatedAt: now}).On("CONFLICT DO NOTHING").Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: workspaceID, Name: workspaceID, CreatedAt: now}).On("CONFLICT DO NOTHING").Exec(t.Context())
	require.NoError(t, err)
}

func drainBotIngressJobs(t *testing.T, db *bun.DB, ingress *botingress.Service) []error {
	t.Helper()
	var jobs []models.Job
	require.NoError(t, db.NewSelect().Model(&jobs).Where("type = ?", jobregistry.TypeBotIngress).Order("created_at ASC").Scan(t.Context()))
	errs := make([]error, 0, len(jobs))
	for _, job := range jobs {
		errs = append(errs, ingress.HandleJob(t.Context(), job.Type, job.Payload))
	}
	return errs
}

func postWebhookUpdate(t *testing.T, e *echo.Echo, body string) int {
	t.Helper()
	return postWebhookUpdateWithContext(t.Context(), e, body)
}

func postWebhookUpdateWithContext(ctx context.Context, e *echo.Echo, body string) int {
	req := httptest.NewRequestWithContext(ctx, http.MethodPost, WebhookPath, strings.NewReader(body))
	req.Header.Set(WebhookSecretHeader, testWebhookSecret)
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	return rec.Code
}

const (
	testWebhookSecret = "local-webhook-secret"
	testBotID         = int64(77)
	testAdminBotJSON  = `{"status":"administrator","user":{"id":77,"is_bot":true,"first_name":"OpenPost","username":"openpost_bot"},"can_be_edited":false,"is_anonymous":false,"can_manage_chat":true,"can_delete_messages":false,"can_manage_video_chats":false,"can_restrict_members":false,"can_promote_members":false,"can_change_info":false,"can_invite_users":false,"can_post_messages":true,"can_post_stories":false,"can_edit_stories":false,"can_delete_stories":false}`
	testAdminUserJSON = `{"status":"administrator","user":{"id":5002,"is_bot":false,"first_name":"Admin","username":"group_admin"},"can_be_edited":false,"is_anonymous":false,"can_manage_chat":true,"can_delete_messages":true,"can_manage_video_chats":false,"can_restrict_members":false,"can_promote_members":false,"can_change_info":false,"can_invite_users":false,"can_post_stories":false,"can_edit_stories":false,"can_delete_stories":false}`
	testCreatorJSON   = `{"status":"creator","user":{"id":5003,"is_bot":false,"first_name":"Founder","username":"group_owner"},"is_anonymous":false}`
)

func setupTelegramConnectionTest(t *testing.T, state *fakeBotAPIState) (*bun.DB, *Service, *botingress.Service, *echo.Echo, *httptest.Server) {
	t.Helper()
	db := testdb.New(t)
	seedConnectionWorkspace(t, db, "user-1", "ws-1")
	server := newFakeBotAPIServer(t, state)
	api := NewHTTPBotAPI("local-test-token", server.Client())
	api.baseURL = server.URL
	service := NewService(db, api, "openpost_bot", testWebhookSecret)
	service.SetProviderReadiness(webhookReadiness{})
	ingress := botingress.New(db, []byte("test-signing-key"))
	require.NoError(t, ingress.RegisterProcessor("telegram", service))
	e := echo.New()
	service.RegisterWebhook(e, ingress)
	return db, service, ingress, e, server
}

func TestOrdinaryGroupMemberCannotConnectSupergroup(t *testing.T) {
	t.Parallel()
	const (
		chatID   = "-100123456"
		memberID = int64(5001)
		adminID  = int64(5002)
	)
	state := &fakeBotAPIState{
		botID:       testBotID,
		botUsername: "openpost_bot",
		chats: map[string]string{
			chatID: `{"id":-100123456,"type":"supergroup","title":"Founders Group","permissions":{"can_send_messages":true}}`,
		},
		members: map[string]map[int64]string{
			chatID: {
				testBotID: testAdminBotJSON,
				memberID:  `{"status":"member","user":{"id":5001,"is_bot":false,"first_name":"Regular","username":"regular_member"}}`,
				adminID:   testAdminUserJSON,
			},
		},
	}
	db, _, ingress, e, server := setupTelegramConnectionTest(t, state)
	defer server.Close()
	ctx := t.Context()

	issued, err := ingress.IssueNonce(ctx, botingress.IssueNonceInput{
		Provider: "telegram", WorkspaceID: "ws-1", CreatedByUserID: "user-1", ExpectedSubjectReference: chatID,
	})
	require.NoError(t, err)

	memberUpdate := fmt.Sprintf(
		`{"update_id":101,"message":{"message_id":10,"date":1750000000,"from":{"id":%d,"is_bot":false,"first_name":"Regular","username":"regular_member"},"chat":{"id":%s,"type":"supergroup","title":"Founders Group"},"text":"/connect %s"}}`,
		memberID, chatID, issued.Credential,
	)
	require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, memberUpdate))
	drainBotIngressJobs(t, db, ingress)

	accounts, err := db.NewSelect().Model((*models.SocialAccount)(nil)).Count(ctx)
	require.NoError(t, err)
	require.Zero(t, accounts, "ordinary member must not create a social account")

	connections, err := db.NewSelect().Model((*models.TelegramConnection)(nil)).Count(ctx)
	require.NoError(t, err)
	require.Zero(t, connections, "ordinary member must not create a telegram connection")

	var nonce models.BotConnectionNonce
	require.NoError(t, db.NewSelect().Model(&nonce).Where("id = ?", issued.ID).Scan(ctx))
	require.True(t, nonce.ConsumedAt.IsZero(), "refused non-admin attempt must not consume the connection code")

	require.Len(t, state.sentReplies, 1)
	require.Equal(t, chatID, state.sentReplies[0]["chat_id"])
	require.Equal(t, replyOnlyAdminsCanConnect, state.sentReplies[0]["text"])
	require.NotContains(t, state.sentReplies[0]["text"], issued.Credential)

	// The same code must still work when an administrator posts it.
	adminUpdate := fmt.Sprintf(
		`{"update_id":102,"message":{"message_id":11,"date":1750000001,"from":{"id":%d,"is_bot":false,"first_name":"Admin","username":"group_admin"},"chat":{"id":%s,"type":"supergroup","title":"Founders Group"},"text":"/connect %s"}}`,
		adminID, chatID, issued.Credential,
	)
	require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, adminUpdate))
	drainBotIngressJobs(t, db, ingress)

	var connection models.TelegramConnection
	require.NoError(t, db.NewSelect().Model(&connection).Where("chat_id = ?", chatID).Scan(ctx))
	require.Equal(t, "ws-1", connection.WorkspaceID)
	require.Equal(t, "5002", connection.ConnectedByActor)
	require.Equal(t, ActorKindUser, connection.ConnectedByKind)
}

func TestTelegramWebhookAuthorizationMatrix(t *testing.T) {
	t.Parallel()

	refusedMembers := []struct {
		name       string
		userID     int64
		memberJSON string
	}{
		{
			name:       "restricted",
			userID:     6001,
			memberJSON: `{"status":"restricted","user":{"id":6001,"is_bot":false,"first_name":"Restricted"},"is_member":true,"can_send_messages":true}`,
		},
		{
			name:       "left",
			userID:     6002,
			memberJSON: `{"status":"left","user":{"id":6002,"is_bot":false,"first_name":"Left"}}`,
		},
		{
			name:       "kicked",
			userID:     6003,
			memberJSON: `{"status":"kicked","user":{"id":6003,"is_bot":false,"first_name":"Kicked"},"until_date":0}`,
		},
		{
			name:       "administrator without can_manage_chat",
			userID:     6004,
			memberJSON: `{"status":"administrator","user":{"id":6004,"is_bot":false,"first_name":"NoManage"},"can_be_edited":false,"is_anonymous":false,"can_manage_chat":false}`,
		},
	}

	for _, tc := range refusedMembers {
		t.Run("refuses_"+tc.name, func(t *testing.T) {
			t.Parallel()
			const chatID = "-100222333"
			state := &fakeBotAPIState{
				botID:       testBotID,
				botUsername: "openpost_bot",
				chats: map[string]string{
					chatID: `{"id":-100222333,"type":"supergroup","title":"Team","permissions":{"can_send_messages":true}}`,
				},
				members: map[string]map[int64]string{
					chatID: {
						testBotID: testAdminBotJSON,
						tc.userID: tc.memberJSON,
					},
				},
			}
			db, _, ingress, e, server := setupTelegramConnectionTest(t, state)
			defer server.Close()
			ctx := t.Context()

			issued, err := ingress.IssueNonce(ctx, botingress.IssueNonceInput{
				Provider: "telegram", WorkspaceID: "ws-1", CreatedByUserID: "user-1", ExpectedSubjectReference: chatID,
			})
			require.NoError(t, err)

			body := fmt.Sprintf(
				`{"update_id":201,"message":{"message_id":20,"date":1750000000,"from":{"id":%d,"is_bot":false,"first_name":"User"},"chat":{"id":%s,"type":"supergroup","title":"Team"},"text":"/connect %s"}}`,
				tc.userID, chatID, issued.Credential,
			)
			require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, body))
			drainBotIngressJobs(t, db, ingress)

			count, err := db.NewSelect().Model((*models.TelegramConnection)(nil)).Count(ctx)
			require.NoError(t, err)
			require.Zero(t, count)

			var nonce models.BotConnectionNonce
			require.NoError(t, db.NewSelect().Model(&nonce).Where("id = ?", issued.ID).Scan(ctx))
			require.True(t, nonce.ConsumedAt.IsZero(), "code must remain usable after refusal")
		})
	}

	t.Run("accepts_creator", func(t *testing.T) {
		t.Parallel()
		const chatID = "-100333444"
		state := &fakeBotAPIState{
			botID:       testBotID,
			botUsername: "openpost_bot",
			chats: map[string]string{
				chatID: `{"id":-100333444,"type":"supergroup","title":"Founders","permissions":{"can_send_messages":true}}`,
			},
			members: map[string]map[int64]string{
				chatID: {testBotID: testAdminBotJSON, 5003: testCreatorJSON},
			},
		}
		db, _, ingress, e, server := setupTelegramConnectionTest(t, state)
		defer server.Close()
		ctx := t.Context()

		issued, err := ingress.IssueNonce(ctx, botingress.IssueNonceInput{
			Provider: "telegram", WorkspaceID: "ws-1", CreatedByUserID: "user-1", ExpectedSubjectReference: chatID,
		})
		require.NoError(t, err)
		body := fmt.Sprintf(
			`{"update_id":301,"message":{"message_id":30,"date":1750000000,"from":{"id":5003,"is_bot":false,"first_name":"Founder"},"chat":{"id":%s,"type":"supergroup","title":"Founders"},"text":"/connect %s"}}`,
			chatID, issued.Credential,
		)
		require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, body))
		drainBotIngressJobs(t, db, ingress)

		var conn models.TelegramConnection
		require.NoError(t, db.NewSelect().Model(&conn).Where("chat_id = ?", chatID).Scan(ctx))
		require.Equal(t, "5003", conn.ConnectedByActor)
		require.Equal(t, ActorKindUser, conn.ConnectedByKind)
	})

	t.Run("accepts_anonymous_administrator", func(t *testing.T) {
		t.Parallel()
		const chatID = "-100444555"
		state := &fakeBotAPIState{
			botID:       testBotID,
			botUsername: "openpost_bot",
			chats: map[string]string{
				chatID: `{"id":-100444555,"type":"supergroup","title":"Anon Group","permissions":{"can_send_messages":true}}`,
			},
			members: map[string]map[int64]string{
				chatID: {testBotID: testAdminBotJSON},
			},
		}
		db, _, ingress, e, server := setupTelegramConnectionTest(t, state)
		defer server.Close()
		ctx := t.Context()

		issued, err := ingress.IssueNonce(ctx, botingress.IssueNonceInput{
			Provider: "telegram", WorkspaceID: "ws-1", CreatedByUserID: "user-1", ExpectedSubjectReference: chatID,
		})
		require.NoError(t, err)
		// Telegram sends sender_chat == chat and from == @GroupAnonymousBot (1087968824) for anonymous admins.
		body := fmt.Sprintf(
			`{"update_id":302,"message":{"message_id":31,"date":1750000000,"from":{"id":1087968824,"is_bot":true,"first_name":"Group","username":"GroupAnonymousBot"},"sender_chat":{"id":%s,"type":"supergroup","title":"Anon Group"},"chat":{"id":%s,"type":"supergroup","title":"Anon Group"},"text":"/connect %s"}}`,
			chatID, chatID, issued.Credential,
		)
		require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, body))
		drainBotIngressJobs(t, db, ingress)

		var conn models.TelegramConnection
		require.NoError(t, db.NewSelect().Model(&conn).Where("chat_id = ?", chatID).Scan(ctx))
		require.Equal(t, "anonymous:"+chatID, conn.ConnectedByActor)
		require.Equal(t, ActorKindAnonymousAdmin, conn.ConnectedByKind)
	})

	t.Run("accepts_channel_post", func(t *testing.T) {
		t.Parallel()
		const chatID = "-100555666"
		state := &fakeBotAPIState{
			botID:       testBotID,
			botUsername: "openpost_bot",
			chats: map[string]string{
				chatID: `{"id":-100555666,"type":"channel","title":"Announcements"}`,
			},
			members: map[string]map[int64]string{
				chatID: {testBotID: testAdminBotJSON},
			},
		}
		db, _, ingress, e, server := setupTelegramConnectionTest(t, state)
		defer server.Close()
		ctx := t.Context()

		issued, err := ingress.IssueNonce(ctx, botingress.IssueNonceInput{
			Provider: "telegram", WorkspaceID: "ws-1", CreatedByUserID: "user-1", ExpectedSubjectReference: chatID,
		})
		require.NoError(t, err)
		body := fmt.Sprintf(
			`{"update_id":303,"channel_post":{"message_id":32,"date":1750000000,"sender_chat":{"id":%s,"type":"channel","title":"Announcements"},"chat":{"id":%s,"type":"channel","title":"Announcements"},"text":"/connect %s"}}`,
			chatID, chatID, issued.Credential,
		)
		require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, body))
		drainBotIngressJobs(t, db, ingress)

		var conn models.TelegramConnection
		require.NoError(t, db.NewSelect().Model(&conn).Where("chat_id = ?", chatID).Scan(ctx))
		require.Equal(t, "channel:"+chatID, conn.ConnectedByActor)
		require.Equal(t, ActorKindChannelPost, conn.ConnectedByKind)
	})

	t.Run("refuses_automatic_forward_foreign_sender_chat_forwarded_edited_and_private", func(t *testing.T) {
		t.Parallel()
		const (
			groupID   = "-100666777"
			channelID = "-100888999"
		)
		state := &fakeBotAPIState{
			botID:       testBotID,
			botUsername: "openpost_bot",
			chats: map[string]string{
				groupID:   `{"id":-100666777,"type":"supergroup","title":"Discussion","permissions":{"can_send_messages":true}}`,
				channelID: `{"id":-100888999,"type":"channel","title":"Linked Channel"}`,
			},
			members: map[string]map[int64]string{
				groupID:   {testBotID: testAdminBotJSON, 5002: testAdminUserJSON},
				channelID: {testBotID: testAdminBotJSON},
			},
		}
		db, _, ingress, e, server := setupTelegramConnectionTest(t, state)
		defer server.Close()
		ctx := t.Context()

		issued, err := ingress.IssueNonce(ctx, botingress.IssueNonceInput{
			Provider: "telegram", WorkspaceID: "ws-1", CreatedByUserID: "user-1", ExpectedSubjectReference: groupID,
		})
		require.NoError(t, err)
		code := issued.Credential

		rejectedUpdates := []struct {
			name string
			body string
		}{
			{
				name: "linked_channel_automatic_forward",
				body: fmt.Sprintf(`{"update_id":401,"message":{"message_id":41,"date":1750000000,"from":{"id":777000,"is_bot":false,"first_name":"Telegram"},"sender_chat":{"id":%s,"type":"channel","title":"Linked Channel"},"chat":{"id":%s,"type":"supergroup","title":"Discussion"},"is_automatic_forward":true,"text":"/connect %s"}}`, channelID, groupID, code),
			},
			{
				name: "sent_on_behalf_of_another_channel",
				body: fmt.Sprintf(`{"update_id":402,"message":{"message_id":42,"date":1750000000,"from":{"id":136817688,"is_bot":true,"first_name":"Channel","username":"Channel_Bot"},"sender_chat":{"id":%s,"type":"channel","title":"External Channel"},"chat":{"id":%s,"type":"supergroup","title":"Discussion"},"text":"/connect %s"}}`, channelID, groupID, code),
			},
			{
				name: "forwarded_message_forward_origin",
				body: fmt.Sprintf(`{"update_id":403,"message":{"message_id":43,"date":1750000000,"from":{"id":5002,"is_bot":false,"first_name":"Admin"},"chat":{"id":%s,"type":"supergroup","title":"Discussion"},"forward_origin":{"type":"user","date":1749999999,"sender_user":{"id":5002,"is_bot":false,"first_name":"Admin"}},"text":"/connect %s"}}`, groupID, code),
			},
			{
				name: "edited_message",
				body: fmt.Sprintf(`{"update_id":404,"edited_message":{"message_id":44,"date":1750000000,"edit_date":1750000010,"from":{"id":5002,"is_bot":false,"first_name":"Admin"},"chat":{"id":%s,"type":"supergroup","title":"Discussion"},"text":"/connect %s"}}`, groupID, code),
			},
			{
				name: "edited_channel_post",
				body: fmt.Sprintf(`{"update_id":405,"edited_channel_post":{"message_id":45,"date":1750000000,"edit_date":1750000010,"chat":{"id":%s,"type":"channel","title":"Linked Channel"},"text":"/connect %s"}}`, channelID, code),
			},
			{
				name: "channel_post_foreign_sender_chat",
				body: fmt.Sprintf(`{"update_id":406,"channel_post":{"message_id":46,"date":1750000000,"sender_chat":{"id":%s,"type":"channel","title":"Other"},"chat":{"id":%s,"type":"channel","title":"Linked Channel"},"text":"/connect %s"}}`, groupID, channelID, code),
			},
			{
				name: "private_chat",
				body: fmt.Sprintf(`{"update_id":407,"message":{"message_id":47,"date":1750000000,"from":{"id":5002,"is_bot":false,"first_name":"Admin"},"chat":{"id":5002,"type":"private"},"text":"/connect %s"}}`, code),
			},
		}

		for _, tc := range rejectedUpdates {
			require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, tc.body), tc.name)
		}
		drainBotIngressJobs(t, db, ingress)

		connections, err := db.NewSelect().Model((*models.TelegramConnection)(nil)).Count(ctx)
		require.NoError(t, err)
		require.Zero(t, connections)

		var nonce models.BotConnectionNonce
		require.NoError(t, db.NewSelect().Model(&nonce).Where("id = ?", issued.ID).Scan(ctx))
		require.True(t, nonce.ConsumedAt.IsZero(), "rejected message shapes must leave the code usable")
		require.Empty(t, state.sentReplies, "rejected message shapes should not spam replies")
	})
}

func TestTelegramBotAPIErrorAndTimeoutRefuseWithoutConsumingAndAllowRetry(t *testing.T) {
	t.Parallel()
	const chatID = "-100777888"
	state := &fakeBotAPIState{
		botID:       testBotID,
		botUsername: "openpost_bot",
		chats: map[string]string{
			chatID: `{"id":-100777888,"type":"supergroup","title":"Retry Group","permissions":{"can_send_messages":true}}`,
		},
		members: map[string]map[int64]string{
			chatID: {testBotID: testAdminBotJSON, 5002: testAdminUserJSON},
		},
		failMethod: "getChatAdministrators",
		failStatus: http.StatusBadGateway,
	}
	db, _, ingress, e, server := setupTelegramConnectionTest(t, state)
	defer server.Close()
	ctx := t.Context()

	issued, err := ingress.IssueNonce(ctx, botingress.IssueNonceInput{
		Provider: "telegram", WorkspaceID: "ws-1", CreatedByUserID: "user-1", ExpectedSubjectReference: chatID,
	})
	require.NoError(t, err)

	body := fmt.Sprintf(
		`{"update_id":501,"message":{"message_id":51,"date":1750000000,"from":{"id":5002,"is_bot":false,"first_name":"Admin"},"chat":{"id":%s,"type":"supergroup","title":"Retry Group"},"text":"/connect %s"}}`,
		chatID, issued.Credential,
	)

	// Bot API 502 error: returns 503 for retry, does not consume nonce or create account.
	require.Equal(t, http.StatusServiceUnavailable, postWebhookUpdate(t, e, body))
	var nonce models.BotConnectionNonce
	require.NoError(t, db.NewSelect().Model(&nonce).Where("id = ?", issued.ID).Scan(ctx))
	require.True(t, nonce.ConsumedAt.IsZero())

	// Bot API timeout: returns 503 for retry, does not consume nonce.
	state.mu.Lock()
	state.failMethod = ""
	state.hangMethod = "getChatAdministrators"
	state.mu.Unlock()
	timeoutCtx, cancel := context.WithTimeout(ctx, 40*time.Millisecond)
	defer cancel()
	require.Equal(t, http.StatusServiceUnavailable, postWebhookUpdateWithContext(timeoutCtx, e, body))
	require.NoError(t, db.NewSelect().Model(&nonce).Where("id = ?", issued.ID).Scan(ctx))
	require.True(t, nonce.ConsumedAt.IsZero())

	// Once Bot API recovers, retrying the exact same update succeeds.
	state.mu.Lock()
	state.hangMethod = ""
	state.mu.Unlock()
	require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, body))
	drainBotIngressJobs(t, db, ingress)

	var conn models.TelegramConnection
	require.NoError(t, db.NewSelect().Model(&conn).Where("chat_id = ?", chatID).Scan(ctx))
	require.Equal(t, "ws-1", conn.WorkspaceID)
	require.Equal(t, "5002", conn.ConnectedByActor)
}

func TestTelegramProcessRechecksAdminBeforeSavingConnection(t *testing.T) {
	t.Parallel()
	const chatID = "-100999111"
	state := &fakeBotAPIState{
		botID:       testBotID,
		botUsername: "openpost_bot",
		chats: map[string]string{
			chatID: `{"id":-100999111,"type":"supergroup","title":"Demoted Group","permissions":{"can_send_messages":true}}`,
		},
		members: map[string]map[int64]string{
			chatID: {testBotID: testAdminBotJSON, 5002: testAdminUserJSON},
		},
	}
	db, service, ingress, e, server := setupTelegramConnectionTest(t, state)
	defer server.Close()
	ctx := t.Context()

	issued, err := ingress.IssueNonce(ctx, botingress.IssueNonceInput{
		Provider: "telegram", WorkspaceID: "ws-1", CreatedByUserID: "user-1", ExpectedSubjectReference: chatID,
	})
	require.NoError(t, err)

	body := fmt.Sprintf(
		`{"update_id":601,"message":{"message_id":61,"date":1750000000,"from":{"id":5002,"is_bot":false,"first_name":"Admin"},"chat":{"id":%s,"type":"supergroup","title":"Demoted Group"},"text":"/connect %s"}}`,
		chatID, issued.Credential,
	)
	require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, body))

	// Demote the sender before the background worker processes the queued job.
	state.mu.Lock()
	state.members[chatID][5002] = `{"status":"member","user":{"id":5002,"is_bot":false,"first_name":"Demoted"}}`
	state.mu.Unlock()

	errs := drainBotIngressJobs(t, db, ingress)
	require.Len(t, errs, 1)
	require.Error(t, errs[0])

	connections, err := db.NewSelect().Model((*models.TelegramConnection)(nil)).Count(ctx)
	require.NoError(t, err)
	require.Zero(t, connections, "a sender demoted before processing must not connect the chat")

	// Direct saveConnection also refuses an unsealed zero-value proof.
	err = service.saveConnection(ctx, "ws-1", Chat{ID: -100999111, Type: "supergroup", Title: "Demoted Group"}, botingress.VerifiedDestinationAdmin{}, time.Now().UTC(), time.Now().UTC(), time.Now().UTC())
	require.ErrorIs(t, err, ErrNotChatAdmin)
}

func TestTelegramConnectedChatOwnershipDisconnectAndMigration(t *testing.T) {
	t.Parallel()
	const (
		groupID      = "-12345"
		supergroupID = "-1001234500"
	)
	state := &fakeBotAPIState{
		botID:       testBotID,
		botUsername: "openpost_bot",
		chats: map[string]string{
			groupID:      `{"id":-12345,"type":"group","title":"Founders","permissions":{"can_send_messages":true}}`,
			supergroupID: `{"id":-1001234500,"type":"supergroup","title":"Founders","permissions":{"can_send_messages":true}}`,
		},
		members: map[string]map[int64]string{
			groupID: {
				testBotID: testAdminBotJSON,
				5001:      `{"status":"member","user":{"id":5001,"is_bot":false,"first_name":"Member"}}`,
				5002:      testAdminUserJSON,
			},
			supergroupID: {
				testBotID: testAdminBotJSON,
				5001:      `{"status":"member","user":{"id":5001,"is_bot":false,"first_name":"Member"}}`,
				5002:      testAdminUserJSON,
			},
		},
	}
	db, _, ingress, e, server := setupTelegramConnectionTest(t, state)
	defer server.Close()
	ctx := t.Context()
	seedConnectionWorkspace(t, db, "user-2", "ws-2")

	// Workspace 1 connects the basic group via admin 5002.
	ws1Code, err := ingress.IssueNonce(ctx, botingress.IssueNonceInput{
		Provider: "telegram", WorkspaceID: "ws-1", CreatedByUserID: "user-1", ExpectedSubjectReference: groupID,
	})
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, fmt.Sprintf(
		`{"update_id":701,"message":{"message_id":71,"date":1750000000,"from":{"id":5002,"is_bot":false,"first_name":"Admin"},"chat":{"id":%s,"type":"group","title":"Founders"},"text":"/connect %s"}}`,
		groupID, ws1Code.Credential,
	)))
	drainBotIngressJobs(t, db, ingress)

	// Telegram upgrades the group to a supergroup; workspace 1 retains ownership under the new ID.
	require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, fmt.Sprintf(
		`{"update_id":702,"message":{"message_id":72,"date":1750000005,"chat":{"id":%s,"type":"group","title":"Founders"},"migrate_to_chat_id":%s}}`,
		groupID, supergroupID,
	)))
	drainBotIngressJobs(t, db, ingress)

	var conn models.TelegramConnection
	require.NoError(t, db.NewSelect().Model(&conn).Where("chat_id = ?", supergroupID).Scan(ctx))
	require.Equal(t, "ws-1", conn.WorkspaceID)
	require.Equal(t, "supergroup", conn.ChatType)

	// Neither a non-admin nor an admin can move an active connection to workspace 2.
	ws2Code, err := ingress.IssueNonce(ctx, botingress.IssueNonceInput{
		Provider: "telegram", WorkspaceID: "ws-2", CreatedByUserID: "user-2", ExpectedSubjectReference: supergroupID,
	})
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, fmt.Sprintf(
		`{"update_id":703,"message":{"message_id":73,"date":1750000010,"from":{"id":5001,"is_bot":false,"first_name":"Member"},"chat":{"id":%s,"type":"supergroup","title":"Founders"},"text":"/connect %s"}}`,
		supergroupID, ws2Code.Credential,
	)))
	require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, fmt.Sprintf(
		`{"update_id":704,"message":{"message_id":74,"date":1750000011,"from":{"id":5002,"is_bot":false,"first_name":"Admin"},"chat":{"id":%s,"type":"supergroup","title":"Founders"},"text":"/connect %s"}}`,
		supergroupID, ws2Code.Credential,
	)))
	drainBotIngressJobs(t, db, ingress)
	require.NoError(t, db.NewSelect().Model(&conn).Where("chat_id = ?", supergroupID).Scan(ctx))
	require.Equal(t, "ws-1", conn.WorkspaceID)

	// After workspace 1 disconnects, a non-admin still cannot claim it, while a verified admin can connect it to workspace 2.
	_, err = db.NewUpdate().Model((*models.SocialAccount)(nil)).Set("is_active = ?", false).Where("id = ?", conn.SocialAccountID).Exec(ctx)
	require.NoError(t, err)

	ws2Transfer, err := ingress.IssueNonce(ctx, botingress.IssueNonceInput{
		Provider: "telegram", WorkspaceID: "ws-2", CreatedByUserID: "user-2", ExpectedSubjectReference: supergroupID,
	})
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, fmt.Sprintf(
		`{"update_id":705,"message":{"message_id":75,"date":1750000020,"from":{"id":5001,"is_bot":false,"first_name":"Member"},"chat":{"id":%s,"type":"supergroup","title":"Founders"},"text":"/connect %s"}}`,
		supergroupID, ws2Transfer.Credential,
	)))
	drainBotIngressJobs(t, db, ingress)
	require.NoError(t, db.NewSelect().Model(&conn).Where("chat_id = ?", supergroupID).Scan(ctx))
	require.Equal(t, "ws-1", conn.WorkspaceID, "non-admin must not claim even a disconnected chat")

	require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, fmt.Sprintf(
		`{"update_id":706,"message":{"message_id":76,"date":1750000021,"from":{"id":5002,"is_bot":false,"first_name":"Admin"},"chat":{"id":%s,"type":"supergroup","title":"Founders"},"text":"/connect %s"}}`,
		supergroupID, ws2Transfer.Credential,
	)))
	drainBotIngressJobs(t, db, ingress)
	require.NoError(t, db.NewSelect().Model(&conn).Where("chat_id = ?", supergroupID).Scan(ctx))
	require.Equal(t, "ws-2", conn.WorkspaceID)
	require.Equal(t, "5002", conn.ConnectedByActor)
}

func TestTelegramWebhookBoundsBodySizeAndLimitsProbingPerChat(t *testing.T) {
	t.Parallel()
	const chatID = "-100111222"
	state := &fakeBotAPIState{
		botID:       testBotID,
		botUsername: "openpost_bot",
		chats: map[string]string{
			chatID: `{"id":-100111222,"type":"supergroup","title":"Rate Limited","permissions":{"can_send_messages":true}}`,
		},
		members: map[string]map[int64]string{
			chatID: {
				testBotID: testAdminBotJSON,
				5001:      `{"status":"member","user":{"id":5001,"is_bot":false,"first_name":"Member"}}`,
				5002:      testAdminUserJSON,
			},
		},
	}
	db, _, ingress, e, server := setupTelegramConnectionTest(t, state)
	defer server.Close()
	ingress.SetConnectionAttemptLimitForTest(2, 15*time.Minute)

	// Oversized webhook body is rejected before decoding.
	oversized := strings.Repeat("a", botingress.MaxEventBodyBytes+1)
	require.Equal(t, http.StatusRequestEntityTooLarge, postWebhookUpdate(t, e, oversized))

	// Issue a valid unused code so attempts reach the per-sender limiter.
	issued, err := ingress.IssueNonce(t.Context(), botingress.IssueNonceInput{
		Provider: "telegram", WorkspaceID: "ws-1", CreatedByUserID: "user-1", ExpectedSubjectReference: chatID,
	})
	require.NoError(t, err)

	// Two failed attempts from a non-admin exhaust that sender's attempt budget;
	// the third attempt is blocked before calling getChatAdministrators again.
	for i := range 3 {
		body := fmt.Sprintf(
			`{"update_id":%d,"message":{"message_id":%d,"date":1750000000,"from":{"id":5001,"is_bot":false,"first_name":"Member"},"chat":{"id":%s,"type":"supergroup","title":"Rate Limited"},"text":"/connect %s"}}`,
			800+i, 80+i, chatID, issued.Credential,
		)
		require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, body))
	}
	state.mu.Lock()
	adminChecks := state.getChatAdminsCnt
	replies := len(state.sentReplies)
	state.mu.Unlock()
	require.Equal(t, 2, adminChecks)
	require.Equal(t, 2, replies)
	_ = db
}

func TestTelegramBotRemovedAndReaddedKeepsWorkspaceOwnershipAndRequiresAdmin(t *testing.T) {
	t.Parallel()
	const chatID = "-100321321"
	state := &fakeBotAPIState{
		botID:       testBotID,
		botUsername: "openpost_bot",
		chats: map[string]string{
			chatID: `{"id":-100321321,"type":"supergroup","title":"Reinstall Group","permissions":{"can_send_messages":true}}`,
		},
		members: map[string]map[int64]string{
			chatID: {
				testBotID: testAdminBotJSON,
				5001:      `{"status":"member","user":{"id":5001,"is_bot":false,"first_name":"Member"}}`,
				5002:      testAdminUserJSON,
			},
		},
	}
	db, _, ingress, e, server := setupTelegramConnectionTest(t, state)
	defer server.Close()
	ctx := t.Context()
	seedConnectionWorkspace(t, db, "user-2", "ws-2")

	// Workspace 1 connects the supergroup via admin 5002.
	ws1Code, err := ingress.IssueNonce(ctx, botingress.IssueNonceInput{
		Provider: "telegram", WorkspaceID: "ws-1", CreatedByUserID: "user-1", ExpectedSubjectReference: chatID,
	})
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, fmt.Sprintf(
		`{"update_id":901,"message":{"message_id":91,"date":1750000000,"from":{"id":5002,"is_bot":false,"first_name":"Admin"},"chat":{"id":%s,"type":"supergroup","title":"Reinstall Group"},"text":"/connect %s"}}`,
		chatID, ws1Code.Credential,
	)))
	drainBotIngressJobs(t, db, ingress)

	// Bot is kicked and later re-added as administrator.
	require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, fmt.Sprintf(
		`{"update_id":902,"my_chat_member":{"date":1750000100,"chat":{"id":%s,"type":"supergroup","title":"Reinstall Group"},"new_chat_member":{"status":"kicked"}}}`,
		chatID,
	)))
	drainBotIngressJobs(t, db, ingress)
	require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, fmt.Sprintf(
		`{"update_id":903,"my_chat_member":{"date":1750000200,"chat":{"id":%s,"type":"supergroup","title":"Reinstall Group"},"new_chat_member":{"status":"administrator"}}}`,
		chatID,
	)))
	drainBotIngressJobs(t, db, ingress)

	var installation models.TelegramChatInstallation
	require.NoError(t, db.NewSelect().Model(&installation).Where("chat_id = ?", chatID).Scan(ctx))
	require.Equal(t, "administrator", installation.MembershipStatus)

	// Another workspace cannot hijack the chat after re-addition.
	ws2Code, err := ingress.IssueNonce(ctx, botingress.IssueNonceInput{
		Provider: "telegram", WorkspaceID: "ws-2", CreatedByUserID: "user-2", ExpectedSubjectReference: chatID,
	})
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, fmt.Sprintf(
		`{"update_id":904,"message":{"message_id":94,"date":1750000250,"from":{"id":5002,"is_bot":false,"first_name":"Admin"},"chat":{"id":%s,"type":"supergroup","title":"Reinstall Group"},"text":"/connect %s"}}`,
		chatID, ws2Code.Credential,
	)))
	drainBotIngressJobs(t, db, ingress)

	var conn models.TelegramConnection
	require.NoError(t, db.NewSelect().Model(&conn).Where("chat_id = ?", chatID).Scan(ctx))
	require.Equal(t, "ws-1", conn.WorkspaceID)
}
