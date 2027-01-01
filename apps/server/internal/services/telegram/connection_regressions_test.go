package telegram

import (
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/botingress"
	"github.com/stretchr/testify/require"
)

func TestTelegramUsesGetChatAdministratorsWhenBotIsOrdinaryMember(t *testing.T) {
	t.Parallel()
	const (
		chatID  = "-100401401"
		adminID = int64(5002)
	)
	state := &fakeBotAPIState{
		botID:       testBotID,
		botUsername: "openpost_bot",
		chats: map[string]string{
			chatID: `{"id":-100401401,"type":"supergroup","title":"Member Bot Group","permissions":{"can_send_messages":true}}`,
		},
		members: map[string]map[int64]string{
			chatID: {
				// Only the bot's own getChatMember lookup is guaranteed when the bot is an ordinary member.
				testBotID: `{"status":"member","user":{"id":77,"is_bot":true,"first_name":"OpenPost","username":"openpost_bot"}}`,
			},
		},
		admins: map[string][]string{
			chatID: {testAdminUserJSON},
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
		`{"update_id":1101,"message":{"message_id":111,"date":1750000000,"from":{"id":%d,"is_bot":false,"first_name":"Admin"},"chat":{"id":%s,"type":"supergroup","title":"Member Bot Group"},"text":"/connect %s"}}`,
		adminID, chatID, issued.Credential,
	)
	require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, body))
	drainBotIngressJobs(t, db, ingress)

	var conn models.TelegramConnection
	require.NoError(t, db.NewSelect().Model(&conn).Where("chat_id = ?", chatID).Scan(ctx))
	require.Equal(t, "5002", conn.ConnectedByActor)
	state.mu.Lock()
	require.Equal(t, 2, state.getChatCnt, "intake + ProcessConnection should only call GetChat once each")
	require.Equal(t, 2, state.getChatAdminsCnt, "admin verification must use getChatAdministrators")
	require.Equal(t, 1, state.getChatMemberCnt, "getChatMember must only be used for the bot itself")
	state.mu.Unlock()
}

