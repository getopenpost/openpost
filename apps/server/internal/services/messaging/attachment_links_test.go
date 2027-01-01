package messaging

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

func TestMessageAttachmentsOnlyCarryWebAddresses(t *testing.T) {
	t.Parallel()
	s, db, account, actor := messagingFixture(t)
	require.NoError(t, s.ApplyProviderEvents(t.Context(), account.ID, platform.FetchMessageEventsResult{Conversations: []platform.ProviderConversation{{
		ID: "attachment-thread", LastMessageAt: s.now(), Messages: []platform.ProviderMessage{{
			ID: "received", Direction: "inbound", RemoteCreatedAt: s.now(),
			Attachments: []platform.MessageAttachment{{Type: "share", URL: "javascript:alert(1)", Name: "Shared", Thumbnail: "https://cdn.example/a.png"}},
		}},
	}}}))
	var received models.DirectMessage
	require.NoError(t, db.NewSelect().Model(&received).Where("remote_message_id = 'received'").Scan(t.Context()))
	var stored string
	require.NoError(t, db.NewRaw("SELECT attachments_json FROM direct_messages WHERE id = ?", received.ID).Scan(t.Context(), &stored))
	require.JSONEq(t, `[{"type":"share","url":"","name":"Shared","thumbnail":"https://cdn.example/a.png"}]`, stored)

	// Earlier releases stored the provider's answer as it came.
	for id, attachments := range map[string]string{
		"hostile":  `[{"type":"image","url":" JavaScript:alert(1)","thumbnail":"data:text/html,x","name":"Photo"},{"type":"image","url":"https://cdn.example/b.png"}]`,
		"ordinary": `[{"type":"share","url":"https://cdn.example/c?a=1&b=2"}]`,
	} {
		_, err := db.ExecContext(t.Context(), `INSERT INTO direct_messages (id,workspace_id,conversation_id,remote_message_id,direction,attachments_json,created_at,updated_at)
			VALUES (?,?,?,?,'inbound',?,?,?)`, id, "workspace", received.ConversationID, id, attachments, time.Now(), time.Now())
		require.NoError(t, err)
	}
	page, err := s.ListMessages(t.Context(), actor, MessageQuery{WorkspaceID: "workspace", ConversationID: received.ConversationID})
	require.NoError(t, err)
	returned := map[string]string{}
	for _, message := range page.Items {
		returned[message.RemoteMessageID] = string(message.AttachmentsJSON)
	}
	require.JSONEq(t, `[{"type":"image","url":"","thumbnail":"","name":"Photo"},{"type":"image","url":"https://cdn.example/b.png"}]`, returned["hostile"])
	require.JSONEq(t, `[{"type":"share","url":"https://cdn.example/c?a=1&b=2"}]`, returned["ordinary"])
}
