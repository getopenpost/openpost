package messaging

import (
	"context"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type collectionDeadlineCheck struct {
	unbounded int
}

func (check *collectionDeadlineCheck) BeforeQuery(ctx context.Context, _ *bun.QueryEvent) context.Context {
	if _, ok := ctx.Deadline(); !ok {
		check.unbounded++
	}
	return ctx
}

func (*collectionDeadlineCheck) AfterQuery(context.Context, *bun.QueryEvent) {}

func TestCancelledCollectionBoundsCleanupAndReleasesLease(t *testing.T) {
	t.Parallel()
	s, db, account, _ := messagingFixture(t)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	platformtest.Add(&s.Adapters, account.Platform, testProvider{fetch: func() (platform.FetchMessagesResult, error) {
		cancel()
		return platform.FetchMessagesResult{}, context.Canceled
	}})
	check := &collectionDeadlineCheck{}
	db.AddQueryHook(check)
	require.ErrorIs(t, s.HandleJob(ctx, JobTypeMessagesSync, `{"id":"account"}`), context.Canceled)
	require.Zero(t, check.unbounded)
	var owner string
	require.NoError(t, db.NewRaw("SELECT lease_owner FROM message_event_checkpoints WHERE social_account_id=?", account.ID).Scan(t.Context(), &owner))
	require.Empty(t, owner)
}

func TestBootstrapRechecksOptInBeforeSavingMessagesAndCursor(t *testing.T) {
	t.Parallel()
	s, db, account, _ := messagingFixture(t)
	platformtest.Add(&s.Adapters, account.Platform, failingIncrementalProvider{
		fetchEvents: func() (platform.FetchMessageEventsResult, error) {
			return platform.FetchMessageEventsResult{Bootstrap: true, NextCursor: "head"}, nil
		},
		testProvider: testProvider{fetch: func() (platform.FetchMessagesResult, error) {
			s.SetFeatureGate(nil)
			return platform.FetchMessagesResult{NextCursor: "older", Conversations: []platform.ProviderConversation{{
				ID: "remote-thread", Messages: []platform.ProviderMessage{{ID: "stale", Direction: "inbound", Body: "stale"}},
			}}}, nil
		}},
	})
	require.ErrorIs(t, s.HandleJob(t.Context(), JobTypeMessagesSync, `{"id":"account"}`), ErrMessagingOff)
	var checkpoint eventCheckpoint
	require.NoError(t, db.NewRaw("SELECT cursor, history_cursor, initialized FROM message_event_checkpoints WHERE social_account_id=?", account.ID).Scan(t.Context(), &checkpoint))
	require.Empty(t, checkpoint)
	count, err := db.NewSelect().Model((*models.DirectMessage)(nil)).Count(t.Context())
	require.NoError(t, err)
	require.Zero(t, count)
}

type pagedConnectionInbox struct {
	platform.AnalyticsAdapter
	platform.EngagementAdapter
	testProvider
	discovery, events []string
}

func (p *pagedConnectionInbox) FetchMessages(_ context.Context, _ string, req platform.FetchMessagesRequest) (platform.FetchMessagesResult, error) {
	p.discovery = append(p.discovery, req.Cursor)
	next := map[string]string{"": "older", "older": "oldest"}[req.Cursor]
	return platform.FetchMessagesResult{NextCursor: next}, nil
}

func (p *pagedConnectionInbox) FetchMessageEvents(_ context.Context, _ string, req platform.FetchMessageEventsRequest) (platform.FetchMessageEventsResult, error) {
	p.events = append(p.events, req.Cursor)
	switch req.Cursor {
	case "":
		return platform.FetchMessageEventsResult{Bootstrap: true, NextCursor: "start"}, nil
	case "start":
		now := time.Now().UTC()
		return platform.FetchMessageEventsResult{
			NextCursor: "start|2", HasMore: true,
			Conversations: []platform.ProviderConversation{{
				ID: "remote-thread", LastMessageAt: now,
				Messages: []platform.ProviderMessage{{ID: "new", Body: "Hello", Direction: "inbound", RemoteCreatedAt: now}},
			}},
		}, nil
	case "start|2":
		return platform.FetchMessageEventsResult{NextCursor: "start|3", HasMore: true}, nil
	case "start|3":
		return platform.FetchMessageEventsResult{NextCursor: "start|4", HasMore: true}, nil
	default:
		return platform.FetchMessageEventsResult{NextCursor: "caught-up"}, nil
	}
}

type stuckEventProvider struct {
	testProvider
	calls int
}

func (p *stuckEventProvider) FetchMessageEvents(_ context.Context, _ string, req platform.FetchMessageEventsRequest) (platform.FetchMessageEventsResult, error) {
	p.calls++
	return platform.FetchMessageEventsResult{HasMore: true, NextCursor: req.Cursor}, nil
}

func TestCollectorStopsWhenEventsDoNotAdvance(t *testing.T) {
	t.Parallel()
	s, db, account, _ := messagingFixture(t)
	inbox := &stuckEventProvider{}
	platformtest.Add(&s.Adapters, account.Platform, inbox)
	_, err := db.ExecContext(t.Context(), `INSERT INTO message_event_checkpoints (social_account_id,cursor,initialized) VALUES (?, 'stuck', true)`, account.ID)
	require.NoError(t, err)
	err = s.HandleJob(t.Context(), JobTypeMessagesSync, `{"id":"account"}`)
	require.ErrorContains(t, err, "cursor")
	require.Equal(t, 1, inbox.calls)
	state, err := s.states.load(t.Context(), account.ID)
	require.NoError(t, err)
	require.NotNil(t, state)
	require.Equal(t, "failed", state.Status)
}

func TestZernioChangesArriveDuringConversationDiscovery(t *testing.T) {
	t.Parallel()
	s, db, account, actor := messagingFixture(t)
	ctx := t.Context()
	_, err := db.ExecContext(ctx, `INSERT INTO publishing_connections (id,workspace_id,backend,backend_user_id,backend_workspace_id)
		VALUES ('connection',?,'zernio','owner','space')`, account.WorkspaceID)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `UPDATE social_accounts SET publishing_connection_id='connection',publishing_backend='zernio',
		backend_account_id='destination',access_token_encrypted='',capability_checked_at=now() WHERE id=?`, account.ID)
	require.NoError(t, err)
	inbox := &pagedConnectionInbox{}
	s.ConnectionFeatures = func(models.SocialAccount) platform.ConnectionFeatures { return inbox }
	collect := func() {
		t.Helper()
		require.NoError(t, s.HandleJob(ctx, JobTypeMessagesSync, `{"id":"account"}`))
	}
	collect()
	require.Equal(t, []string{""}, inbox.discovery)
	collect()
	require.Equal(t, []string{"", "older"}, inbox.discovery)
	page, err := s.ListMessages(ctx, actor, MessageQuery{WorkspaceID: account.WorkspaceID, ConversationID: "conversation"})
	require.NoError(t, err)
	require.Len(t, page.Items, 1)
	require.Equal(t, "Hello", page.Items[0].Body)
	// A burst shares the four-page budget with discovery, then resumes
	// from its own continuation even as discovery finishes.
	require.Equal(t, []string{"", "start", "start|2", "start|3"}, inbox.events)

	collect()
	collect()
	require.Equal(t, []string{"", "older", "oldest"}, inbox.discovery)
	require.Equal(t, []string{"", "start", "start|2", "start|3", "start|4", "caught-up"}, inbox.events)
}
