package messaging

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/workspaceaccess/authoritytest"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type testGate struct{}

func (testGate) IsEffectiveEnabled(context.Context, string, string) (bool, error) { return true, nil }

type testToken struct{}

func (testToken) GetValidAccessToken(context.Context, string) (string, error) { return "token", nil }

type testProvider struct {
	platform.Adapter

	window time.Duration
	fetch  func() (platform.FetchMessagesResult, error)
	send   func(context.Context) (platform.SendMessageResult, error)
}

func (p testProvider) MessagingSupport() platform.MessagingSupport {
	return platform.MessagingSupport{Enabled: true, CanSend: true, ReplyWindow: p.window}
}
func (p testProvider) FetchMessages(context.Context, string, platform.FetchMessagesRequest) (platform.FetchMessagesResult, error) {
	if p.fetch != nil {
		return p.fetch()
	}
	return platform.FetchMessagesResult{}, nil
}
func (p testProvider) SendMessage(ctx context.Context, _ string, _ platform.SendMessageRequest) (platform.SendMessageResult, error) {
	return p.send(ctx)
}

func messagingFixture(t *testing.T) (*Service, *bun.DB, models.SocialAccount, Actor) {
	t.Helper()
	db := testdb.New(t)
	now := time.Now().UTC()
	account := models.SocialAccount{ID: "account", WorkspaceID: "workspace", Platform: "bluesky", AccountID: "did:plc:self", Slug: "self", AccessTokenEnc: []byte("token"), IsActive: true}
	for _, row := range []any{
		&models.User{ID: "user", Email: "chat@example.test", PasswordHash: "hash", CreatedAt: now},
		&models.Organization{ID: "org", Name: "Org", CreatedByID: "user", CreatedAt: now, UpdatedAt: now},
		&models.Workspace{ID: "workspace", Name: "Workspace", OrganizationID: "org", CreatedAt: now},
		&models.WorkspaceMember{WorkspaceID: "workspace", UserID: "user", Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive, CreatedAt: now},
		&account,
		&models.Conversation{ID: "conversation", WorkspaceID: "workspace", SocialAccountID: "account", Platform: "bluesky", RemoteConversationID: "remote-thread", LastMessageAt: now, CreatedAt: now, UpdatedAt: now},
	} {
		_, err := db.NewInsert().Model(row).Exec(t.Context())
		require.NoError(t, err)
	}
	s := NewService(db, testToken{}, nil)
	s.SetFeatureGate(testGate{})
	return s, db, account, Actor{UserID: "user"}
}

