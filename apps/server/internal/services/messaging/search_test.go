package messaging

import (
	"sort"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

func TestConversationSearchMatchesPeopleSubstringsAndMessageWords(t *testing.T) {
	t.Parallel()
	s, db, _, actor := messagingFixture(t)
	now := time.Now().UTC()
	for _, row := range []any{
		&models.Workspace{ID: "workspace-2", Name: "Other", OrganizationID: "org", CreatedAt: now},
		&models.SocialAccount{ID: "account-2", WorkspaceID: "workspace-2", Platform: "bluesky", AccountID: "did:plc:other", Slug: "other", AccessTokenEnc: []byte("token"), IsActive: true},
		&models.Conversation{ID: "person", WorkspaceID: "workspace", SocialAccountID: "account", Platform: "bluesky", RemoteConversationID: "person", CounterpartName: "Zoë Martín", CounterpartHandle: "@zoe_m.bsky.social", LastMessageAt: now},
		&models.Conversation{ID: "preview", WorkspaceID: "workspace", SocialAccountID: "account", Platform: "bluesky", RemoteConversationID: "preview", CounterpartName: "Ana", LastMessagePreview: "Crème brûlée tonight?", LastMessageAt: now},
		&models.Conversation{ID: "history", WorkspaceID: "workspace", SocialAccountID: "account", Platform: "bluesky", RemoteConversationID: "history", CounterpartName: "Bo", LastMessagePreview: "ok", LastMessageAt: now},
		&models.DirectMessage{ID: "history-1", WorkspaceID: "workspace", ConversationID: "history", Direction: "inbound", Body: "The invoice for the LAUNCH party is attached"},
		&models.Conversation{ID: "other-workspace", WorkspaceID: "workspace-2", SocialAccountID: "account-2", Platform: "bluesky", RemoteConversationID: "other", CounterpartName: "Zoe Martin", LastMessagePreview: "creme brulee invoice", LastMessageAt: now},
	} {
		_, err := db.NewInsert().Model(row).Exec(t.Context())
		require.NoError(t, err)
	}
	search := func(term string) []string {
		t.Helper()
		page, err := s.ListConversations(t.Context(), actor, ConversationQuery{WorkspaceID: "workspace", Search: term})
		require.NoError(t, err)
		ids := make([]string, 0, len(page.Items))
		for _, item := range page.Items {
			ids = append(ids, item.ID)
		}
		require.Equal(t, len(ids), page.Total)
		sort.Strings(ids)
		return ids
	}

	require.Equal(t, []string{"person"}, search("ZOE MART"), "names match without accents or case")
	require.Equal(t, []string{"person"}, search("e_m.bsky"), "handles match substrings with literal wildcards")
	require.Equal(t, []string{"preview"}, search("creme brul"), "the preview matches word prefixes")
	require.Equal(t, []string{"history"}, search(`"launch party"`), "older messages match phrases")
	require.Equal(t, []string{"history"}, search("invoice -creme"))
	require.Empty(t, search("party launch invoice tonight"))
}
