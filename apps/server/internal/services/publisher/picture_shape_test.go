package publisher

import (
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestInstagramRejectionNamesThePictureToCrop(t *testing.T) {
	t.Parallel()
	const shapes = " Instagram takes shapes from 4:5 to 1.91:1. Crop it, then publish again."
	unknown := &platform.HTTPError{StatusCode: 400, Code: "meta:100"}
	shape := &platform.HTTPError{StatusCode: 400, Code: "meta:media_rejected:36003"}
	for _, tc := range []struct {
		name          string
		err           error
		outputProfile string
		sizes         [][2]int
		want          string
	}{
		{"no reason, wide", unknown, "", [][2]int{{1600, 400}}, "Instagram gave no clear reason. The likeliest one is that the picture is too wide." + shapes},
		{"known reason, second is tall", shape, "", [][2]int{{1080, 1350}, {1080, 1920}}, "Instagram rejected picture 2 because it is too tall." + shapes},
		{"no reason, shapes at the limits", unknown, "", [][2]int{{1080, 1350}, {1080, 565}}, "Instagram rejected this post and gave no clear reason. Check the text and media, then publish again."},
		{"known reason, sizes unknown", shape, "", [][2]int{{0, 0}}, "Instagram rejected the shape of a picture. It takes shapes from 4:5 to 1.91:1. Crop the picture, then publish again."},
		{"story takes any shape", unknown, "instagram.story", [][2]int{{1600, 400}}, "Instagram rejected this post and gave no clear reason. Check the text and media, then publish again."},
		{"another reason stays", &platform.HTTPError{StatusCode: 400, Code: "meta:media_rejected:2207042"}, "", [][2]int{{1600, 400}}, "Instagram has reached its daily post limit for this account. Publish again tomorrow."},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			// Only the failed delivery matters here, not the source post behind it.
			srv := newProviderLifecycleTestServer(t, testdb.NewNoFK(t), &fakePublisherAdapter{}, "instagram", "image_post", "")
			ctx := t.Context()
			_, err := srv.db.NewInsert().Model(&models.RenditionSegment{ID: "segment-1", RenditionID: "rendition-1", PublicationSegmentID: "source-1"}).Exec(ctx)
			require.NoError(t, err)
			for i, size := range tc.sizes {
				id := string(rune('a' + i))
				_, err := srv.db.NewInsert().Model(&models.MediaAttachment{ID: id, FileHash: id, FilePath: id, MimeType: "image/jpeg", WorkspaceID: "ws-1", Width: size[0], Height: size[1]}).Exec(ctx)
				require.NoError(t, err)
				_, err = srv.db.NewInsert().Model(&models.RenditionSegmentMedia{RenditionSegmentID: "segment-1", MediaID: id, DisplayOrder: i}).Exec(ctx)
				require.NoError(t, err)
			}
			publication := &models.Publication{ID: "publication-1", WorkspaceID: "ws-1"}
			rendition := &models.Rendition{ID: "rendition-1", Platform: "instagram", OutputProfile: tc.outputProfile}
			srv.service.recordRenditionFailure(ctx, publication, rendition, false, tc.err, &publishOutcome{})

			var message string
			require.NoError(t, srv.db.NewSelect().Table("renditions").Column("error_message").Where("id = ?", "rendition-1").Scan(ctx, &message))
			require.Equal(t, tc.want, message)
		})
	}
}