// A provider can deliver its outbound echo while the HTTP send is still returning.
// The admitted local ID must survive so clients can reconcile their optimistic bubble.
func TestSendReconcilesEchoBeforeAcceptance(t *testing.T) {
	t.Parallel()
	s, db, account, actor := messagingFixture(t)
	createdAt := time.Now().UTC().Truncate(time.Microsecond)
	s.now = func() time.Time { return createdAt }
	sentAt := time.Date(2026, 10, 20, 12, 0, 0, 0, time.UTC)
	readAt := sentAt.Add(time.Minute)
	echo := platform.FetchMessageEventsResult{
		Conversations: []platform.ProviderConversation{{
			ID: "remote-thread", LastMessageAt: sentAt,
			Messages: []platform.ProviderMessage{{
				ID: "remote-message", Direction: "outbound", Body: "hello",
				AuthorRemoteID: account.AccountID, RemoteCreatedAt: sentAt,
				Attachments:    []platform.MessageAttachment{{Type: "image", URL: "https://provider.example/image.png", Name: "image.png", MimeType: "image/png"}},
				ReactionsKnown: true, Reactions: []platform.ProviderMessageReaction{{ActorRemoteID: "friend", Value: "heart"}, {ActorRemoteID: "friend", Value: "smile"}},
			}},
		}},
		ReadStates: []platform.ProviderReadState{{ConversationID: "remote-thread", MessageID: "remote-message", ActorRemoteID: "friend", ReadAt: readAt}},
	}
	var queued *models.DirectMessage
	platformtest.Add(&s.Adapters, "bluesky", testProvider{send: func(ctx context.Context) (platform.SendMessageResult, error) {
		// Both copies may already own reactions. Merging must deduplicate their
		// shared reaction without discarding either copy's distinct reaction.
		_, err := db.NewRaw(`INSERT INTO message_reactions(message_id,actor_remote_id,value) VALUES(?,?,?),(?,?,?)`, queued.ID, "friend", "heart", queued.ID, "viewer", "like").Exec(ctx)
		if err != nil {
			return platform.SendMessageResult{}, err
		}
		err = s.ApplyProviderEvents(ctx, account.ID, echo)
		return platform.SendMessageResult{RemoteMessageID: "remote-message"}, err
	}})
	var err error
	queued, err = s.QueueMessage(t.Context(), actor, "conversation", "hello", "echo-operation")
	require.NoError(t, err)
	require.NoError(t, s.HandleJob(t.Context(), JobTypeMessageSend, `{"id":"`+queued.ID+`"}`))
	// Replay the exact remote identity after acceptance, as a delayed callback
	// or REST repair would. It must still resolve to the admitted message.
	require.NoError(t, s.ApplyProviderEvents(t.Context(), account.ID, platform.FetchMessageEventsResult{Conversations: echo.Conversations}))
	page, err := s.ListMessages(t.Context(), actor, MessageQuery{WorkspaceID: "workspace", ConversationID: "conversation"})
	require.NoError(t, err)
	require.Len(t, page.Items, 1)
	message := page.Items[0]
	require.Equal(t, queued.ID, message.ID)
	require.Equal(t, "echo-operation", message.ClientOperationID)
	require.True(t, queued.CreatedAt.Equal(message.CreatedAt))
	require.Equal(t, "sent", message.SendStatus)
	require.Equal(t, "remote-message", message.RemoteMessageID)
	t.Run("provider metadata", func(t *testing.T) {
		require.True(t, sentAt.Equal(message.RemoteCreatedAt))
		require.True(t, readAt.Equal(message.ProviderReadAt), "the echo's read receipt must survive acceptance")
		require.Equal(t, account.AccountID, message.AuthorRemoteID)
		require.JSONEq(t, `[{"type":"image","url":"https://provider.example/image.png","name":"image.png","mime_type":"image/png"}]`, string(message.AttachmentsJSON))
	})
	t.Run("reactions", func(t *testing.T) {
		var reactions []struct{ MessageID, ActorRemoteID, Value string }
		require.NoError(t, db.NewRaw(`SELECT message_id,actor_remote_id,value FROM message_reactions`).Scan(t.Context(), &reactions))
		require.ElementsMatch(t, []struct{ MessageID, ActorRemoteID, Value string }{
			{queued.ID, "friend", "heart"}, {queued.ID, "friend", "smile"}, {queued.ID, "viewer", "like"},
		}, reactions)
	})
	replay, err := s.QueueMessage(t.Context(), actor, "conversation", "hello", "echo-operation")
	require.NoError(t, err)
	require.Equal(t, queued.ID, replay.ID)
	var jobs int
	require.NoError(t, db.NewSelect().Model((*models.Job)(nil)).ColumnExpr("COUNT(*)").Scan(t.Context(), &jobs))
	require.Equal(t, 1, jobs)
}

func TestUnreadAndArchiveSurviveIncomingCollection(t *testing.T) {
	t.Parallel()
	s, _, account, actor := messagingFixture(t)
	read, archived, followUp := false, true, true
	require.NoError(t, s.SetConversationState(t.Context(), actor, "workspace", "conversation", ConversationState{FollowUp: &followUp}))
	require.NoError(t, s.SetConversationState(t.Context(), actor, "workspace", "conversation", ConversationState{Read: &read, Archived: &archived}))
	page, err := s.ListConversations(t.Context(), actor, ConversationQuery{WorkspaceID: "workspace", UnreadOnly: true, Archived: true})
	require.NoError(t, err)
	require.Len(t, page.Items, 1, "mark unread must restore an unread indicator")
	_, err = s.persistSnapshot(t.Context(), account, platform.FetchMessagesResult{Conversations: []platform.ProviderConversation{{ID: "remote-thread", LastMessageAt: s.now(), Messages: []platform.ProviderMessage{{ID: "incoming", Direction: "inbound", Body: "new reply", RemoteCreatedAt: s.now()}}}}})
	require.NoError(t, err)
	page, err = s.ListConversations(t.Context(), actor, ConversationQuery{WorkspaceID: "workspace", UnreadOnly: true})
	require.NoError(t, err)
	require.Len(t, page.Items, 1, "new incoming messages must reopen archived chats")
	page, err = s.ListConversations(t.Context(), actor, ConversationQuery{WorkspaceID: "workspace", FollowUpOnly: true})
	require.NoError(t, err)
	require.Len(t, page.Items, 1, "a conversation set aside stays set aside")
	followUp = false
	require.NoError(t, s.SetConversationState(t.Context(), actor, "workspace", "conversation", ConversationState{FollowUp: &followUp}))
	page, err = s.ListConversations(t.Context(), actor, ConversationQuery{WorkspaceID: "workspace", FollowUpOnly: true})
	require.NoError(t, err)
	require.Empty(t, page.Items)
}