func TestTelegramWrongOrUsedCodeCostsNoProviderCallAndMemberCannotLockOutAdmin(t *testing.T) {
	t.Parallel()
	const (
		chatID   = "-100402402"
		memberID = int64(5001)
		adminID  = int64(5002)
	)
	state := &fakeBotAPIState{
		botID:       testBotID,
		botUsername: "openpost_bot",
		chats: map[string]string{
			chatID: `{"id":-100402402,"type":"supergroup","title":"No Lockout","permissions":{"can_send_messages":true}}`,
		},
		members: map[string]map[int64]string{
			chatID: {
				testBotID: testAdminBotJSON,
				memberID:  `{"status":"member","user":{"id":5001,"is_bot":false,"first_name":"Member"}}`,
				adminID:   testAdminUserJSON,
			},
		},
	}
	db, _, ingress, e, server := setupTelegramConnectionTest(t, state)
	defer server.Close()
	ctx := t.Context()
	ingress.SetConnectionAttemptLimitForTest(2, 15*time.Minute)

	// Bogus code must make zero Telegram API calls (no getChat, no getChatAdministrators, no getChatMember, no sendMessage).
	badBody := fmt.Sprintf(
		`{"update_id":1201,"message":{"message_id":121,"date":1750000000,"from":{"id":%d,"is_bot":false,"first_name":"Member"},"chat":{"id":%s,"type":"supergroup","title":"No Lockout"},"text":"/connect opbn1.invalid.sig"}}`,
		memberID, chatID,
	)
	require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, badBody))
	state.mu.Lock()
	chatCallsAfterBad := state.getChatCnt
	adminCallsAfterBad := state.getChatAdminsCnt
	memberChecksAfterBad := state.getChatMemberCnt
	repliesAfterBad := len(state.sentReplies)
	state.mu.Unlock()
	require.Zero(t, chatCallsAfterBad, "wrong code must cost no getChat call")
	require.Zero(t, adminCallsAfterBad, "wrong code must cost no getChatAdministrators call")
	require.Zero(t, memberChecksAfterBad, "wrong code must cost no getChatMember call")
	require.Zero(t, repliesAfterBad, "wrong code must not send a Telegram reply")

	// Member exhausts their own attempt limit with a real unused code.
	issued, err := ingress.IssueNonce(ctx, botingress.IssueNonceInput{
		Provider: "telegram", WorkspaceID: "ws-1", CreatedByUserID: "user-1", ExpectedSubjectReference: chatID,
	})
	require.NoError(t, err)
	for i := range 3 {
		memberBody := fmt.Sprintf(
			`{"update_id":%d,"message":{"message_id":%d,"date":1750000000,"from":{"id":%d,"is_bot":false,"first_name":"Member"},"chat":{"id":%s,"type":"supergroup","title":"No Lockout"},"text":"/connect %s"}}`,
			1210+i, 130+i, memberID, chatID, issued.Credential,
		)
		require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, memberBody))
	}

	// An administrator in the same chat must NOT be locked out by the member's failures.
	adminBody := fmt.Sprintf(
		`{"update_id":1220,"message":{"message_id":140,"date":1750000005,"from":{"id":%d,"is_bot":false,"first_name":"Admin"},"chat":{"id":%s,"type":"supergroup","title":"No Lockout"},"text":"/connect %s"}}`,
		adminID, chatID, issued.Credential,
	)
	require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, adminBody))
	drainBotIngressJobs(t, db, ingress)

	var conn models.TelegramConnection
	require.NoError(t, db.NewSelect().Model(&conn).Where("chat_id = ?", chatID).Scan(ctx))
	require.Equal(t, "ws-1", conn.WorkspaceID)
	require.Equal(t, "5002", conn.ConnectedByActor)

	// Re-sending the already-used code must also cost zero Telegram API calls.
	state.mu.Lock()
	chatBeforeUsed, adminBeforeUsed, repliesBeforeUsed := state.getChatCnt, state.getChatAdminsCnt, len(state.sentReplies)
	state.mu.Unlock()
	usedBody := fmt.Sprintf(
		`{"update_id":1221,"message":{"message_id":141,"date":1750000006,"from":{"id":%d,"is_bot":false,"first_name":"Admin"},"chat":{"id":%s,"type":"supergroup","title":"No Lockout"},"text":"/connect %s"}}`,
		adminID, chatID, issued.Credential,
	)
	require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, usedBody))
	state.mu.Lock()
	require.Equal(t, chatBeforeUsed, state.getChatCnt, "used code must cost no getChat call")
	require.Equal(t, adminBeforeUsed, state.getChatAdminsCnt, "used code must cost no getChatAdministrators call")
	require.Equal(t, repliesBeforeUsed, len(state.sentReplies), "used code must not send a Telegram reply")
	state.mu.Unlock()
}

