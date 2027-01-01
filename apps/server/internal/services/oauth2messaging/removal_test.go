package oauth2messaging

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

func seedMessagingAccount(t *testing.T, s *Service, id, remote string) {
	t.Helper()
	_, err := s.db.NewInsert().Model(&models.SocialAccount{ID: id, WorkspaceID: "workspace", Platform: "x", AccountID: remote, Slug: id, AccessTokenEnc: []byte("oauth1"), IsActive: true}).Exec(t.Context())
	require.NoError(t, err)
	row := grant{SocialAccountID: id, WorkspaceID: "workspace", RemoteUserID: remote, ClientID: s.config.ClientID}
	require.NoError(t, s.protect(&row, tokenResponse{AccessToken: "access-" + id, RefreshToken: "refresh", Scope: messagingScopes, ExpiresIn: 7200}))
	_, err = s.db.NewInsert().Model(&row).Exec(t.Context())
	require.NoError(t, err)
}

func seedSubscription(t *testing.T, s *Service, id, account, remote string) {
	t.Helper()
	_, err := s.db.NewInsert().Model(&subscription{ID: id, SocialAccountID: account, WorkspaceID: "workspace", RemoteUserID: remote, RemoteSubscriptionID: "remote-" + id, EventType: "dm.sent", EventLimit: 5, State: "active", ExpiresAt: s.now().Add(15 * time.Minute), CreatedAt: s.now()}).Exec(t.Context())
	require.NoError(t, err)
}

func sentEvent(uuid, subscriptionID, remote string) []byte {
	return []byte(fmt.Sprintf(`{"data":{"event_uuid":%q,"event_type":"dm.sent","tag":%q,"filter":{"user_id":%q},"payload":{"direct_message_events":[{"type":"message_create","id":"message-%s","created_timestamp":"1784928224372","message_create":{"target":{"recipient_id":"222"},"sender_id":%q,"message_data":{"text":"hello"}}}]}}}`, uuid, subscriptionID, remote, uuid, remote))
}

func deliver(t *testing.T, s *Service, raw []byte) {
	t.Helper()
	require.NoError(t, s.Receive(t.Context(), sign(s.config.ClientSecret, raw), raw))
}

func storedReceipt(t *testing.T, s *Service, uuid string) receipt {
	t.Helper()
	var row receipt
	require.NoError(t, s.db.NewSelect().Model(&row).Where("event_uuid = ?", uuid).Scan(t.Context()))
	return row
}

// An account can go inactive through a path that does not know about direct
// messages, so maintenance ends whatever such a path left behind.
func TestMaintainEndsCredentialsOfInactiveAccounts(t *testing.T) {
	s := testService(t)
	ctx := t.Context()
	seedGrant(t, s, s.now().Add(time.Hour))
	seedMessagingAccount(t, s, "kept", "333")
	for id, account := range map[string]string{"removed-sub": "account", "kept-sub": "kept"} {
		remote := map[string]string{"account": "111", "kept": "333"}[account]
		seedSubscription(t, s, id, account, remote)
		deliver(t, s, sentEvent("event-"+account, id, remote))
		_, err := s.db.NewInsert().Model(&authRequest{State: "state-" + account, UserID: "owner", WorkspaceID: "workspace", SocialAccountID: account, ClientID: "messaging-client", VerifierEncrypted: []byte("verifier"), ExpiresAt: s.now().Add(10 * time.Minute)}).Exec(ctx)
		require.NoError(t, err)
	}
	_, err := s.db.NewUpdate().Model((*models.SocialAccount)(nil)).Set("is_active = FALSE").Where("id = ?", "account").Exec(ctx)
	require.NoError(t, err)
	stops := map[string]int{}
	providerServer(t, s, func(w http.ResponseWriter, r *http.Request) {
		stops[r.URL.Path]++
		_, _ = fmt.Fprint(w, `{"data":{"deleted":true}}`)
	})

	require.NoError(t, s.Maintain(ctx))

	var grants, requests []string
	require.NoError(t, s.db.NewSelect().Model((*grant)(nil)).Column("social_account_id").Scan(ctx, &grants))
	require.Equal(t, []string{"kept"}, grants)
	require.NoError(t, s.db.NewSelect().Model((*authRequest)(nil)).Column("social_account_id").Scan(ctx, &requests))
	require.Equal(t, []string{"kept"}, requests)
	removed := storedReceipt(t, s, "event-account")
	require.True(t, removed.Processed, "a message for a removed account must not be retried forever")
	require.Empty(t, removed.PayloadEncrypted)
	kept := storedReceipt(t, s, "event-kept")
	require.False(t, kept.Processed)
	require.NotEmpty(t, kept.PayloadEncrypted)
	_, err = s.AccessToken(ctx, "workspace", "kept")
	require.NoError(t, err)

	// X can keep delivering until the subscription expires. Acknowledge those
	// events so X stops retrying, but keep nothing.
	deliver(t, s, sentEvent("late", "removed-sub", "111"))
	late, err := s.db.NewSelect().Model((*receipt)(nil)).Where("event_uuid = ?", "late").Exists(ctx)
	require.NoError(t, err)
	require.False(t, late)

	// Without a token nobody can stop the subscription early. X ends it at its
	// expiry, after which the same X account can subscribe again.
	state := func(id string) string {
		var row subscription
		require.NoError(t, s.db.NewSelect().Model(&row).Where("id = ?", id).Scan(ctx))
		return row.State
	}
	require.Equal(t, "active", state("removed-sub"))
	expired := s.now().Add(16 * time.Minute)
	s.now = func() time.Time { return expired }
	require.NoError(t, s.Maintain(ctx))
	require.Equal(t, "stopped", state("removed-sub"))
	require.Equal(t, "stopped", state("kept-sub"))
	require.Equal(t, map[string]int{"/2/activity/subscriptions/remote-kept-sub": 1}, stops)
}