func TestListedConversationsSayWhoSpokeLast(t *testing.T) {
	t.Parallel()
	s, db, account, actor := messagingFixture(t)
	listed := func() models.Conversation {
		page, err := s.ListConversations(t.Context(), actor, ConversationQuery{WorkspaceID: "workspace"})
		require.NoError(t, err)
		for _, conversation := range page.Items {
			if conversation.RemoteConversationID == "remote-thread" {
				return conversation
			}
		}
		t.Fatal("the conversation is not listed")
		return models.Conversation{}
	}
	require.NoError(t, s.ApplyProviderEvents(t.Context(), account.ID, platform.FetchMessageEventsResult{Conversations: []platform.ProviderConversation{{ID: "remote-thread", LastMessageAt: s.now(), LastMessagePreview: "Is it dishwasher safe?", Messages: []platform.ProviderMessage{{ID: "question", Direction: "inbound", Body: "Is it dishwasher safe?", RemoteCreatedAt: s.now()}}}}}))
	conversation := listed()
	require.Equal(t, "inbound", conversation.LastMessageDirection)

	later := s.now().Add(time.Minute)
	_, err := db.NewInsert().Model(&models.DirectMessage{ID: "answer", WorkspaceID: "workspace", ConversationID: conversation.ID, Direction: "outbound", Body: "Yes, top rack is fine.", AttachmentsJSON: "[]", SendStatus: "failed", CreatedAt: later, UpdatedAt: later}).Exec(t.Context())
	require.NoError(t, err)
	conversation = listed()
	require.Equal(t, "outbound", conversation.LastMessageDirection)
	require.Equal(t, "failed", conversation.LastMessageStatus)
}

func TestInboxEventsReplayDeleteAndAuthorization(t *testing.T) {
	t.Parallel()
	s, db, account, actor := messagingFixture(t)
	actor.SessionID = "inbox"
	_, err := db.NewInsert().Model(&models.UserSession{ID: actor.SessionID, UserID: actor.UserID, ExpiresAt: time.Now().Add(time.Hour)}).Exec(t.Context())
	require.NoError(t, err)
	initial, err := s.Changes(t.Context(), actor, "workspace", "", 0)
	require.NoError(t, err)
	batch := platform.FetchMessageEventsResult{NextCursor: "revision-1", Conversations: []platform.ProviderConversation{{ID: "remote-thread", LastMessageAt: s.now(), LastRemoteMessageID: "inbound-1", LastMessagePreview: "private body", Messages: []platform.ProviderMessage{{ID: "inbound-1", Direction: "inbound", Body: "private body", RemoteCreatedAt: s.now()}}}}}
	require.NoError(t, s.ApplyProviderEvents(t.Context(), account.ID, batch))
	require.NoError(t, s.ApplyProviderEvents(t.Context(), account.ID, batch))
	page, err := s.ListConversations(t.Context(), actor, ConversationQuery{WorkspaceID: "workspace", UnreadOnly: true, Search: "private body"})
	require.NoError(t, err)
	require.Len(t, page.Items, 1)
	require.Equal(t, 1, page.Items[0].UnreadCount)
	changes, err := s.Changes(t.Context(), actor, "workspace", initial.Cursor, 0)
	require.NoError(t, err)
	require.Len(t, changes.Messages, 1)
	require.Equal(t, "private body", changes.Messages[0].Body)
	require.NoError(t, s.ApplyProviderEvents(t.Context(), account.ID, platform.FetchMessageEventsResult{NextCursor: "revision-2", DeletedMessages: []platform.DeletedProviderMessage{{MessageID: "inbound-1"}}}))
	removed, err := s.Changes(t.Context(), actor, "workspace", changes.Cursor, 0)
	require.NoError(t, err)
	require.Len(t, removed.Messages, 1)
	require.Empty(t, removed.Messages[0].Body)
	require.False(t, removed.Messages[0].DeletedAt.IsZero())
	var checkpoint string
	require.NoError(t, db.NewRaw(`SELECT cursor FROM message_event_checkpoints WHERE social_account_id=?`, account.ID).Scan(t.Context(), &checkpoint))
	require.Equal(t, "revision-2", checkpoint)
	_, err = db.NewUpdate().Model((*models.WorkspaceMember)(nil)).Set("status=?", models.WorkspaceMemberStatusInactive).Where("workspace_id=? AND user_id=?", "workspace", actor.UserID).Exec(t.Context())
	require.NoError(t, err)
	_, err = s.Changes(t.Context(), actor, "workspace", removed.Cursor, 0)
	require.ErrorIs(t, err, ErrAccessDenied)
}