func TestTelegramRecoverableProcessRefusalReleasesCodeForRetryAfterFix(t *testing.T) {
	t.Parallel()
	const (
		chatID  = "-100403403"
		adminID = int64(5002)
	)
	state := &fakeBotAPIState{
		botID:       testBotID,
		botUsername: "openpost_bot",
		chats: map[string]string{
			chatID: `{"id":-100403403,"type":"supergroup","title":"Fixable Bot","permissions":{"can_send_messages":false}}`,
		},
		members: map[string]map[int64]string{
			chatID: {
				// Bot is an ordinary member and group disallows sending messages.
				testBotID: `{"status":"member","user":{"id":77,"is_bot":true,"first_name":"OpenPost","username":"openpost_bot"}}`,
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

	first := fmt.Sprintf(
		`{"update_id":1301,"message":{"message_id":151,"date":1750000000,"from":{"id":%d,"is_bot":false,"first_name":"Admin"},"chat":{"id":%s,"type":"supergroup","title":"Fixable Bot"},"text":"/connect %s"}}`,
		adminID, chatID, issued.Credential,
	)
	require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, first))
	drainBotIngressJobs(t, db, ingress)

	// Connection refused because bot lacks permission; code must be released for retry after fix.
	var nonce models.BotConnectionNonce
	require.NoError(t, db.NewSelect().Model(&nonce).Where("id = ?", issued.ID).Scan(ctx))
	require.True(t, nonce.ConsumedAt.IsZero(), "recoverable processing refusal must release the code")

	// Admin promotes the bot and posts the exact same code again.
	state.mu.Lock()
	state.members[chatID][testBotID] = testAdminBotJSON
	state.mu.Unlock()

	second := fmt.Sprintf(
		`{"update_id":1302,"message":{"message_id":152,"date":1750000010,"from":{"id":%d,"is_bot":false,"first_name":"Admin"},"chat":{"id":%s,"type":"supergroup","title":"Fixable Bot"},"text":"/connect %s"}}`,
		adminID, chatID, issued.Credential,
	)
	require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, second))
	drainBotIngressJobs(t, db, ingress)

	var conn models.TelegramConnection
	require.NoError(t, db.NewSelect().Model(&conn).Where("chat_id = ?", chatID).Scan(ctx))
	require.Equal(t, "ws-1", conn.WorkspaceID)
}

