package messaging

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/openpost/backend/internal/textutil"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/inboxchanges"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/uptrace/bun"
)

type receivedMessage struct {
	conversationID string
	messageID      string
	senderName     string
	provider       string
}

type messageSyncProgress struct {
	cursor           string
	backfillComplete bool
	emptyStreak      int
}

type collectedMessages struct {
	received         []receivedMessage
	fetchedCount     int
	nextCursor       string
	backfillComplete bool
}

func (s *Service) syncMessages(ctx context.Context, accountID string) (resultErr error) {
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	var account models.SocialAccount
	if err := s.db.NewSelect().Model(&account).Where("id = ? AND is_active = ?", accountID, true).Scan(ctx); err != nil {
		return err
	}
	owner, acquired, err := s.acquireCollection(ctx, account.ID)
	if err != nil {
		return err
	}
	if !acquired {
		return nil
	}
	defer func() {
		finalCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
		defer cancel()
		delay := providerRetryDelay(resultErr, time.Minute)
		if resultErr == nil {
			delay = s.collectionCadence(finalCtx, account, 15*time.Minute)
		}
		s.finishCollection(finalCtx, account.ID, owner, delay, resultErr != nil)
	}()
	if !s.isMessagingEnabled(ctx, account.ID) {
		return s.states.record(ctx, syncStateUpdate{
			account: account, status: syncStateDisabled,
			failure:     syncStateFailure{code: "feature_disabled", message: "Messaging is disabled for this account."},
			attemptedAt: s.now(),
		})
	}
	provider, err := s.syncProvider(ctx, account)
	if err != nil || provider == nil {
		return err
	}
	state, err := s.states.load(ctx, account.ID)
	if err != nil {
		return err
	}
	progress := syncProgress(state)
	token, err := s.messagingToken(ctx, account)
	if err != nil {
		return errors.Join(err, s.states.record(ctx, syncStateUpdate{
			account: account, status: syncStateFailed,
			failure: syncStateFailure{code: "authentication", message: "Reconnect this account to resume messages."},
			cursor:  progress.cursor, backfillComplete: progress.backfillComplete,
			cadence: providerRetryDelay(err, time.Hour), emptyStreak: progress.emptyStreak, attemptedAt: s.now(),
		}))
	}
	if incremental, ok := provider.(platform.IncrementalMessagingAdapter); ok {
		return s.syncIncrementalState(ctx, account, provider, incremental, token, progress)
	}
	collected, err := s.collectMessages(ctx, account, provider, token, progress)
	if refusal := (*permanentRefusal)(nil); errors.As(err, &refusal) {
		// The recorded state is the outcome; failing the job would only add a
		// retry record for a refusal that retrying cannot change.
		return refusal.recordErr
	}
	if err != nil {
		return err
	}
	s.notifyReceivedMessages(ctx, account, collected.received)
	if collected.fetchedCount == 0 {
		progress.emptyStreak++
	} else {
		progress.emptyStreak = 0
	}
	return s.states.record(ctx, syncStateUpdate{
		account: account, status: syncStateOK, cursor: collected.nextCursor,
		backfillComplete: collected.backfillComplete, cadence: s.collectionCadence(ctx, account, messageCadence(progress.emptyStreak)),
		emptyStreak: progress.emptyStreak, attemptedAt: s.now(),
	})
}

// syncIncrementalState runs one event-log collection and records its outcome.
func (s *Service) syncIncrementalState(ctx context.Context, account models.SocialAccount, provider Provider, incremental platform.IncrementalMessagingAdapter, token string, progress messageSyncProgress) error {
	if err := s.syncIncremental(ctx, account, provider, incremental, token); err != nil {
		if permanent, recordErr := s.recordPermanentRefusal(ctx, account, progress, err); permanent {
			return recordErr
		}
		_ = s.states.record(ctx, syncStateUpdate{account: account, status: syncStateFailed, failure: syncStateFailure{code: "provider_error", message: "Could not refresh messages. OpenPost will try again."}, cursor: progress.cursor, backfillComplete: progress.backfillComplete, cadence: providerRetryDelay(err, time.Minute), attemptedAt: s.now()})
		return err
	}
	return s.states.record(ctx, syncStateUpdate{account: account, status: syncStateOK, cursor: progress.cursor, backfillComplete: true, cadence: s.collectionCadence(ctx, account, 15*time.Minute), attemptedAt: s.now()})
}