func TestRetryNeverReplaysAnAmbiguousProviderWrite(t *testing.T) {
	t.Parallel()
	s, db, _, actor := messagingFixture(t)
	s.notifications = notifications.NewService(db)
	calls := 0
	platformtest.Add(&s.Adapters, "bluesky", testProvider{send: func(context.Context) (platform.SendMessageResult, error) {
		calls++
		return platform.SendMessageResult{}, context.DeadlineExceeded
	}})
	message, err := s.QueueMessage(t.Context(), actor, "conversation", "keep this text", "ambiguous-operation")
	require.NoError(t, err)
	require.Error(t, s.HandleJob(t.Context(), JobTypeMessageSend, `{"id":"`+message.ID+`"}`))
	page, err := s.ListMessages(t.Context(), actor, MessageQuery{WorkspaceID: "workspace", ConversationID: "conversation"})
	require.NoError(t, err)
	require.Len(t, page.Items, 1)
	require.Equal(t, "ambiguous", page.Items[0].SendStatus)
	encoded, err := json.Marshal(page.Items[0])
	require.NoError(t, err)
	require.NotContains(t, string(encoded), "0001-01-01", "an unconfirmed message has no network time, not a year 1 time")
	require.Equal(t, "keep this text", page.Items[0].Body)
	_, err = s.RetryMessage(t.Context(), actor, "workspace", "conversation", message.ID)
	require.ErrorIs(t, err, ErrRetryUnsafe)
	replay, err := s.QueueMessage(t.Context(), actor, "conversation", "keep this text", "ambiguous-operation")
	require.NoError(t, err)
	require.Equal(t, message.ID, replay.ID)
	require.Equal(t, 1, calls)

	notices, err := s.notifications.List(t.Context(), actor.UserID, "workspace", "", "", 10)
	require.NoError(t, err)
	require.Len(t, notices.Items, 1)
	require.Equal(t, "Message not confirmed on Bluesky", notices.Items[0].Title)
}

func TestForegroundEntryWakesColdAccountAndCoalescesDevices(t *testing.T) {
	t.Parallel()
	s, db, account, actor := messagingFixture(t)
	platformtest.Add(&s.Adapters, "bluesky", testProvider{})
	_, err := db.NewRaw(`INSERT INTO message_event_checkpoints(social_account_id,next_poll_at) VALUES(?,?)`, account.ID, s.now().Add(time.Hour)).Exec(t.Context())
	require.NoError(t, err)
	for _, clientID := range []string{"phone", "browser"} {
		require.NoError(t, s.Heartbeat(t.Context(), actor, Activity{WorkspaceID: "workspace", ClientID: clientID, View: "conversation", ConversationID: "conversation"}))
	}
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() { defer close(done); s.RunCollector(ctx) }()
	defer func() { cancel(); <-done }()
	require.Eventually(t, func() bool {
		count, err := db.NewSelect().Model((*models.Job)(nil)).Where("type=?", JobTypeMessagesSync).Count(t.Context())
		return err == nil && count == 1
	}, 2*time.Second, 10*time.Millisecond)
}

