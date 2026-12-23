package capabilities

import (
	"testing"

	"github.com/openpost/backend/internal/models"
)

// Meta refuses feed pictures outside 4:5 to 1.91:1; Stories take any shape.
func TestInstagramFeedPicturesMustFitItsShapes(t *testing.T) {
	t.Parallel()
	const code = "media_image_aspect_range"
	for _, tc := range []struct {
		name, profile string
		width, height int
		accepted      bool
	}{
		{"portrait 4:5", models.ContentProfileImagePost, 1080, 1350, true},
		{"landscape 1.91:1", models.ContentProfileImagePost, 1200, 628, true},
		{"phone screenshot", models.ContentProfileImagePost, 1170, 2532, false},
		{"web banner", models.ContentProfileImagePost, 1500, 500, false},
		{"tall Story", models.ContentProfileStory, 1170, 2532, true},
		{"unknown size", models.ContentProfileImagePost, 0, 0, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			media := []MediaItem{{ID: "picture", MimeType: "image/jpeg", Width: tc.width, Height: tc.height, Size: 1000, PublicURLReady: true}}
			issues := Validate(ProviderInstagram, tc.profile, "Caption", "", "", media, nil)
			if tc.accepted {
				requireNoIssueCode(t, issues, code)
			} else {
				requireIssueCode(t, issues, code)
			}
		})
	}
	carousel := []MediaItem{
		{ID: "one", MimeType: "image/jpeg", Width: 1080, Height: 1080, Size: 1000, PublicURLReady: true},
		{ID: "two", MimeType: "image/jpeg", Width: 1500, Height: 500, Size: 1000, PublicURLReady: true},
	}
	requireIssueCode(t, Validate(ProviderInstagram, models.ContentProfileCarousel, "Caption", "", "", carousel, nil), code)
}
