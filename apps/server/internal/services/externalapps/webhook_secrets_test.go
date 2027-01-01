package externalapps

import (
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/apitokens"
	servicecrypto "github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/externalwebhooks"
	"github.com/stretchr/testify/require"
)

// Whatever ends an application's access to a workspace also ends the secret
// that signed its webhooks, and a waiting delivery stops instead of going out
// unsigned.
func TestEndingAccessClearsWebhookSecretsAndStopsDeliveries(t *testing.T) {
	t.Parallel()
	for name, end := range map[string]struct {
		run   func(t *testing.T, service *Service, applicationID, installationID string, authorize AuthorizeInput)
		ended []string
	}{
		"application revoked": {func(t *testing.T, service *Service, applicationID, _ string, _ AuthorizeInput) {
			require.NoError(t, service.RevokeApplication(t.Context(), applicationID))
		}, []string{"ws-1", "ws-2"}},
		"installation revoked": {func(t *testing.T, service *Service, _, installationID string, _ AuthorizeInput) {
			require.NoError(t, service.RevokeInstallation(t.Context(), "admin-1", installationID))
		}, []string{"ws-1", "ws-2"}},
		"workspace removed": {func(t *testing.T, service *Service, _, installationID string, _ AuthorizeInput) {
			require.NoError(t, service.RevokeWorkspaceGrant(t.Context(), "admin-1", installationID, "ws-1"))
		}, []string{"ws-1"}},
		"authorized again": {func(t *testing.T, service *Service, _, _ string, authorize AuthorizeInput) {
			_, err := service.Authorize(t.Context(), authorize)
			require.NoError(t, err)
		}, []string{"ws-1", "ws-2"}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			ctx := t.Context()
			db := newExternalAppsTestDB(t)
			seedExternalAppsTestData(t, db)
			service := NewService(db, apitokens.NewService(db), "https://app.openpost.test")
			encryptor := servicecrypto.NewTokenEncryptor("test-webhook-key")
			sealed, err := encryptor.Encrypt("signing-secret")
			require.NoError(t, err)
			now := time.Now().UTC()

			// The second application is never ended and must keep its secrets.
			install := func(appName string) (string, string, AuthorizeInput) {
				registered, err := service.RegisterApplication(ctx, RegisterApplicationInput{
					Name: appName, ClientType: ClientTypePublic, RedirectURIs: []string{"https://design.example/callback"},
					AllowedScopes: []string{ScopeEventsSubscribe}, CreatedByUserID: "operator-1",
				})
				require.NoError(t, err)
				input := AuthorizeInput{
					UserID: "admin-1", ClientID: registered.Application.ClientID, RedirectURI: "https://design.example/callback",
					Scopes:          []string{ScopeEventsSubscribe},
					WorkspaceGrants: []WorkspaceGrantInput{{WorkspaceID: "ws-1"}, {WorkspaceID: "ws-2"}},
					CodeChallenge:   pkceChallenge(strings.Repeat("v", 43)),
				}
				authorized, err := service.Authorize(ctx, input)
				require.NoError(t, err)
				for _, workspaceID := range []string{"ws-1", "ws-2"} {
					_, err := db.NewInsert().Model(&models.ExternalWebhookSubscription{
						ID: appName + "/" + workspaceID, InstallationID: authorized.InstallationID, WorkspaceID: workspaceID,
						URL: "https://hooks.example/", SecretHash: "secret-hash", SecretEncrypted: sealed, EventTypes: "published", CreatedAt: now,
					}).Exec(ctx)
					require.NoError(t, err)
				}
				return registered.Application.ID, authorized.InstallationID, input
			}
			applicationID, installationID, input := install("ended")
			install("kept")
			for _, workspaceID := range []string{"ws-1", "ws-2"} {
				for _, event := range []string{"waiting", "retrying"} {
					require.NoError(t, externalwebhooks.EnqueueEvent(ctx, db, models.PublicationLifecycleEvent{
						ID: event + "/" + workspaceID, WorkspaceID: workspaceID, Type: "published", MetadataJSON: `{}`, CreatedAt: now,
					}))
				}
			}
			_, err = db.ExecContext(ctx, `UPDATE external_webhook_deliveries SET status = 'failed', attempt_count = 1 WHERE event_id LIKE 'retrying/%'`)
			require.NoError(t, err)

			end.run(t, service, applicationID, installationID, input)

			ended := map[string]bool{}
			for _, workspaceID := range end.ended {
				ended["ended/"+workspaceID] = true
			}
			var subscriptions []models.ExternalWebhookSubscription
			require.NoError(t, db.NewSelect().Model(&subscriptions).Scan(ctx))
			require.Len(t, subscriptions, 4)
			for _, subscription := range subscriptions {
				if !ended[subscription.ID] {
					require.Equal(t, sealed, subscription.SecretEncrypted, subscription.ID)
					require.Equal(t, "secret-hash", subscription.SecretHash, subscription.ID)
					require.True(t, subscription.RevokedAt.IsZero(), subscription.ID)
					continue
				}
				require.Empty(t, subscription.SecretEncrypted, subscription.ID)
				require.Empty(t, subscription.SecretHash, subscription.ID)
				require.False(t, subscription.RevokedAt.IsZero(), subscription.ID)
			}

			webhooks := externalwebhooks.NewService(db, encryptor)
			var deliveries []models.ExternalWebhookDelivery
			require.NoError(t, db.NewSelect().Model(&deliveries).Scan(ctx))
			require.Len(t, deliveries, 8)
			handled := 0
			for _, delivery := range deliveries {
				if !ended[delivery.SubscriptionID] {
					continue
				}
				handled++
				// No error means the job ends here and is not tried again.
				require.NoError(t, webhooks.HandleJob(ctx, `{"delivery_id":"`+delivery.ID+`"}`))
				var after models.ExternalWebhookDelivery
				require.NoError(t, db.NewSelect().Model(&after).Where("id = ?", delivery.ID).Scan(ctx))
				require.Equal(t, delivery.AttemptCount, after.AttemptCount, "nothing may be sent")
				if delivery.Status == externalwebhooks.StatusPending {
					require.Equal(t, externalwebhooks.StatusCancelled, after.Status)
				}
			}
			require.Equal(t, 2*len(end.ended), handled)
		})
	}
}
