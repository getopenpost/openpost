package publicationbuilder

import (
	"testing"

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
