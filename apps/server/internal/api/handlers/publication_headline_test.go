package handlers

import (
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestPublishedListRowsCarryOneMeasuredResult(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	seedPublicationAuthorizationHandlerFixture(t, db)
	ctx := t.Context()
	seedHandlerAccount(t, db, "account-2", "bluesky")
	seedHandlerRendition(t, db, "rendition-2", "publication-1", "account-2", "bluesky", "Authorized body", models.RenditionStatusPublished)
	_, err := db.NewUpdate().Model((*models.Publication)(nil)).
		Set("status = ?", models.PublicationStatusPublished).Where("id = ?", "publication-1").Exec(ctx)
	require.NoError(t, err)
	measure := func(rendition, account, network, metrics string) {
		t.Helper()
		_, err := db.NewInsert().Model(&models.AnalyticsSyncState{
			ID: "rendition:" + rendition, WorkspaceID: "workspace-1", SubjectType: "rendition", SubjectID: rendition,
			SocialAccountID: account, Platform: network, Status: "synced", MetricsJSON: metrics, MetricMetadataJSON: "{}",
		}).Exec(ctx)
		require.NoError(t, err)
	}
	h := &PublicationHandler{db: db}
	read := func() *PublicationResponse {
		t.Helper()
		page, err := h.listPublicationsPage(ctx, &ListPublicationsInput{WorkspaceID: "workspace-1"}, "")
		require.NoError(t, err)
		require.NoError(t, attachHeadlineMetrics(ctx, db, "workspace-1", page.Body))
		require.Len(t, page.Body, 1)
		return &page.Body[0]
	}

	require.Nil(t, read().HeadlineMetric, "unmeasured is not zero")

	measure("rendition-2", "account-2", "bluesky", `{"likes":4,"comments":2}`)
	require.Equal(t, "engagements", read().HeadlineMetric.Kind)
	require.EqualValues(t, 6, read().HeadlineMetric.Value)

	measure("rendition-1", "account-1", "x", `{"impressions":1240,"likes":31}`)
	require.Equal(t, "views", read().HeadlineMetric.Kind)
	require.EqualValues(t, 1240, read().HeadlineMetric.Value)

	require.Nil(t, func() *PublicationResponse {
		page, err := h.listPublicationsPage(ctx, &ListPublicationsInput{WorkspaceID: "workspace-1"}, "")
		require.NoError(t, err)
		require.NoError(t, attachHeadlineMetrics(ctx, db, "another-workspace", page.Body))
		return &page.Body[0]
	}().HeadlineMetric)
}