func (s *Service) syncProvider(ctx context.Context, account models.SocialAccount) (Provider, error) {
	provider := s.provider(ctx, account)
	if provider == nil || !provider.MessagingSupport().Enabled {
		return nil, s.states.record(ctx, syncStateUpdate{
			account: account, status: syncStateUnsupported,
			failure:     syncStateFailure{code: "unsupported", message: "Messages are not supported for this provider."},
			attemptedAt: s.now(),
		})
	}
	return provider, nil
}

func syncProgress(state *models.MessagingSyncState) messageSyncProgress {
	if state == nil {
		return messageSyncProgress{}
	}
	return messageSyncProgress{cursor: state.Cursor, backfillComplete: state.BackfillComplete, emptyStreak: state.EmptyStreak}
}

func (s *Service) collectMessages(ctx context.Context, account models.SocialAccount, provider Provider, token string, progress messageSyncProgress) (collectedMessages, error) {
	result, err := provider.FetchMessages(ctx, token, platform.FetchMessagesRequest{AccountID: account.AccountID, Limit: 100})
	if err != nil {
		if permanent, recordErr := s.recordPermanentRefusal(ctx, account, progress, err); permanent {
			return collectedMessages{}, &permanentRefusal{recordErr: recordErr}
		}
		return collectedMessages{}, errors.Join(err, s.states.record(ctx, syncStateUpdate{
			account: account, status: syncStateFailed,
			failure: syncStateFailure{code: "provider_error", message: "OpenPost could not collect messages from this provider."},
			cursor:  progress.cursor, backfillComplete: progress.backfillComplete,
			cadence: providerRetryDelay(err, time.Hour), emptyStreak: progress.emptyStreak, attemptedAt: s.now(),
		}))
	}
	received, err := s.persistSnapshot(ctx, account, result)
	if err != nil {
		return collectedMessages{}, err
	}
	collected := collectedMessages{
		received: received, fetchedCount: len(result.Conversations),
		nextCursor: progress.cursor, backfillComplete: progress.backfillComplete,
	}
	if progress.backfillComplete {
		return collected, nil
	}
	if progress.cursor == "" {
		collected.nextCursor = result.NextCursor
		collected.backfillComplete = result.NextCursor == ""
		return collected, nil
	}
	older, err := provider.FetchMessages(ctx, token, platform.FetchMessagesRequest{AccountID: account.AccountID, Cursor: progress.cursor, Limit: 100})
	if err != nil {
		return collectedMessages{}, errors.Join(err, s.states.record(ctx, syncStateUpdate{
			account: account, status: syncStateFailed,
			failure: syncStateFailure{code: "backfill_failed", message: "Current messages were collected, but OpenPost could not collect older message history."},
			cursor:  progress.cursor, cadence: providerRetryDelay(err, time.Hour), emptyStreak: progress.emptyStreak, attemptedAt: s.now(),
		}))
	}
	olderReceived, err := s.persistSnapshot(ctx, account, older)
	if err != nil {
		return collectedMessages{}, err
	}
	collected.received = append(collected.received, olderReceived...)
	collected.fetchedCount += len(older.Conversations)
	collected.nextCursor = older.NextCursor
	collected.backfillComplete = older.NextCursor == ""
	return collected, nil
}

// A provider fetch runs outside the transaction. Recheck the account and
// messaging opt-in before committing either a snapshot or a bootstrap cursor.
func (s *Service) lockSnapshotAccount(ctx context.Context, tx bun.Tx, account models.SocialAccount) error {
	if err := organizationguard.LockWorkspace(ctx, tx, account.WorkspaceID); err != nil {
		return err
	}
	active, err := tx.NewSelect().Model((*models.SocialAccount)(nil)).
		Where("id = ? AND workspace_id = ? AND is_active", account.ID, account.WorkspaceID).
		Where("account_id = ? AND oauth_grant_id = ?", account.AccountID, account.OAuthGrantID).
		Where("COALESCE(publishing_connection_id, '') = ? AND backend_account_id = ?", account.PublishingConnectionID, account.BackendAccountID).
		Exists(ctx)
	if err != nil {
		return err
	}
	if !active {
		return ErrNotFound
	}
	if !s.isMessagingEnabledWithDB(ctx, tx, account.ID) {
		return ErrMessagingOff
	}
	return nil
}