func TestTelegramPreMigrationPostPublishesToMigratedSupergroup(t *testing.T) {
	t.Parallel()
	const (
		groupID      = "-12399"
		supergroupID = "-1001239900"
		adminID      = int64(5002)
	)
	state := &fakeBotAPIState{
		botID:       testBotID,
		botUsername: "openpost_bot",
		chats: map[string]string{
			groupID:      `{"id":-12399,"type":"group","title":"Migrate Publish","permissions":{"can_send_messages":true}}`,
			supergroupID: `{"id":-1001239900,"type":"supergroup","title":"Migrate Publish","permissions":{"can_send_messages":true}}`,
		},
		members: map[string]map[int64]string{
			groupID:      {testBotID: testAdminBotJSON, adminID: testAdminUserJSON},
			supergroupID: {testBotID: testAdminBotJSON, adminID: testAdminUserJSON},
		},
	}
	db, service, ingress, e, server := setupTelegramConnectionTest(t, state)
	defer server.Close()
	ctx := t.Context()

	code, err := ingress.IssueNonce(ctx, botingress.IssueNonceInput{
		Provider: "telegram", WorkspaceID: "ws-1", CreatedByUserID: "user-1", ExpectedSubjectReference: groupID,
	})
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, fmt.Sprintf(
		`{"update_id":1401,"message":{"message_id":161,"date":1750000000,"from":{"id":%d,"is_bot":false,"first_name":"Admin"},"chat":{"id":%s,"type":"group","title":"Migrate Publish"},"text":"/connect %s"}}`,
		adminID, groupID, code.Credential,
	)))
	drainBotIngressJobs(t, db, ingress)

	// Migrate group to supergroup.
	require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, fmt.Sprintf(
		`{"update_id":1402,"message":{"message_id":162,"date":1750000005,"chat":{"id":%s,"type":"group","title":"Migrate Publish"},"migrate_to_chat_id":%s}}`,
		groupID, supergroupID,
	)))
	drainBotIngressJobs(t, db, ingress)

	var conn models.TelegramConnection
	require.NoError(t, db.NewSelect().Model(&conn).Where("chat_id = ?", supergroupID).Scan(ctx))
	require.Equal(t, groupID, conn.PreviousChatID)

	now := time.Now().UTC()
	_, err = db.NewInsert().Model(&models.Publication{
		ID: "pub-migrated-1", WorkspaceID: "ws-1", CreatedByID: "user-1",
		Status: "scheduled", CreatedAt: now, UpdatedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Rendition{
		ID: "rend-migrated-1", PublicationID: "pub-migrated-1",
		SocialAccountID: conn.SocialAccountID, TargetKey: conn.SocialAccountID,
		Platform: "telegram", Profile: models.ContentProfileShortText, Status: "scheduled",
		CreatedAt: now, UpdatedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)

	// A post saved before migration carries the old group chat_id in settings,
	// while the account now has account_id = supergroupID.
	req := &platform.PublishRequest{
		Content: "Scheduled before migration", OperationID: "op-migrated-1", RenditionID: "rend-migrated-1",
		Settings: map[string]interface{}{"chat_id": groupID},
	}
	req.SetWriteFence(func(platform.PublishResult) error { return nil }, func(platform.PublishResult) error { return nil })
	result, err := service.Publish(ctx, "", supergroupID, req)
	require.NoError(t, err, "pre-migration post with old chat_id must publish to migrated supergroup")
	require.Equal(t, platform.PublishSubmissionAccepted, result.SubmissionState)

	state.mu.Lock()
	require.Len(t, state.sentReplies, 1)
	require.Equal(t, supergroupID, state.sentReplies[0]["chat_id"], "message must be sent to the current supergroup chat")
	state.mu.Unlock()

	// Counter-case: an unrelated chat_id is still refused.
	badReq := &platform.PublishRequest{
		Content: "Wrong chat", OperationID: "op-migrated-bad", RenditionID: "rend-migrated-1",
		Settings: map[string]interface{}{"chat_id": "-100999999"},
	}
	_, err = service.Publish(ctx, "", supergroupID, badReq)
	require.ErrorIs(t, err, ErrChatIdentityMismatch)
}

func TestTelegramWaitingConnectRefusedAndCodeReleasedWhenGroupMigrates(t *testing.T) {
	t.Parallel()
	const (
		groupID      = "-12488"
		supergroupID = "-1001248800"
		adminID      = int64(5002)
	)
	state := &fakeBotAPIState{
		botID:       testBotID,
		botUsername: "openpost_bot",
		chats: map[string]string{
			groupID:      `{"id":-12488,"type":"group","title":"Waiting Migrate","permissions":{"can_send_messages":true}}`,
			supergroupID: `{"id":-1001248800,"type":"supergroup","title":"Waiting Migrate","permissions":{"can_send_messages":true}}`,
		},
		members: map[string]map[int64]string{
			groupID:      {testBotID: testAdminBotJSON, adminID: testAdminUserJSON},
			supergroupID: {testBotID: testAdminBotJSON, adminID: testAdminUserJSON},
		},
	}
	db, _, ingress, e, server := setupTelegramConnectionTest(t, state)
	defer server.Close()
	ctx := t.Context()

	code, err := ingress.IssueNonce(ctx, botingress.IssueNonceInput{
		Provider: "telegram", WorkspaceID: "ws-1", CreatedByUserID: "user-1", ExpectedSubjectReference: groupID,
	})
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, postWebhookUpdate(t, e, fmt.Sprintf(
		`{"update_id":1501,"message":{"message_id":171,"date":1750000000,"from":{"id":%d,"is_bot":false,"first_name":"Admin"},"chat":{"id":%s,"type":"group","title":"Waiting Migrate"},"text":"/connect %s"}}`,
		adminID, groupID, code.Credential,
	)))

	// Group migrates before the queued connection job runs: Telegram's Bot API
	// returns HTTP 400 with parameters.migrate_to_chat_id for the old group ID.
	state.mu.Lock()
	state.chatErrors = map[string]string{
		groupID: `{"ok":false,"error_code":400,"description":"Bad Request: group chat was upgraded to a supergroup chat","parameters":{"migrate_to_chat_id":-1001248800}}`,
	}
	state.mu.Unlock()

	drainBotIngressJobs(t, db, ingress)

	count, err := db.NewSelect().Model((*models.TelegramConnection)(nil)).Count(ctx)
	require.NoError(t, err)
	require.Zero(t, count, "waiting connection must be refused when group migrates")

	var nonce models.BotConnectionNonce
	require.NoError(t, db.NewSelect().Model(&nonce).Where("id = ?", code.ID).Scan(ctx))
	require.True(t, nonce.ConsumedAt.IsZero(), "waiting connection refused on migration must release the code")
}
