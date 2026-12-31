package renditions

import (
	"testing"
	"time"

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

func TestFirstCommentsBelongToAPost(t *testing.T) {
	t.Parallel()
	own := "Own words"
	comments := func(outputs []OutputInput) []any {
		values := make([]any, len(outputs))
		for i, output := range outputs {
			values[i] = output.Settings["first_comment"]
		}
		return values
	}
	for _, tc := range []struct {
		name, provider string
		outputs        []OutputInput
		want           []any
	}{
		{"older clients send one more output", "linkedin", []OutputInput{{PublicationSegmentID: "a", Settings: map[string]any{"first_comment": "Default"}}, {PublicationSegmentID: "a", BodyOverride: &own}}, []any{own}},
		{"an empty one asks for nothing", "linkedin", []OutputInput{{PublicationSegmentID: "a"}, {PublicationSegmentID: "a", Body: " "}}, []any{nil}},
		{"two posts with a comment each", "instagram", []OutputInput{{PublicationSegmentID: "a"}, {PublicationSegmentID: "b"}, {PublicationSegmentID: "a", Body: "One"}, {PublicationSegmentID: "b", Body: "Two"}}, []any{"One", "Two"}},
		{"files make it a post", "instagram", []OutputInput{{PublicationSegmentID: "a"}, {PublicationSegmentID: "a", Media: []MediaInput{{MediaID: "photo"}}}}, []any{nil, nil}},
		{"X has no first comments", "x", []OutputInput{{PublicationSegmentID: "a"}, {PublicationSegmentID: "a", Body: "More"}}, []any{nil, nil}},
	} {
		require.Equal(t, tc.want, comments(foldComments(tc.provider, tc.outputs)), tc.name)
	}

	// A thread that becomes one post keeps one comment, and splitting it again
	// does not repeat the comment under every part.
	before := authoringFor("linkedin", source("a", "One"), source("b", "Two"))
	stored, err := before.Variant(VariantInput{SocialAccountID: "account", Segments: []OutputInput{{
		PublicationSegmentID: "a", Settings: map[string]any{"first_comment": "Source"},
		SourceOverrides: []SourceOverride{{PublicationSegmentID: "b", BodyOverride: &own, MediaInherited: true}},
	}}})
	require.NoError(t, err)
	require.Equal(t, "One\n\nOwn words", stored.Outputs[0].Body)
	after := authoringFor("linkedin", source("b", "Two"))
	followed, err := after.Follow(before, stored)
	require.NoError(t, err)
	require.Len(t, followed.Outputs, 1)
	require.Equal(t, "Source", decodeSettings(followed.Outputs[0].SettingsJSON)["first_comment"])
	require.Equal(t, own, followed.Outputs[0].Body)
}

// Every way to select someone goes through the comparison of one save, so a
// label with outer whitespace is refused there unless the post already has it.
func TestSavingRefusesNewMentionsWithOuterWhitespace(t *testing.T) {
	t.Parallel()
	mentions := func(text string) *posttext.Mentions {
		return &posttext.Mentions{Version: 1, Spans: []posttext.MentionSpan{{
			Start: 4, End: 4 + len(text), Text: text, Target: posttext.MentionTarget{Provider: "bluesky", Kind: "person", ID: "did:plc:alice"},
		}}}
	}
	settings := func(key string, value any) string { return encodeSettings(map[string]any{key: value}) }
	withOutput := func(output models.RenditionSegment) *Post {
		output.ID, output.PublicationSegmentID = "output", "first"
		return &Post{Sources: []Source{source("first", "Shared")}, Variants: []Variant{{
			Rendition: models.Rendition{ID: "variant", SocialAccountID: "account"}, Outputs: []Output{{RenditionSegment: output}},
		}}}
	}
	for name, post := range map[string]func(text string) *Post{
		"shared text": func(text string) *Post {
			shared := source("first", "Hey "+text+"!")
			shared.SettingsJSON = settings(posttext.SettingsKey, mentions(text))
			return &Post{Sources: []Source{shared}}
		},
		"an account's own text": func(text string) *Post {
			return withOutput(models.RenditionSegment{SettingsJSON: settings(posttext.SettingsKey, mentions(text))})
		},
		"a joined source": func(text string) *Post {
			body := "Hey " + text + "!"
			return withOutput(models.RenditionSegment{SettingsJSON: "{}", SourceOverridesJSON: encodeSourceOverrides([]SourceOverride{{
				PublicationSegmentID: "first", BodyOverride: &body, Mentions: mentions(text),
			}})})
		},
		"a native caption": func(text string) *Post {
			return withOutput(models.RenditionSegment{SettingsJSON: settings(publicationsource.CaptionMentionsKey, publicationsource.CaptionMentions{
				Field: "description", Body: "Hey " + text + "!", Mentions: mentions(text),
			})})
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			trimmed, untrimmed := post("@alice"), post("@alice ")
			_, err := compare(trimmed, trimmed.Clone(), time.Now())
			require.NoError(t, err)
			_, err = compare(trimmed, untrimmed, time.Now())
			require.ErrorIs(t, err, posttext.ErrInvalid)
			_, err = compare(&Post{}, untrimmed, time.Now())
			require.ErrorIs(t, err, posttext.ErrInvalid, "a new post has no older selections")
			_, err = compare(untrimmed, untrimmed.Clone(), time.Now())
			require.NoError(t, err, "a stored post stays editable")
		})
	}
}