func (s *Service) persistSnapshot(ctx context.Context, account models.SocialAccount, snapshot platform.FetchMessagesResult) ([]receivedMessage, error) {
	var received []receivedMessage
	err := s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		if err := s.lockSnapshotAccount(txCtx, tx, account); err != nil {
			return err
		}
		var err error
		received, err = s.persistSnapshotWithDB(txCtx, tx, account, snapshot)
		return err
	})
	return received, err
}

func (s *Service) persistSnapshotWithDB(ctx context.Context, tx bun.Tx, account models.SocialAccount, snapshot platform.FetchMessagesResult) ([]receivedMessage, error) {
	// Apply explicit deletions before upserting this page so a stale message
	// or preview cannot restore removed content in the same transaction.
	changes, err := s.applyDeletedMessages(ctx, tx, account, snapshot.DeletedMessages)
	if err != nil {
		return nil, err
	}
	now := s.now()
	received := []receivedMessage{}
	for _, remote := range snapshot.Conversations {
		if remote.ID == "" {
			continue
		}
		remote, eligible, err := prepareProviderConversation(ctx, tx, account, remote)
		if err != nil {
			return nil, err
		}
		if !eligible {
			continue
		}
		newReceived, newChanges, err := s.persistConversationWithDB(ctx, tx, account, remote, now)
		if err != nil {
			return nil, err
		}
		received = append(received, newReceived...)
		changes = append(changes, newChanges...)
	}
	return received, inboxchanges.Append(ctx, tx, account.WorkspaceID, changes...)
}

func (s *Service) persistConversationWithDB(ctx context.Context, tx bun.IDB, account models.SocialAccount, remote platform.ProviderConversation, now time.Time) ([]receivedMessage, []inboxchanges.Change, error) {
	received := []receivedMessage{}
	changes := []inboxchanges.Change{}
	state, err := upsertConversation(ctx, tx, account, remote, now)
	conversationID, unreadCount, changed := state.id, state.unread, state.changed
	if err != nil {
		return nil, nil, err
	}
	newInbound := 0
	stored, err := storedMessages(ctx, tx, conversationID, remote.Messages)
	if err != nil {
		return nil, nil, err
	}
	for _, rm := range remote.Messages {
		localID, err := insertProviderMessage(ctx, tx, account, conversationID, stored, rm, now)
		if err != nil {
			return nil, nil, err
		}
		if localID != "" {
			changed = true
			changes = append(changes, inboxchanges.Change{Kind: "message", ConversationID: conversationID, MessageID: localID})
			if rm.Direction == "inbound" {
				newInbound++
				received = append(received, receivedMessage{conversationID: conversationID, messageID: rm.ID, senderName: textutil.FirstNonEmpty(remote.CounterpartName, remote.CounterpartHandle, "a social account"), provider: account.Platform})
			}
		}
	}
	if newInbound > 0 && (!state.created || !remote.UnreadCountKnown) {
		if _, err = tx.NewUpdate().Model((*models.Conversation)(nil)).Set("unread_count=?", unreadCount+newInbound).Set("read_at=NULL").Set("archived_at=NULL").Where("id=?", conversationID).Exec(ctx); err != nil {
			return nil, nil, err
		}
	}
	if changed {
		changes = append(changes, inboxchanges.Change{Kind: "conversation", ConversationID: conversationID})
	}
	return received, changes, nil
}

type conversationUpsert struct {
	id      string
	unread  int
	changed bool
	created bool
}

