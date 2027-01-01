package publisher

import (
	"context"
	"net/url"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/accountfeatures"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/mastodonapps"
	"github.com/openpost/backend/internal/services/postimport"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/tokenmanager"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestWorkerFindsServerConnectedAfterStartup(t *testing.T) {
	for _, network := range []string{"mastodon", "bluesky"} {
		t.Run(network, func(t *testing.T) {
			ctx := t.Context()
			db := testdb.New(t)
			enc := crypto.NewTokenEncryptor("test-secret-key")
			workerApps := mastodonapps.NewService(db, enc, mastodonapps.Options{})
			configs := []platform.AppConfig{{Provider: "bluesky"}}
			adapters, _, err := platform.BuildAdapterRegistry(configs, platform.RegistryOptions{})
			require.NoError(t, err)
			tokens := tokenmanager.NewTokenManager(db, enc)
			worker := NewService(db, tokens)
			worker.Adapters = platform.NewRegistry(adapters, workerApps)
			tokens.Adapters = worker.Adapters
			features := accountfeatures.NewService(db, worker.Adapters, nil)
			imports := postimport.NewService(db, tokens)
			imports.Adapters = worker.Adapters
			catalog, err := providerreadiness.NewConfigurationCatalog(providerreadiness.OperatorRuntimeApps(configs, providerreadiness.ProviderEnvironmentDevelopment))
			require.NoError(t, err)
			readiness := providerreadiness.NewService(providerreadiness.NewRepository(db), providerreadiness.ServiceOptions{
				InstanceApps: workerApps, Configurations: catalog,
				DefaultControl: providerreadiness.RuntimeControlStateEnabled,
			})
			worker.SetProviderReadiness(readiness)

			const server = "https://social.example"
			newProviderLifecycleTestServer(t, db, nil, network, models.ContentProfileShortText, "read write")
			_, err = db.NewUpdate().Model((*models.SocialAccount)(nil)).Set("instance_url = ?", server).Where("id = 'account-1'").Exec(ctx)
			require.NoError(t, err)
			_, err = db.NewUpdate().Model((*models.OAuthGrant)(nil)).Set("instance_url = ?", server).Where("id = 'grant-1'").Exec(ctx)
			require.NoError(t, err)
			if network == "mastodon" {
				encrypted, err := enc.Encrypt("client-secret")
				require.NoError(t, err)
				_, err = db.NewInsert().Model(&models.MastodonInstance{
					ID: "app", Provider: "mastodon", InstanceURL: server, Host: "social.example",
					ClientID: "original-client", ClientSecretEnc: encrypted, RedirectURI: "urn:ietf:wg:oauth:2.0:oob",
				}).Exec(ctx)
				require.NoError(t, err)
				web := mastodonapps.NewService(db, enc, mastodonapps.Options{Validator: func(context.Context, *url.URL) error { return nil }})
				_, _, err = platform.NewRegistry(nil, web).ConnectInstance(ctx, "pixelfed", server)
				require.NoError(t, err)
				var stored models.MastodonInstance
				require.NoError(t, db.NewSelect().Model(&stored).Where("id = 'app'").Scan(ctx))
				if stored.Provider != "mastodon" {
					t.Errorf("connect changed shared provider to %q", stored.Provider)
				}
			}
			publication := models.Publication{WorkspaceID: "ws-1"}
			rendition := models.Rendition{SocialAccountID: "account-1", Platform: network, Profile: models.ContentProfileShortText}
			target, err := worker.resolveDeliveryTarget(ctx, &publication, &rendition, nil, providerreadiness.ExecutionIntentProduction)
			require.NoError(t, err)
			require.Equal(t, network+":"+server, target.providerKey)
			require.Equal(t, "access-token", target.token)
			if network == "mastodon" {
				adapter := target.provider.(*platform.MastodonAdapter)
				require.Equal(t, server, adapter.InstanceURL())
				require.Equal(t, "original-client", adapter.AuthorizationGrantDescriptor().ProjectID)

				_, err = db.NewInsert().Model(&models.AccountFeature{
					WorkspaceID: "ws-1", SocialAccountID: "account-1", Feature: "grow", Enabled: true,
					DecidedByUserID: "user-1", Source: "user", DecidedAt: time.Now(),
				}).Exec(ctx)
				require.NoError(t, err)
				checkSupport := func(want bool) {
					t.Helper()
					enabled, err := features.IsEffectiveEnabled(ctx, "account-1", "grow")
					require.NoError(t, err)
					require.Equal(t, want, enabled)
					overview, err := imports.ReadOverview(ctx, "ws-1", "account-1", "", 10)
					require.NoError(t, err)
					require.Equal(t, want, overview.Support.Supported)
				}
				checkSupport(true)

				certification, err := readiness.ResolveCertificationContext(ctx, *target.account,
					target.readiness.capability.OutputProfile, providerreadiness.OperationPublishImmediate, nil, "")
				require.NoError(t, err)
				_, err = db.NewUpdate().Model((*models.MastodonInstance)(nil)).
					Set("client_id = 'renewed-client'").Where("id = 'app'").Exec(ctx)
				require.NoError(t, err)
				err = readiness.AppendCertification(ctx, "review", *target.account, providerreadiness.CertificationEvidence{Subject: certification.Subject})
				require.ErrorContains(t, err, "subject is not configured")
				renewed, err := worker.resolveDeliveryTarget(ctx, &publication, &rendition, nil, providerreadiness.ExecutionIntentProduction)
				require.NoError(t, err)
				require.Equal(t, "renewed-client", renewed.provider.(*platform.MastodonAdapter).AuthorizationGrantDescriptor().ProjectID)

				_, err = db.NewUpdate().Model((*models.MastodonInstance)(nil)).Set("blocked_at=now()").Where("id='app'").Exec(ctx)
				require.NoError(t, err)
				checkSupport(false)
				_, err = worker.resolveDeliveryTarget(ctx, &publication, &rendition, nil, providerreadiness.ExecutionIntentProduction)
				require.Error(t, err)
			} else {
				require.Equal(t, server, target.provider.(*platform.BlueskyAdapter).PDSURL())
			}
		})
	}
}
