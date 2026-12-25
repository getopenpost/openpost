package handlers

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/stretchr/testify/require"
)

// A post that is live on one destination and was refused by another can only be
// corrected where it was refused, once, and never sent again where it is live.
func TestCorrectionNeverPostsAgainWhereThePostIsLive(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	ctx := t.Context()
	app := srv.handler.publicationHandler().publicationApplication()
	seedPipelinePublication(t, srv.db, models.PublicationStatusFailed)
	seedPipelineRendition(t, srv.db, "live", "x:live", models.RenditionStatusPublished, 0, time.Time{})
	seedPipelineRendition(t, srv.db, "refused", "x:refused", models.RenditionStatusFailed, 1, time.Time{})
	seedPipelineRendition(t, srv.db, "unconfirmed", "x:unconfirmed", models.RenditionStatusFailed, 2, time.Time{})
	deliveries := []models.ProviderDelivery{
		{ID: "d-refused", RenditionID: "refused", TargetKey: "x:refused", State: providerwrite.DeliveryRejected, CurrentAttemptID: "a-refused", RetrySafety: string(platform.PublishRetrySafe)},
		{ID: "d-unconfirmed", RenditionID: "unconfirmed", TargetKey: "x:unconfirmed", State: providerwrite.DeliveryAmbiguous, CurrentAttemptID: "a-unconfirmed", RetrySafety: string(platform.PublishRetryNever)},
	}
	for index := range deliveries {
		delivery := &deliveries[index]
		seedPipelineAttempt(t, srv.db, delivery.CurrentAttemptID, "", delivery.RenditionID, providerwrite.StatusDefiniteFailure)
		delivery.WorkspaceID, delivery.PublicationID, delivery.SocialAccountID, delivery.Provider = "ws-1", pipelinePublicationID, "account-1", "x"
		delivery.CurrentAttemptNumber, delivery.CurrentAttemptCreatedAt = 1, time.Now().UTC()
		_, err := srv.db.NewInsert().Model(delivery).Exec(ctx)
		require.NoError(t, err)
	}
	correct := func(targets ...string) (PublicationResponse, error) {
		input := CreatePublicationBody{WorkspaceID: "ws-1", SourceText: "Corrected", CorrectsPublicationID: pipelinePublicationID}
		for _, target := range targets {
			input.Renditions = append(input.Renditions, RenditionInput{SocialAccountID: "account-1", TargetKey: target, Body: "Corrected"})
		}
		return app.Create(ctx, "user-1", input)
	}

	_, err := correct("x:refused", "x:live")
	require.ErrorContains(t, err, "already went out there")
	_, err = correct("x:unconfirmed")
	require.ErrorContains(t, err, "already went out there")

	first, err := correct("x:refused")
	require.NoError(t, err)
	require.Equal(t, pipelinePublicationID, first.CorrectsPublicationID)
	require.Len(t, first.Renditions, 1)
	again, err := correct("x:refused")
	require.NoError(t, err)
	require.Equal(t, first.ID, again.ID, "a second press opens the same corrected draft")

	_, err = app.RetryRendition(ctx, "user-1", pipelinePublicationID, "account-1", "x:refused")
	require.ErrorContains(t, err, "corrected copy", "the original cannot race its own correction")
	_, err = app.RetryFailedRenditions(ctx, "user-1", pipelinePublicationID)
	require.Error(t, err)

	// Someone adds the live destination back in the composer.
	require.NoError(t, app.Update(ctx, "user-1", first.ID, PublicationUpdateBody{ExpectedRevision: first.Revision, Renditions: []RenditionInput{
		{SocialAccountID: "account-1", TargetKey: "x:refused", Body: "Corrected"},
		{SocialAccountID: "account-1", TargetKey: "x:live", Body: "Corrected"},
	}}))
	_, err = app.PublishNow(ctx, "user-1", first.ID, first.Revision+1, "")
	require.ErrorContains(t, err, "already on X")

	require.NoError(t, app.Update(ctx, "user-1", first.ID, PublicationUpdateBody{ExpectedRevision: first.Revision + 1, Renditions: []RenditionInput{
		{SocialAccountID: "account-1", TargetKey: "x:refused", Body: "Corrected"},
	}}))
	_, err = srv.db.NewDelete().Model((*models.Rendition)(nil)).Where("id = ?", "unconfirmed").Exec(ctx)
	require.NoError(t, err)
	_, err = app.PublishNow(ctx, "user-1", first.ID, first.Revision+2, "")
	require.NoError(t, err)
	var original models.Publication
	require.NoError(t, srv.db.NewSelect().Model(&original).Where("id = ?", pipelinePublicationID).Scan(ctx))
	require.False(t, original.FailureDismissedAt.IsZero(), "a correction on its way settles the failure it covers")
}