func TestReplyWindowRequiresInboundEvidence(t *testing.T) {
	t.Parallel()
	s, db, _, actor := messagingFixture(t)
	query := MessageQuery{WorkspaceID: "workspace", ConversationID: "conversation"}
	platformtest.Add(&s.Adapters, "bluesky", testProvider{})
	page, err := s.ListMessages(t.Context(), actor, query)
	require.NoError(t, err)
	require.False(t, page.ReplyWindowRequired)
	platformtest.Add(&s.Adapters, "bluesky", testProvider{window: 24 * time.Hour})
	page, err = s.ListMessages(t.Context(), actor, query)
	require.NoError(t, err)
	require.True(t, page.ReplyWindowRequired)
	require.Zero(t, page.Conversation.MessagingWindowExpiresAt)
	_, err = s.QueueMessage(t.Context(), actor, "conversation", "Hello", "")
	require.ErrorContains(t, err, "reply window")
	now := time.Now()
	_, err = db.NewUpdate().Model((*models.Conversation)(nil)).Set("messaging_window_expires_at = ?", now.Add(time.Hour)).Where("id = ?", "conversation").Exec(t.Context())
	require.NoError(t, err)
	queued, err := s.QueueMessage(t.Context(), actor, "conversation", "Hello", "")
	require.NoError(t, err)
	s.now = func() time.Time { return now.Add(2 * time.Hour) }
	require.ErrorContains(t, s.sendMessage(t.Context(), subjectJob{ID: queued.ID}), "reply window")
}

func TestSnapshotDeletesOldMessageAndKeepsRetainedNeighbor(t *testing.T) {
	t.Parallel()
	s, db, account, _ := messagingFixture(t)
	ctx := t.Context()
	old := platform.ProviderMessage{ID: "old", Direction: "inbound", Body: "removed", RemoteCreatedAt: s.now(), Attachments: []platform.MessageAttachment{{Type: "image", Name: "secret.png"}}}
	retained := platform.ProviderMessage{ID: "retained", Direction: "inbound", Body: "still here", RemoteCreatedAt: s.now()}
	remote := platform.ProviderConversation{ID: "remote-thread", LastMessageAt: s.now(), LastRemoteMessageID: "old", LastMessagePreview: old.Body, Messages: []platform.ProviderMessage{old}}
	page := platform.FetchMessagesResult{Conversations: []platform.ProviderConversation{remote}}
	provider := testProvider{fetch: func() (platform.FetchMessagesResult, error) { return page, nil }}
	collect := func() {
		_, err := s.collectMessages(ctx, account, provider, "", messageSyncProgress{backfillComplete: true})
		require.NoError(t, err)
	}
	collect()
	page.DeletedMessages = []platform.DeletedProviderMessage{{ConversationID: remote.ID, MessageID: old.ID}}
	page.Conversations[0].Messages = []platform.ProviderMessage{retained}
	collect()
	page.DeletedMessages = nil
	page.Conversations[0] = remote
	collect()
	var rows []models.DirectMessage
	require.NoError(t, db.NewSelect().Model(&rows).Where("conversation_id=?", "conversation").Order("remote_message_id").Scan(ctx))
	require.Len(t, rows, 2)
	require.False(t, rows[0].DeletedAt.IsZero())
	require.Empty(t, rows[0].Body)
	require.JSONEq(t, "[]", string(rows[0].AttachmentsJSON))
	require.Equal(t, retained.Body, rows[1].Body)
	var preview string
	require.NoError(t, db.NewRaw("SELECT last_message_preview FROM conversations WHERE id='conversation'").Scan(ctx, &preview))
	require.Empty(t, preview)
}

