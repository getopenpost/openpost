package renditions

import (
	"testing"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/posttext"
	"github.com/openpost/backend/internal/services/publicationsource"
	"github.com/stretchr/testify/require"
)

func authoringFor(provider string, sources ...Source) *Authoring {
	return &Authoring{
		Publication: &models.Publication{ID: "post", Status: models.PublicationStatusDraft},
		Sources:     sources,
		Accounts:    map[string]models.SocialAccount{"account": {ID: "account", Platform: provider}},
		Media:       map[string]models.MediaAttachment{"photo": {ID: "photo", MimeType: "image/jpeg", Width: 1080, Height: 1080}},
		Resolve: func(account models.SocialAccount, input capabilities.ResolveInput) capabilities.ResolvedCapability {
			return capabilities.Resolve(account.Platform, input)
		},
	}
}

func source(id, body string, media ...string) Source {
	row := Source{PublicationSegment: models.PublicationSegment{ID: id, Body: body, SettingsJSON: "{}"}}
	for order, mediaID := range media {
		row.Media = append(row.Media, models.PublicationSegmentMedia{SegmentID: id, MediaID: mediaID, Role: attachmentRole, DisplayOrder: order, SettingsJSON: "{}"})
	}
	return row
}

func TestJoinedTextCardEchoedMediaKeepsInheritance(t *testing.T) {
	t.Parallel()
	authoring := authoringFor("instagram", source("first", "First", "photo"), source("second", "Second"))
	joined, err := authoring.joinOutputs([]OutputInput{
		{PublicationSegmentID: "first", Media: []MediaInput{{MediaID: "photo"}}},
		{PublicationSegmentID: "second"},
	})
	require.NoError(t, err)
	require.True(t, joined.SourceOverrides[0].MediaInherited)
}

func TestNativeCaptionLegacyClearAndProjectionEcho(t *testing.T) {
	t.Parallel()
	caption := &publicationsource.CaptionMentions{Field: "description", Body: "Hi @alice", Mentions: &posttext.Mentions{Version: 1, Spans: []posttext.MentionSpan{{Start: 3, End: 9, Text: "@alice", Target: posttext.MentionTarget{Provider: "workspace", Kind: "profile", ID: "caption-person", Profiles: []posttext.MentionProfile{{Provider: "youtube", Text: "@alice_video"}}}}}}}
	stored := Variant{
		Rendition: models.Rendition{SocialAccountID: "account", Platform: "youtube"},
		Outputs:   []Output{{RenditionSegment: models.RenditionSegment{PublicationSegmentID: "first", SettingsJSON: encodeSettings(map[string]any{publicationsource.CaptionMentionsKey: caption})}}},
	}
	authoring := authoringFor("youtube", source("first", "Shared"))
	t.Run("replacement cannot silently discard selected caption identities", func(t *testing.T) {
		require.ErrorIs(t, authoring.KeepMentions(authoring, &VariantInput{}, stored), posttext.ErrMetadataRequired)
	})
	for _, actual := range []string{"", "Hi @alice_video"} {
		input := &VariantInput{Settings: map[string]any{"description": actual}, Segments: []OutputInput{{Description: actual}}}
		require.NoError(t, authoring.KeepMentions(authoring, input, stored))
		kept, err := publicationsource.ReadCaptionMentions(input.Segments[0].Settings)
		require.NoError(t, err)
		if actual == "" {
			require.Empty(t, kept.Body)
			require.Empty(t, kept.Mentions.Spans)
			require.Equal(t, "", input.Settings["description"])
			continue
		}
		require.Equal(t, "Hi @alice", kept.Body)
		require.Equal(t, "caption-person", kept.Mentions.Spans[0].Target.ID)
		require.Equal(t, 3, kept.Mentions.Spans[0].Start)
		require.Equal(t, "Hi @alice", input.Settings["description"])
	}
}
