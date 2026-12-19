package capabilities

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestSnapchatImageStoryValidation(t *testing.T) {
	image := MediaItem{MimeType: "image/jpeg", Width: 1080, Height: 1920, Size: 8 << 20}
	validate := func(body string, media ...MediaItem) []ValidationIssue {
		return Validate("snapchat", "story", body, "", "", media, nil)
	}
	require.Empty(t, validate("", image))
	require.True(t, hasErrorIssues(validate("caption", image)))
	require.True(t, hasErrorIssues(validate("", image, image)))
	require.True(t, hasErrorIssues(validate("")))
	for _, change := range []func(*MediaItem){
		func(m *MediaItem) { m.Width = 1079 },
		func(m *MediaItem) { m.Size++ },
		func(m *MediaItem) { m.MimeType = "video/mp4" },
		func(m *MediaItem) { m.MimeType = "image/png" },
	} {
		invalid := image
		change(&invalid)
		require.True(t, hasErrorIssues(validate("", invalid)), "%+v", invalid)
	}
}
