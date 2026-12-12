package messaging

import (
	"context"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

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
