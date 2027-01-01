package providerwrite

import (
	"context"
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

func TestPartRefusedAfterAnAcceptedCheckpointReachesTheDestination(t *testing.T) {
	db := newProviderWriteTestDB(t)
	input := providerWriteTestInput(t, "operation-refused-part")
	input.PublicationID, input.RenditionID, input.AuthorizationID = "publication-1", "rendition-1", "authorization-1"
	destination := models.Rendition{ID: input.RenditionID, PublicationID: input.PublicationID, SocialAccountID: input.SocialAccountID, TargetKey: input.TargetKey, Platform: input.Provider, Profile: models.ContentProfileShortText}
	_, err := db.NewInsert().Model(&destination).Exec(t.Context())
	require.NoError(t, err)
	load := func() {
		t.Helper()
		require.NoError(t, db.NewSelect().Model(&destination).Where("id = ?", input.RenditionID).Scan(t.Context()))
	}
	load()
	require.Empty(t, destination.RefusedParts)

	_, err = New(db).Execute(t.Context(), input, func(_ context.Context, control *Control) (platform.PublishResult, error) {
		if err := control.Begin(platform.PublishResult{ProviderState: "sending", RetrySafety: platform.PublishRetryNever}); err != nil {
			return platform.PublishResult{}, err
		}
		result := platform.AcceptedPublishResult("post-1")
		result.RefusedParts = []platform.PostPart{platform.PartThumbnail}
		if err := control.Checkpoint(result); err != nil {
			return result, err
		}
		result.RefusedParts = []platform.PostPart{platform.PartThumbnail, platform.PartCaptions}
		return result, nil
	}, nil)
	require.NoError(t, err)
	load()
	require.Equal(t, []string{"captions", "thumbnail"}, destination.RefusedParts)
}
