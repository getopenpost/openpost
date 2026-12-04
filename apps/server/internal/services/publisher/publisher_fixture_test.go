package publisher

import (
	"context"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/tokenmanager"
	"github.com/openpost/backend/internal/services/usage"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type publisherUsageTestServer struct {
	db      *bun.DB
	service *Service
	usage   *usage.Service
	adapter *fakePublisherAdapter
}

func newPublisherUsageTestServer(t *testing.T, adapter *fakePublisherAdapter) *publisherUsageTestServer {
	t.Helper()

	db := testdb.NewNoFK(t)

	encryptor := crypto.NewTokenEncryptor("test-secret-key")
	encAccess, err := encryptor.Encrypt("access-token")
	require.NoError(t, err)

	ctx := context.Background()
	_, err = db.NewInsert().Model(&models.Workspace{ID: "ws-1", Name: "Launch"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.SocialAccount{
		ID:             "account-1",
		WorkspaceID:    "ws-1",
		Platform:       "x",
		AccountID:      "x-account",
		Slug:           "x-account",
		AccessTokenEnc: encAccess,
		IsActive:       true,
		CreatedAt:      time.Now().UTC(),
	}).Exec(ctx)
	require.NoError(t, err)

	manager := tokenmanager.NewTokenManager(db, encryptor)
	manager.SetProvider("x", adapter)
	usageSvc := usage.NewService(db)
	service := NewService(db, manager)
	service.SetProvider("x", adapter)
	service.SetUsage(usageSvc)
	enableSelfHostedPublisherReadiness(t, db, service, "x", "account-1")

	return &publisherUsageTestServer{db: db, service: service, usage: usageSvc, adapter: adapter}
}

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