func upsertConversation(ctx context.Context, db bun.IDB, account models.SocialAccount, remote platform.ProviderConversation, now time.Time) (conversationUpsert, error) {
	var existing models.Conversation
	err := db.NewSelect().Model(&existing).
		Where("social_account_id = ? AND remote_conversation_id = ?", account.ID, remote.ID).Scan(ctx)
	conversationID := existing.ID
	if errors.Is(err, sql.ErrNoRows) {
		conversationID = uuid.NewString()
	} else if err != nil {
		return conversationUpsert{}, err
	}
	// Older history and sparse events must not erase a newer chat summary.
	remote.CounterpartRemoteID = textutil.FirstNonEmpty(remote.CounterpartRemoteID, existing.CounterpartRemoteID)
	remote.CounterpartName = textutil.FirstNonEmpty(remote.CounterpartName, existing.CounterpartName)
	remote.CounterpartHandle = textutil.FirstNonEmpty(remote.CounterpartHandle, existing.CounterpartHandle)
	remote.CounterpartAvatarURL = textutil.FirstNonEmpty(remote.CounterpartAvatarURL, existing.CounterpartAvatarURL)
	if remote.LastMessageAt.Before(existing.LastMessageAt) || remote.LastMessageAt.IsZero() {
		remote.LastMessageAt = existing.LastMessageAt
		remote.LastMessagePreview = existing.LastMessagePreview
		remote.LastRemoteMessageID = existing.LastRemoteMessageID
	}
	if remote.ReplyWindowExpiresAt.Before(existing.MessagingWindowExpiresAt) || remote.ReplyWindowExpiresAt.IsZero() {
		remote.ReplyWindowExpiresAt = existing.MessagingWindowExpiresAt
	}
	changed := conversationSummaryChanged(existing, remote)
	if !changed {
		return conversationUpsert{id: conversationID, unread: existing.UnreadCount}, nil
	}
	if existing.ID == "" && remote.UnreadCountKnown {
		existing.UnreadCount = max(0, remote.UnreadCount)
	}
	conversation := &models.Conversation{
		ID: conversationID, WorkspaceID: account.WorkspaceID, SocialAccountID: account.ID,
		Platform: account.Platform, RemoteConversationID: remote.ID,
		CounterpartRemoteID: remote.CounterpartRemoteID, CounterpartName: remote.CounterpartName,
		CounterpartHandle: remote.CounterpartHandle, CounterpartAvatarURL: remote.CounterpartAvatarURL,
		LastMessageAt: remote.LastMessageAt, LastMessagePreview: remote.LastMessagePreview,
		LastRemoteMessageID: remote.LastRemoteMessageID, UnreadCount: existing.UnreadCount,
		MessagingWindowExpiresAt: remote.ReplyWindowExpiresAt, CreatedAt: now, UpdatedAt: now,
	}
	_, err = db.NewInsert().Model(conversation).On("CONFLICT (social_account_id, remote_conversation_id) DO UPDATE").
		Set("counterpart_remote_id = EXCLUDED.counterpart_remote_id").Set("counterpart_name = EXCLUDED.counterpart_name").
		Set("counterpart_handle = EXCLUDED.counterpart_handle").Set("counterpart_avatar_url = EXCLUDED.counterpart_avatar_url").
		Set("last_message_at = EXCLUDED.last_message_at").Set("last_message_preview = EXCLUDED.last_message_preview").
		Set("last_remote_message_id = EXCLUDED.last_remote_message_id").
		Set("messaging_window_expires_at = EXCLUDED.messaging_window_expires_at").Set("updated_at = EXCLUDED.updated_at").Exec(ctx)
	return conversationUpsert{id: conversationID, unread: existing.UnreadCount, changed: changed, created: existing.ID == ""}, err
}

func conversationSummaryChanged(existing models.Conversation, remote platform.ProviderConversation) bool {
	return existing.ID == "" ||
		existing.CounterpartRemoteID != remote.CounterpartRemoteID ||
		existing.CounterpartName != remote.CounterpartName ||
		existing.CounterpartHandle != remote.CounterpartHandle ||
		existing.CounterpartAvatarURL != remote.CounterpartAvatarURL ||
		!existing.LastMessageAt.Equal(remote.LastMessageAt) ||
		existing.LastMessagePreview != remote.LastMessagePreview ||
		existing.LastRemoteMessageID != remote.LastRemoteMessageID ||
		!existing.MessagingWindowExpiresAt.Equal(remote.ReplyWindowExpiresAt)
}

