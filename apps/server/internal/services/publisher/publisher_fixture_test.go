package publisher

import (
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

func TestQueuedPublicationResolvesLinkFromAuthoredAccountBodyBeforeWrite(t *testing.T) {
	adapter := &fakePublisherAdapter{externalID: "link-post"}
	srv := newPublisherLifecycleTestServer(t, adapter)
	// A real output profile proves publish-time normalization keeps the
	// runtime-resolved url that selects the link format.
	_, err := srv.db.NewUpdate().Model((*models.Rendition)(nil)).Set("output_profile = ?", "x.post").Where("id = ?", "rendition-1").Exec(t.Context())
	require.NoError(t, err)
	source := models.PublicationSegment{ID: "source", PublicationID: "publication-1", Body: "Shared https://shared.example", SettingsJSON: `{"link":{"destinations":{"account-1":{"mode":"post"}}}}`}
	_, err = srv.db.NewInsert().Model(&source).Exec(t.Context())
	require.NoError(t, err)
	body := "Account https://account.example"
	segment := models.RenditionSegment{ID: "output", RenditionID: "rendition-1", PublicationSegmentID: "source", Body: body, BodyOverride: &body, SettingsJSON: `{"url":"https://stale.example"}`, Status: models.RenditionStatusReady}
	_, err = srv.db.NewInsert().Model(&segment).Exec(t.Context())
	require.NoError(t, err)
	require.NoError(t, srv.publishPublication(t))
	require.Equal(t, 1, adapter.publishCalls)
	require.Equal(t, body, adapter.lastRequest.Content)
	require.Equal(t, "https://account.example", adapter.lastRequest.Settings["url"])
}

// Issue #576: settings the composer hides for this content are dropped before
// the provider write, the same way validation ignores them.
func TestQueuedPublicationDropsHiddenSettingsBeforeWrite(t *testing.T) {
	adapter := &fakePublisherAdapter{externalID: "text-post"}
	srv := newPublisherLifecycleTestServer(t, adapter)
	_, err := srv.db.NewUpdate().Model((*models.Rendition)(nil)).Set("output_profile = ?", "x.post").Where("id = ?", "rendition-1").Exec(t.Context())
	require.NoError(t, err)
	source := models.PublicationSegment{ID: "source", PublicationID: "publication-1", Body: "Plain text"}
	_, err = srv.db.NewInsert().Model(&source).Exec(t.Context())
	require.NoError(t, err)
	segment := models.RenditionSegment{ID: "output", RenditionID: "rendition-1", PublicationSegmentID: "source", Body: "Plain text", SettingsJSON: `{"poll_duration_minutes":60,"tagged_users":["@someone"],"reply_settings":"following"}`, Status: models.RenditionStatusReady}
	_, err = srv.db.NewInsert().Model(&segment).Exec(t.Context())
	require.NoError(t, err)
	require.NoError(t, srv.publishPublication(t))
	require.Equal(t, 1, adapter.publishCalls)
	require.NotContains(t, adapter.lastRequest.Settings, "poll_duration_minutes")
	require.NotContains(t, adapter.lastRequest.Settings, "tagged_users")
	require.Equal(t, "following", adapter.lastRequest.Settings["reply_settings"])
}