func TestCollectionRejectsSnapshotAfterDisconnect(t *testing.T) {
	t.Parallel()
	s, db, account, _ := messagingFixture(t)
	ctx := t.Context()
	platformtest.Add(&s.Adapters, account.Platform, testProvider{fetch: func() (platform.FetchMessagesResult, error) {
		_, err := db.ExecContext(ctx, "UPDATE social_accounts SET is_active=false WHERE id=?", account.ID)
		require.NoError(t, err)
		return platform.FetchMessagesResult{NextCursor: "older", Conversations: []platform.ProviderConversation{{
			ID: "remote-thread", Messages: []platform.ProviderMessage{{ID: "stale", Direction: "inbound", Body: "stale"}},
		}}}, nil
	}})
	err := s.HandleJob(ctx, JobTypeMessagesSync, `{"id":"account"}`)
	count, countErr := db.NewSelect().Model((*models.DirectMessage)(nil)).Count(ctx)
	require.NoError(t, countErr)
	require.Zero(t, count)
	require.ErrorIs(t, err, ErrNotFound)
	state, err := s.states.load(ctx, account.ID)
	require.NoError(t, err)
	require.Nil(t, state)
}

func TestSnapshotReplayReadsConversationOncePerPage(t *testing.T) {
	t.Parallel()
	s, db, account, _ := messagingFixture(t)
	ctx := t.Context()
	now := s.now().Truncate(time.Microsecond)
	page := platform.ProviderConversation{ID: "remote-thread", LastMessageAt: now, LastRemoteMessageID: "gone", LastMessagePreview: "private"}
	for i := range 50 {
		page.Messages = append(page.Messages, platform.ProviderMessage{ID: fmt.Sprint(i), Direction: "inbound", Body: "ok", RemoteCreatedAt: now})
	}
	page.Messages = append(page.Messages, platform.ProviderMessage{ID: "gone", Direction: "inbound", Body: "private", RemoteCreatedAt: now})
	require.NoError(t, s.ApplyProviderEvents(ctx, account.ID, platform.FetchMessageEventsResult{
		DeletedMessages: []platform.DeletedProviderMessage{{MessageID: "gone"}, {ConversationID: "another", MessageID: "1"}},
		Conversations:   []platform.ProviderConversation{page},
	}))
	replay := func(page platform.ProviderConversation) uint32 {
		t.Helper()
		before := db.DBStats().Queries
		require.NoError(t, s.ApplyProviderEvents(ctx, account.ID, platform.FetchMessageEventsResult{Conversations: []platform.ProviderConversation{page}}))
		return db.DBStats().Queries - before
	}
	short := page
	short.Messages = page.Messages[:1]
	require.Equal(t, replay(short), replay(page), "replay reads should not scale with the number of messages")
	var conversation models.Conversation
	require.NoError(t, db.NewSelect().Model(&conversation).Where("id='conversation'").Scan(ctx))
	require.Empty(t, conversation.LastMessagePreview)
	require.Equal(t, 50, conversation.UnreadCount)
}

func TestConnectionForegroundCadence(t *testing.T) {
	t.Parallel()
	s, _, account, actor := messagingFixture(t)
	platformtest.Add(&s.Adapters, "bluesky", testProvider{})
	account.PublishingConnectionID = "connection"
	require.Equal(t, 15*time.Minute, s.collectionCadence(t.Context(), account, 15*time.Minute))
	require.NoError(t, s.Heartbeat(t.Context(), actor, Activity{WorkspaceID: "workspace", ClientID: "phone", View: "conversation", ConversationID: "conversation"}))
	require.Equal(t, time.Minute, s.collectionCadence(t.Context(), account, 15*time.Minute))
}