// Only messages that passed the page's tombstone check reach this point.
func insertProviderMessage(ctx context.Context, db bun.IDB, account models.SocialAccount, conversationID string, stored map[string]*models.DirectMessage, remote platform.ProviderMessage, now time.Time) (string, error) {
	if remote.ID == "" {
		return "", nil
	}
	if existing := stored[remote.ID]; existing != nil {
		// An adapter that could not read a provider field stored the message
		// without content. Fill it once the provider describes it.
		return "", repairProviderMessage(ctx, db, existing, remote, now)
	}
	attachments, err := json.Marshal(remote.Attachments)
	if err != nil {
		return "", err
	}
	status := "received"
	if remote.Direction == "outbound" {
		status = "sent"
	}
	message := &models.DirectMessage{
		ID: uuid.NewString(), WorkspaceID: account.WorkspaceID, ConversationID: conversationID,
		RemoteMessageID: remote.ID, Direction: remote.Direction, AuthorRemoteID: remote.AuthorRemoteID,
		Body: remote.Body, AttachmentsJSON: models.AttachmentsJSON(attachments), SendStatus: status,
		RemoteCreatedAt: remote.RemoteCreatedAt, CreatedAt: now, UpdatedAt: now,
	}
	result, err := db.NewInsert().Model(message).On("CONFLICT DO NOTHING").Exec(ctx)
	if err != nil {
		return "", err
	}
	rows, err := result.RowsAffected()
	if err != nil || rows == 0 {
		return "", err
	}
	stored[remote.ID] = message
	// Only seed a snapshot on first insertion. History fetched before a live
	// reaction removal must not resurrect it after that removal commits.
	if remote.ReactionsKnown {
		for _, reaction := range remote.Reactions {
			if reaction.Deleted {
				continue
			}
			if _, err = db.NewRaw(`INSERT INTO message_reactions(message_id,actor_remote_id,value) VALUES(?,?,?) ON CONFLICT DO NOTHING`, message.ID, reaction.ActorRemoteID, reaction.Value).Exec(ctx); err != nil {
				return "", err
			}
		}
	}
	return message.ID, nil
}

func storedMessages(ctx context.Context, db bun.IDB, conversationID string, messages []platform.ProviderMessage) (map[string]*models.DirectMessage, error) {
	if len(messages) == 0 {
		return nil, nil
	}
	var rows []models.DirectMessage
	if err := db.NewSelect().Model(&rows).
		Column("id", "remote_message_id", "body", "attachments_json", "deleted_at", "remote_created_at").
		Where("conversation_id = ? AND remote_message_id IN (?)", conversationID, bun.List(messageIDs(messages))).
		Scan(ctx); err != nil {
		return nil, err
	}
	stored := make(map[string]*models.DirectMessage, len(messages))
	for i := range rows {
		stored[rows[i].RemoteMessageID] = &rows[i]
	}
	return stored, nil
}

// repairProviderMessage fills a stored message that the provider now describes
// with content or a time it did not return when the message was first
// collected. Only blank or untimed, not deleted rows change, so tombstones and
// authored sends are never rewritten and a repair does not notify.
func repairProviderMessage(ctx context.Context, db bun.IDB, stored *models.DirectMessage, remote platform.ProviderMessage, now time.Time) error {
	if !stored.DeletedAt.IsZero() {
		return nil
	}
	restoreContent := storedMessageBlank(*stored) && providerMessageHasContent(remote)
	restoreTime := stored.RemoteCreatedAt.IsZero() && !remote.RemoteCreatedAt.IsZero()
	if !restoreContent && !restoreTime {
		return nil
	}
	update := db.NewUpdate().Model((*models.DirectMessage)(nil)).
		Set("updated_at = ?", now).
		Where("id = ? AND deleted_at IS NULL", stored.ID)
	if restoreContent {
		attachments, err := json.Marshal(remote.Attachments)
		if err != nil {
			return err
		}
		stored.Body, stored.AttachmentsJSON = remote.Body, models.AttachmentsJSON(attachments)
		update = update.Set("body = ?", remote.Body).
			Set("attachments_json = ?", stored.AttachmentsJSON).
			Where("body = '' AND attachments_json IN ('', '[]', 'null')")
	}
	if restoreTime {
		stored.RemoteCreatedAt = remote.RemoteCreatedAt
		update = update.Set("remote_created_at = ?", remote.RemoteCreatedAt)
	}
	_, err := update.Exec(ctx)
	return err
}

