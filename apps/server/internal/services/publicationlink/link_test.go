package publicationlink

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestLinkChoiceFollowsAccountTextWithoutReplacingExplicitMetadata(t *testing.T) {
	t.Parallel()
	source := map[string]any{"link": map[string]any{"destinations": map[string]any{"account": map[string]any{"mode": "post"}}}}
	settings := map[string]any{"link_url": "https://shared.example/old", "link_title": "Authored title"}
	values, err := ResolveEffective(source, "account", "bluesky", "An account update https://account.example/new", nil, settings, 0)
	require.NoError(t, err)
	require.Equal(t, "https://account.example/new", values["link_url"])
	require.Equal(t, "Authored title", values["link_title"])
	require.Equal(t, "https://shared.example/old", settings["link_url"])
	values, err = ResolveEffective(source, "account", "bluesky", "No URL any more", nil, values, 0)
	require.NoError(t, err)
	require.Empty(t, values["link_url"])
}

func TestCustomAndLegacyURLsRemainIndependentOfCaption(t *testing.T) {
	t.Parallel()
	for _, mode := range []Mode{ModeCustom, ModeLegacy} {
		t.Run(string(mode), func(t *testing.T) {
			source := map[string]any{"link": map[string]any{"destinations": map[string]any{"account": map[string]any{"mode": mode, "url": "https://custom.example/card"}}}}
			settings := map[string]any{"url": "https://legacy.example/card"}
			values, err := ResolveEffective(source, "account", "linkedin", "Caption https://account.example/post", nil, settings, 0)
			require.NoError(t, err)
			if mode == ModeCustom {
				require.Equal(t, "https://custom.example/card", values["url"])
			} else {
				require.Equal(t, "https://legacy.example/card", values["url"])
			}
		})
	}
}

func TestInheritedURLDoesNotCompeteWithMediaButExplicitBlueskyCardDoes(t *testing.T) {
	t.Parallel()
	source := map[string]any{"link": map[string]any{"destinations": map[string]any{"account": map[string]any{"mode": "post"}}}}
	values, err := ResolveEffective(source, "account", "bluesky", "Caption https://example.com", nil, map[string]any{}, 1)
	require.NoError(t, err)
	require.Empty(t, values["link_url"])
	source["link"].(map[string]any)["destinations"].(map[string]any)["account"] = map[string]any{"mode": "custom", "url": "https://example.com"}
	_, err = ResolveEffective(source, "account", "bluesky", "Caption", nil, values, 1)
	require.ErrorContains(t, err, "cannot be combined with media")
}

func TestDestinationQuoteSuppressesInheritedCardWithoutMovingSettingsOwnership(t *testing.T) {
	t.Parallel()
	source := map[string]any{"link": map[string]any{"destinations": map[string]any{"account": map[string]any{"mode": "post"}}}}
	destination := map[string]any{"quote_url": "https://bsky.app/profile/person.test/post/abc", "link_title": "Original title"}
	segment := map[string]any{"link_url": "https://stale.example"}
	values, err := ResolveEffective(source, "account", "bluesky", "Caption https://example.com", destination, segment, 0)
	require.NoError(t, err)
	require.Empty(t, values["link_url"])
	require.NotContains(t, values, "quote_url")
	require.NotContains(t, values, "link_title")
	require.Equal(t, "https://stale.example", segment["link_url"])
	source["link"].(map[string]any)["destinations"].(map[string]any)["account"] = map[string]any{"mode": "custom", "url": "https://example.com"}
	_, err = ResolveEffective(source, "account", "bluesky", "Caption", destination, segment, 0)
	require.ErrorContains(t, err, "cannot be combined with a quote")
}

func TestThreadsAttachmentsSuppressInheritedCardsButRejectExplicitCards(t *testing.T) {
	t.Parallel()
	for _, key := range []string{"text_attachment_plaintext", "gif_id"} {
		t.Run(key, func(t *testing.T) {
			source := map[string]any{"link": map[string]any{"destinations": map[string]any{"account": map[string]any{"mode": "post"}}}}
			destination := map[string]any{key: "Attachment"}
			segment := map[string]any{"url": "https://stale.example"}
			values, err := ResolveEffective(source, "account", "threads", "Read https://example.com", destination, segment, 0)
			require.NoError(t, err)
			require.Empty(t, values["url"])
			require.NotContains(t, values, key)
			require.Equal(t, "https://stale.example", segment["url"])
			source["link"].(map[string]any)["destinations"].(map[string]any)["account"] = map[string]any{"mode": "custom", "url": "https://example.com"}
			_, err = ResolveEffective(source, "account", "threads", "Caption", destination, segment, 0)
			require.ErrorContains(t, err, "cannot be combined")
		})
	}
}