func TestProcessedReceiptKeepsItsIdentityButNotItsMessage(t *testing.T) {
	s := testService(t)
	ctx := t.Context()
	seedGrant(t, s, s.now().Add(time.Hour))
	seedSubscription(t, s, "sub", "account", "111")
	raw := sentEvent("event", "sub", "111")
	deliver(t, s, raw)
	applied, fail := 0, true
	apply := func(context.Context, string, platform.FetchMessagesResult) error {
		if fail {
			return errors.New("storage unavailable")
		}
		applied++
		return nil
	}
	_, err := s.Drain(ctx, apply, 100)
	require.Error(t, err)
	require.NotEmpty(t, storedReceipt(t, s, "event").PayloadEncrypted, "a retry still needs the message")

	fail = false
	later := s.now().Add(time.Minute)
	s.now = func() time.Time { return later }
	_, err = s.Drain(ctx, apply, 100)
	require.NoError(t, err)
	row := storedReceipt(t, s, "event")
	require.True(t, row.Processed)
	require.Empty(t, row.PayloadEncrypted)

	deliver(t, s, raw)
	_, err = s.Drain(ctx, apply, 100)
	require.NoError(t, err)
	require.Equal(t, 1, applied, "the kept event ID still recognizes a repeated delivery")
}

func TestMaintainClearsOlderProcessedPayloadsInBatches(t *testing.T) {
	s := testService(t)
	ctx := t.Context()
	seedSubscription(t, s, "sub", "account", "111")
	rows := make([]receipt, 0, receiptSweepBatch+2)
	for i := range receiptSweepBatch + 1 {
		rows = append(rows, receipt{EventUUID: fmt.Sprintf("old-%d", i), SubscriptionID: "sub", SocialAccountID: "account", PayloadEncrypted: []byte("message"), Processed: true, CreatedAt: s.now()})
	}
	rows = append(rows, receipt{EventUUID: "waiting", SubscriptionID: "sub", SocialAccountID: "account", PayloadEncrypted: []byte("message"), CreatedAt: s.now()})
	_, err := s.db.NewInsert().Model(&rows).Exec(ctx)
	require.NoError(t, err)
	remaining := func() int {
		count, err := s.db.NewSelect().Model((*receipt)(nil)).Where("processed AND octet_length(payload_encrypted) > 0").Count(ctx)
		require.NoError(t, err)
		return int(count)
	}
	require.NoError(t, s.Maintain(ctx))
	require.Equal(t, 1, remaining(), "one pass stays bounded")
	require.NoError(t, s.Maintain(ctx))
	require.Zero(t, remaining())
	require.Equal(t, []byte("message"), storedReceipt(t, s, "waiting").PayloadEncrypted)
}