func TestSweepContinuesAfterFailuresAndSchedulesNextSweep(t *testing.T) {
	t.Parallel()
	s, db, account, _ := messagingFixture(t)
	ctx := t.Context()
	now := time.Date(2026, 11, 2, 12, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	platformtest.Add(&s.Adapters, "bluesky", testProvider{})

	// Seed a second healthy account in the same workspace and another workspace,
	// plus an in-flight processing sweep like the worker holds while running.
	for _, row := range []any{
		&models.SocialAccount{ID: "account-good", WorkspaceID: "workspace", Platform: "bluesky", AccountID: "did:plc:good", Slug: "good", AccessTokenEnc: []byte("token"), IsActive: true},
		&models.Workspace{ID: "workspace-b", Name: "Workspace B", OrganizationID: "org", CreatedAt: now},
		&models.SocialAccount{ID: "account-b", WorkspaceID: "workspace-b", Platform: "bluesky", AccountID: "did:plc:b", Slug: "b", AccessTokenEnc: []byte("token"), IsActive: true},
		&models.Job{ID: "current-sweep", Type: JobTypeSweep, Payload: `{}`, Status: jobregistry.StatusProcessing, RunAt: now, MaxAttempts: 5, CreatedAt: now},
	} {
		_, err := db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}
	_, err := db.ExecContext(ctx, `
		CREATE FUNCTION fail_bad_messaging_enqueue() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN
			IF NEW.type = 'messages_sync' AND NEW.payload->>'id' = 'account' THEN
				RAISE EXCEPTION 'forced account enqueue failure';
			END IF;
			RETURN NEW;
		END;
		$$;
		CREATE TRIGGER fail_bad_messaging_enqueue_trg
			BEFORE INSERT ON jobs FOR EACH ROW EXECUTE FUNCTION fail_bad_messaging_enqueue();
	`)
	require.NoError(t, err)

	drainErr := errors.New("receipt drain failed")
	s.SetReceiptDrainer(func(context.Context) error { return drainErr })

	err = s.HandleJob(ctx, JobTypeSweep, "{}")
	require.ErrorIs(t, err, drainErr)
	require.ErrorContains(t, err, "forced account enqueue failure", "failing drain must not skip workspace refresh errors")

	var pendingSweeps []models.Job
	require.NoError(t, db.NewSelect().Model(&pendingSweeps).
		Where("type = ? AND status = ?", JobTypeSweep, jobregistry.StatusPending).Scan(ctx))
	require.Len(t, pendingSweeps, 1, "next sweep must be scheduled even when this sweep fails")
	require.True(t, pendingSweeps[0].RunAt.Equal(now.Add(sweepInterval)))

	// Retrying the failed sweep must coalesce onto the existing pending sweep.
	require.Error(t, s.HandleJob(ctx, JobTypeSweep, "{}"))
	pendingCount, err := db.NewSelect().Model((*models.Job)(nil)).
		Where("type = ? AND status = ?", JobTypeSweep, jobregistry.StatusPending).Count(ctx)
	require.NoError(t, err)
	require.EqualValues(t, 1, pendingCount)

	var syncPayloads []string
	require.NoError(t, db.NewSelect().Model((*models.Job)(nil)).Column("payload").
		Where("type = ?", JobTypeMessagesSync).Scan(ctx, &syncPayloads))
	syncedIDs := make([]string, 0, len(syncPayloads))
	for _, raw := range syncPayloads {
		var job subjectJob
		require.NoError(t, json.Unmarshal([]byte(raw), &job))
		syncedIDs = append(syncedIDs, job.ID)
	}
	require.ElementsMatch(t, []string{"account-good", "account-b"}, syncedIDs,
		"healthy accounts in the same and later workspaces must still enqueue after %s fails", account.ID)
}

func TestStoredWorkMessages(t *testing.T) {
	t.Parallel()
	authoritytest.StoredWork(t, func(t *testing.T, change authoritytest.Change) {
		ctx := t.Context()
		s, db, account, _ := messagingFixture(t)
		actor, apply := change.Submitter(t, db, "user", account.WorkspaceID, account.ID)
		sent, read := 0, 0
		platformtest.Add(&s.Adapters, "bluesky", historyTestProvider{testProvider: testProvider{send: func(context.Context) (platform.SendMessageResult, error) {
			sent++
			return platform.SendMessageResult{RemoteMessageID: "message"}, nil
		}}, beforeFetch: func() { read++ }})
		_, err := s.QueueMessage(ctx, actor, "conversation", "Hello")
		require.NoError(t, err)
		require.NoError(t, s.QueueHistory(ctx, actor, account.WorkspaceID, "conversation"))
		apply()
		for _, kind := range []string{JobTypeMessageSend, JobTypeMessagesSync} {
			var payload string
			require.NoError(t, db.NewSelect().Model((*models.Job)(nil)).Column("payload").Where("type = ?", kind).Scan(ctx, &payload))
			err = s.HandleJob(ctx, kind, payload)
			if change.Allowed {
				require.NoError(t, err)
			} else {
				require.ErrorIs(t, err, ErrAccessDenied)
			}
		}
		require.Equal(t, change.Allowed, sent == 1)
		require.Equal(t, change.Allowed, read == 1)
	})
}
