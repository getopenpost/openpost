package publisher

import (
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

const trackedSourceSettings = `{"link":{"destinations":{"account-1":{"mode":"post"}}},"tracked_links":[
	{"account_id":"account-1","link_id":"link-1","url":"https://shop.test/new?id=1","short_url":"https://go.test/new","start":4,"end":30},
	{"account_id":"account-2","link_id":"link-2","url":"https://shop.test/new?id=1","short_url":"https://go.test/other","start":4,"end":30}]}`

func seedTrackedPublication(t *testing.T, srv *publisherLifecycleTestServer) {
	t.Helper()
	ctx := t.Context()
	_, err := srv.db.NewUpdate().Model((*models.Rendition)(nil)).Set("output_profile = ?", "x.post").Where("id = ?", "rendition-1").Exec(ctx)
	require.NoError(t, err)
	_, err = srv.db.ExecContext(ctx, `INSERT INTO tracked_links (id, workspace_id, domain, slug, destination, created_by)
		VALUES ('link-1', 'ws-1', 'go.test', 'new', 'https://shop.test/new?id=1&utm_source=x', 'user-1')`)
	require.NoError(t, err)
	body := "Buy https://shop.test/new?id=1 today"
	_, err = srv.db.NewInsert().Model(&models.PublicationSegment{ID: "source", PublicationID: "publication-1", Body: body, SettingsJSON: trackedSourceSettings}).Exec(ctx)
	require.NoError(t, err)
	_, err = srv.db.NewInsert().Model(&models.RenditionSegment{ID: "output", RenditionID: "rendition-1", PublicationSegmentID: "source", Body: body, SettingsJSON: `{}`, Status: models.RenditionStatusReady}).Exec(ctx)
	require.NoError(t, err)
}

func TestQueuedPublicationSendsTrackedURLAndFreezesItsLink(t *testing.T) {
	adapter := &fakePublisherAdapter{externalID: "tracked-post"}
	srv := newPublisherLifecycleTestServer(t, adapter)
	seedTrackedPublication(t, srv)
	require.NoError(t, srv.publishPublication(t))
	require.Equal(t, 1, adapter.publishCalls)
	require.Equal(t, "Buy https://go.test/new today", adapter.lastRequest.Content)
	require.Equal(t, "https://go.test/new", adapter.lastRequest.Settings["url"])
	require.NotContains(t, adapter.lastRequest.Settings, "tracked_links")

	var link models.TrackedLink
	require.NoError(t, srv.db.NewSelect().Model(&link).Where("id = 'link-1'").Scan(t.Context()))
	require.True(t, link.Locked)
	var source models.PublicationSegment
	require.NoError(t, srv.db.NewSelect().Model(&source).Where("id = 'source'").Scan(t.Context()))
	require.Equal(t, "Buy https://shop.test/new?id=1 today", source.Body)
}

func TestQueuedPublicationStopsBeforeWriteWhenItsTrackedLinkChanged(t *testing.T) {
	for name, change := range map[string]string{
		"paused":       `UPDATE tracked_links SET status = 'paused'`,
		"expired":      `UPDATE tracked_links SET expires_at = now() - interval '1 minute'`,
		"rerouted":     `UPDATE tracked_links SET destination = 'https://elsewhere.test'`,
		"switching":    `UPDATE tracked_links SET next_destination = 'https://shop.test/new?id=1', switch_at = now() + interval '1 hour'`,
		"split":        `UPDATE tracked_links SET targets = '[{"url":"https://shop.test/new?id=1","weight":50},{"url":"https://elsewhere.test","weight":50}]'`,
		"domain ended": `INSERT INTO tracked_link_domains (id, workspace_id, hostname, status, challenge, created_by) VALUES ('d', 'ws-1', 'go.test', 'disabled', 'c', 'user-1')`,
	} {
		t.Run(name, func(t *testing.T) {
			adapter := &fakePublisherAdapter{externalID: "never"}
			srv := newPublisherLifecycleTestServer(t, adapter)
			seedTrackedPublication(t, srv)
			ctx, payload := srv.authorizedPublicationJob(t)
			_, err := srv.db.ExecContext(t.Context(), change)
			require.NoError(t, err)
			jobErr := srv.service.HandlePublishPublicationJob(ctx, payload)
			require.Zero(t, adapter.publishCalls)
			var rendition models.Rendition
			require.NoError(t, srv.db.NewSelect().Model(&rendition).Where("id = 'rendition-1'").Scan(t.Context()))
			if name == "paused" || name == "expired" {
				// The approval still matches, so the owner gets a fixable failure.
				require.NoError(t, jobErr)
				require.Equal(t, models.RenditionStatusFailed, rendition.Status)
				require.Contains(t, rendition.ErrorMessage, "https://go.test/new")
				return
			}
			require.ErrorContains(t, jobErr, "authorization")
		})
	}
}
