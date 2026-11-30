package lifecycle_test

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/lifecycle"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestRetryEligibilityFollowsTheDeliveryProjection(t *testing.T) {
	t.Parallel()
	// NoFK: fixtures insert child rows without their parent rows (FK violation when enforced).
	db := testdb.NewNoFK(t)
	ctx := t.Context()
	now := time.Now().UTC()
	renditions := []models.Rendition{
		{ID: "safe", PublicationID: "post", SocialAccountID: "a", TargetKey: "x:a", Position: 2, Status: models.RenditionStatusFailed, SettingsJSON: "{}"},
		{ID: "idempotent", PublicationID: "post", SocialAccountID: "b", TargetKey: "x:b", Position: 1, Status: models.RenditionStatusFailed, SettingsJSON: "{}"},
		{ID: "ambiguous", PublicationID: "post", SocialAccountID: "c", TargetKey: "x:c", Position: 3, Status: models.RenditionStatusFailed, SettingsJSON: "{}"},
		{ID: "unrecorded", PublicationID: "post", SocialAccountID: "d", TargetKey: "x:d", Position: 4, Status: models.RenditionStatusFailed, SettingsJSON: "{}"},
		{ID: "published", PublicationID: "post", SocialAccountID: "e", TargetKey: "x:e", Position: 0, Status: models.RenditionStatusPublished, SettingsJSON: "{}"},
	}
	for index := range renditions {
		_, err := db.NewInsert().Model(&renditions[index]).Exec(ctx)
		require.NoError(t, err)
	}
	delivery := func(renditionID, targetKey, state string, safety platform.PublishRetrySafety) {
		t.Helper()
		_, err := db.NewInsert().Model(&models.ProviderDelivery{
			ID: "delivery-" + renditionID, WorkspaceID: "ws", PublicationID: "post", RenditionID: renditionID,
			SocialAccountID: "account", TargetKey: targetKey, Provider: "x", State: state, RetrySafety: string(safety),
			CurrentAttemptID: "attempt-" + renditionID, CurrentAttemptNumber: 1, CurrentAttemptCreatedAt: now,
		}).Exec(ctx)
		require.NoError(t, err)
	}
	delivery("safe", "x:a", providerwrite.DeliveryRejected, platform.PublishRetrySafe)
	delivery("idempotent", "x:b", providerwrite.DeliveryRejected, platform.PublishRetryIdempotent)
	delivery("ambiguous", "x:c", providerwrite.DeliveryAmbiguous, platform.PublishRetryNever)
	delivery("published", "x:e", providerwrite.DeliveryRejected, platform.PublishRetrySafe)

	retryable, err := lifecycle.RetryableFailedRenditions(ctx, db, "post")
	require.NoError(t, err)
	require.Len(t, retryable, 2)
	require.Equal(t, "idempotent", retryable[0].ID, "authored order")
	require.Equal(t, "safe", retryable[1].ID)

	byID := map[string]models.Rendition{}
	for _, rendition := range renditions {
		byID[rendition.ID] = rendition
	}
	inspected, err := lifecycle.RetryableDelivery(ctx, db, byID["safe"])
	require.NoError(t, err)
	require.Equal(t, "attempt-safe", inspected.CurrentAttemptID)
	_, err = lifecycle.RetryableDelivery(ctx, db, byID["ambiguous"])
	require.ErrorIs(t, err, lifecycle.ErrRetryNeedsRecovery)
	_, err = lifecycle.RetryableDelivery(ctx, db, byID["unrecorded"])
	require.ErrorIs(t, err, lifecycle.ErrRetryNoSafeOutcome)
	_, err = lifecycle.RetryableDelivery(ctx, db, byID["published"])
	require.ErrorIs(t, err, lifecycle.ErrRetryNotFailed)

	require.NoError(t, lifecycle.RequireUnchangedRetry(ctx, db, byID["safe"], inspected))
	_, err = db.NewUpdate().Model((*models.ProviderDelivery)(nil)).Set("current_attempt_id = ?", "attempt-newer").
		Where("rendition_id = ?", "safe").Exec(ctx)
	require.NoError(t, err)
	require.ErrorIs(t, lifecycle.RequireUnchangedRetry(ctx, db, byID["safe"], inspected), lifecycle.ErrRetryOutcomeChanged)
}
