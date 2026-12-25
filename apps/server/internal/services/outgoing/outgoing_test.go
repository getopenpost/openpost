package outgoing

import (
	"encoding/json"
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/posttext"
	"github.com/stretchr/testify/require"
)

func version(platform string) Version {
	return Version{
		PostName: "Launch day", Rendition: &models.Rendition{Platform: platform},
		Account: &models.SocialAccount{ID: "account-1", Platform: platform}, Settings: map[string]any{}, Posts: 1,
	}
}

func sourceOf(t *testing.T, segments ...models.PublicationSegment) Source {
	t.Helper()
	source, err := NewSource(segments)
	require.NoError(t, err)
	return source
}

func TestPostNameIsTheTitleExceptOnImageStories(t *testing.T) {
	source := sourceOf(t, models.PublicationSegment{ID: "source", SettingsJSON: "{}"})
	row := models.RenditionSegment{PublicationSegmentID: "source"}

	video, err := source.Post(version("youtube"), row, nil, 1)
	require.NoError(t, err)
	require.Equal(t, "Launch day", video.Title)

	story, err := source.Post(version("snapchat"), row, nil, 1)
	require.NoError(t, err)
	require.Empty(t, story.Title)

	row.Title = "Explicit title"
	story, err = source.Post(version("snapchat"), row, nil, 1)
	require.NoError(t, err)
	require.Equal(t, "Explicit title", story.Title, "the check must see an explicit unsupported title")
}

func TestCaptionStaysOnItsOwnPost(t *testing.T) {
	source := sourceOf(t,
		models.PublicationSegment{ID: "first", Body: "First", SettingsJSON: "{}"},
		models.PublicationSegment{ID: "second", Body: "Second", SettingsJSON: "{}"},
	)
	destination := version("peertube")
	destination.Posts = 2
	caption := map[string]any{"caption_mentions": map[string]any{
		"field": "description", "body": "First caption", "mentions": map[string]any{"version": 1, "spans": []any{}},
	}}

	first, err := source.Post(destination, models.RenditionSegment{PublicationSegmentID: "first", Body: "First"}, caption, 1)
	require.NoError(t, err)
	require.Equal(t, "First caption", first.Description)
	require.Equal(t, "First caption", first.Settings["description"])

	second, err := source.Post(destination, models.RenditionSegment{PublicationSegmentID: "second", Body: "Second"}, nil, 1)
	require.NoError(t, err)
	require.Empty(t, second.Description)
	require.NotContains(t, second.Settings, "description")
	require.Empty(t, destination.Settings, "one post must not change the account's settings")
}

func TestSelectedMentions(t *testing.T) {
	mentions := posttext.Mentions{Version: 1, Spans: []posttext.MentionSpan{{
		Start: 3, End: 9, Text: "@guest", Target: posttext.MentionTarget{
			Provider: "workspace", Kind: "profile", ID: "guest",
			Profiles: []posttext.MentionProfile{{Provider: "bluesky", Text: "@guest.dev", Target: &posttext.NativeMentionTarget{Provider: "bluesky", Kind: "person", ID: "did:plc:guest", Handle: "guest.dev"}}},
		},
	}}}
	settings, err := json.Marshal(map[string]any{"mentions": mentions})
	require.NoError(t, err)
	source := sourceOf(t, models.PublicationSegment{ID: "source", Body: "Hi @guest", SettingsJSON: string(settings)})
	row := models.RenditionSegment{PublicationSegmentID: "source", Body: "Hi @guest"}

	t.Run("reach the network with their identity", func(t *testing.T) {
		post, err := source.Post(version("bluesky"), row, nil, 0)
		require.NoError(t, err)
		require.Equal(t, "Hi @guest.dev", post.Body)
		require.Contains(t, post.Settings, posttext.NativeSettingsKey)
	})
	t.Run("reach another publishing service as handles", func(t *testing.T) {
		connected := version("bluesky")
		connected.Account.PublishingConnectionID = "connection"
		post, err := source.Post(connected, row, nil, 0)
		require.NoError(t, err)
		require.Equal(t, "Hi @guest.dev", post.Body)
		require.Empty(t, post.Settings)
	})
}
