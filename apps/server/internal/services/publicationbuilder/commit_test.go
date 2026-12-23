package publicationbuilder

import (
	"testing"

	publicationservice "github.com/openpost/backend/internal/services/publications"
	"github.com/stretchr/testify/require"
)

func TestBuildMediaForPlanDoesNotWriteInternalSettings(t *testing.T) {
	assets := []BuildAsset{{
		MediaID:    "media-1",
		Role:       "context",
		MayPublish: true,
	}}
	plan := MediaPlan{
		Treatment: "use_source",
		SourceRef: "media:media-1",
	}

	media := buildMediaForPlan(assets, plan)

	require.Len(t, media, 1)
	require.Equal(t, "media-1", media[0].MediaID)
	require.Equal(t, "attachment", media[0].Role)
	require.Empty(t, media[0].Settings)
}

func TestAccountsFollowTheWordsTheyShare(t *testing.T) {
	text := func(account, platform string, bodies ...string) DestinationPlan {
		plan := DestinationPlan{AccountID: account, Platform: platform, OutputProfile: platform + ".post", Media: MediaPlan{Treatment: "use_source", SourceRef: "media:proof"}}
		for _, body := range bodies {
			plan.Segments = append(plan.Segments, SegmentPlan{Body: body})
		}
		return plan
	}
	request := persistedBuildRequest{Assets: []BuildAsset{{MediaID: "proof", MayPublish: true}}}
	create := func(plans ...DestinationPlan) publicationservice.CreateCommand {
		return publicationCreateCommand("workspace-1", request, BuildResult{CanonicalText: sharedText(plans), Direction: DirectorPlan{Thesis: "Why this is worth saying"}, Destinations: plans}, "build-1")
	}

	command := create(text("x-1", "x", "Short."), text("bluesky-1", "bluesky", "It is live.\nTry it."), text("linkedin-1", "linkedin", "It is live.\nTry it."))
	require.Equal(t, "It is live.", command.Title, "a post is named after its words, not the reasoning behind it")
	require.Len(t, command.Segments, 1)
	require.Equal(t, "It is live.\nTry it.", command.Segments[0].Body)
	require.Equal(t, "proof", command.Segments[0].Media[0].MediaID)
	require.Equal(t, "Short.", *command.Renditions[0].Segments[0].BodyOverride)
	for _, rendition := range command.Renditions[1:] {
		require.Nil(t, rendition.Segments[0].BodyOverride)
	}
	for _, rendition := range command.Renditions {
		require.True(t, *rendition.Segments[0].MediaInherited)
		require.Empty(t, rendition.Segments[0].Media)
	}

	thread := create(text("x-1", "x", "One.", "Two."), text("bluesky-1", "bluesky", "One.", "Two."), text("linkedin-1", "linkedin", "One and two."))
	require.Len(t, thread.Segments, 2)
	require.Equal(t, "Two.", thread.Segments[1].Body)
	require.Equal(t, thread.Segments[1].ID, thread.Renditions[0].Segments[1].PublicationSegmentID)
	require.Nil(t, thread.Renditions[0].Segments[1].BodyOverride)
	require.Equal(t, "One and two.", *thread.Renditions[2].Segments[0].BodyOverride)
}