func storedMessageBlank(message models.DirectMessage) bool {
	if strings.TrimSpace(message.Body) != "" {
		return false
	}
	switch strings.TrimSpace(string(message.AttachmentsJSON)) {
	case "", "[]", "null":
		return true
	}
	return false
}

func providerMessageHasContent(message platform.ProviderMessage) bool {
	return strings.TrimSpace(message.Body) != "" || len(message.Attachments) > 0
}

func (s *Service) notifyReceivedMessages(ctx context.Context, account models.SocialAccount, received []receivedMessage) {
	if s.notifications == nil {
		return
	}
	for _, message := range received {
		for _, userID := range s.workspaceMemberIDs(ctx, account.WorkspaceID) {
			outcome, err := notifications.NewMessageReceivedOutcome(notifications.MessageReceivedFacts{
				RecipientUserID: userID, WorkspaceID: account.WorkspaceID,
				ConversationID: message.conversationID, MessageID: message.messageID,
				Provider: message.provider, SenderName: message.senderName,
			})
			if err == nil {
				_ = s.notifications.Record(ctx, outcome)
			}
		}
	}
}

func (s *Service) workspaceMemberIDs(ctx context.Context, workspaceID string) []string {
	var ids []string
	_ = s.db.NewSelect().Model((*models.WorkspaceMember)(nil)).Column("user_id").
		Where("workspace_id = ? AND status = ?", workspaceID, models.WorkspaceMemberStatusActive).Scan(ctx, &ids)
	return ids
}

func messageCadence(emptyStreak int) time.Duration {
	switch {
	case emptyStreak >= 12:
		return 6 * time.Hour
	case emptyStreak >= 4:
		return time.Hour
	default:
		return 15 * time.Minute
	}
}

// permanentRefusalCadence spaces checks of a refusal that only the account
// owner or provider can resolve.
const permanentRefusalCadence = 24 * time.Hour

// permanentRefusal carries a recorded refusal out of snapshot collection.
type permanentRefusal struct{ recordErr error }

func (r *permanentRefusal) Error() string {
	return "provider permanently refused message collection"
}

// recordPermanentRefusal records provider refusals that retrying cannot fix:
// access denied for the connected credentials, or chat that the provider does
// not implement for this account. It reports whether err was such a refusal.
func (s *Service) recordPermanentRefusal(ctx context.Context, account models.SocialAccount, progress messageSyncProgress, err error) (bool, error) {
	var providerError *platform.HTTPError
	if !errors.As(err, &providerError) {
		return false, nil
	}
	update := syncStateUpdate{
		account: account, cursor: progress.cursor, backfillComplete: progress.backfillComplete,
		cadence: permanentRefusalCadence, emptyStreak: progress.emptyStreak, attemptedAt: s.now(),
	}
	switch providerError.StatusCode {
	case http.StatusForbidden:
		update.status = syncStatePermissionRequired
		update.failure = syncStateFailure{code: "provider_permission_denied", message: "The provider has not allowed OpenPost to read direct messages for this account."}
	case http.StatusNotImplemented:
		update.status = syncStateUnsupported
		update.failure = syncStateFailure{code: "provider_unsupported", message: "The provider does not offer direct messages for this account."}
	default:
		return false, nil
	}
	log.Printf("[Messaging] collection refused account=%s platform=%s status=%d code=%s trace_id=%s retry_in=%s",
		account.ID, account.Platform, providerError.StatusCode, providerError.Code, providerError.TraceID, permanentRefusalCadence)
	return true, s.states.record(ctx, update)
}
