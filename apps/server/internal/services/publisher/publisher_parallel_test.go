package publisher

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

// slowFirstAccount answers for its first account only once another account
// has published, the way a long video upload holds up one network.
type slowFirstAccount struct {
	*fakePublisherAdapter
	mu    sync.Mutex
	order []string
	other chan struct{}
}

func (p *slowFirstAccount) Publish(_ context.Context, _, accountID string, req *platform.PublishRequest) (platform.PublishResult, error) {
	if err := req.BeginWrite(platform.PublishResult{ProviderState: "sending", RetrySafety: platform.PublishRetryNever}); err != nil {
		return platform.PublishResult{}, err
	}
	if accountID == "x-account" {
		select {
		case <-p.other:
		case <-time.After(5 * time.Second):
			return platform.PublishResult{}, errors.New("the other account waited for this one")
		}
	}
	p.mu.Lock()
	p.order = append(p.order, req.Content)
	p.mu.Unlock()
	if accountID == "other-account" {
		close(p.other)
	}
	result := platform.AcceptedPublishResult("external-" + req.Content)
	return result, req.Checkpoint(result)
}

func TestAccountsPublishTogetherAndKeepTheirOwnOrder(t *testing.T) {
	t.Parallel()
	base := &fakePublisherAdapter{}
	srv := newPublisherLifecycleTestServer(t, base)
	adapter := &slowFirstAccount{fakePublisherAdapter: base, other: make(chan struct{})}
	srv.service.SetProvider("x", adapter)
	var account models.SocialAccount
	require.NoError(t, srv.db.NewSelect().Model(&account).Where("id = ?", "account-1").Scan(t.Context()))
	account.ID, account.AccountID, account.Slug = "account-2", "other-account", "other-account"
	_, err := srv.db.NewInsert().Model(&account).Exec(t.Context())
	require.NoError(t, err)
	_, err = srv.db.NewUpdate().Model((*models.Rendition)(nil)).Set("body = 'first'").Where("id = ?", "rendition-1").Exec(t.Context())
	require.NoError(t, err)
	renditions := []models.Rendition{
		{ID: "rendition-2", PublicationID: "publication-1", SocialAccountID: "account-1", TargetKey: "second-channel", Position: 1, Platform: "x", Profile: models.ContentProfileShortText, Body: "second", Status: models.RenditionStatusReady},
		{ID: "rendition-3", PublicationID: "publication-1", SocialAccountID: "account-2", Position: 2, Platform: "x", Profile: models.ContentProfileShortText, Body: "other", Status: models.RenditionStatusReady},
	}
	_, err = srv.db.NewInsert().Model(&renditions).Exec(t.Context())
	require.NoError(t, err)

	require.NoError(t, srv.publishPublication(t))

	require.Equal(t, []string{"other", "first", "second"}, adapter.order)
	published, err := srv.db.NewSelect().Model((*models.Rendition)(nil)).Where("status = ?", models.RenditionStatusPublished).Count(t.Context())
	require.NoError(t, err)
	require.EqualValues(t, 3, published)
	var publication models.Publication
	require.NoError(t, srv.db.NewSelect().Model(&publication).Where("id = ?", "publication-1").Scan(t.Context()))
	require.Equal(t, models.PublicationStatusPublished, publication.Status)
}
