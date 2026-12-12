package publisher

import (
	"testing"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/stretchr/testify/require"
)

func TestPublisherWriteFailsClosedWithoutReadinessService(t *testing.T) {
	t.Parallel()
	adapter := &fakePublisherAdapter{}
	srv := newPublisherLifecycleTestServer(t, adapter)
	srv.service.SetProviderReadiness(nil)
	requireWriteBlockedByReadiness(t, srv, adapter)
}

func TestPublisherWriteFailsClosedWhenReadinessRepositoryFails(t *testing.T) {
	t.Parallel()
	adapter := &fakePublisherAdapter{}
	srv := newPublisherLifecycleTestServer(t, adapter)
	_, err := srv.db.ExecContext(t.Context(), "DROP TABLE provider_runtime_control_events")
	require.NoError(t, err)
	requireWriteBlockedByReadiness(t, srv, adapter)
}

func requireWriteBlockedByReadiness(t *testing.T, srv *publisherLifecycleTestServer, adapter *fakePublisherAdapter) {
	t.Helper()
	target := &deliveryTarget{
		publication:   &models.Publication{WorkspaceID: "ws-1"},
		account:       &models.SocialAccount{Platform: capabilities.ProviderX, AccountID: "x-account"},
		authorization: &models.PublicationAuthorization{SocialAccountID: "account-1", TargetKey: "x"},
		provider:      adapter, token: "access-token",
		readiness: &writeReadiness{
			capability: capabilities.Capability{Provider: capabilities.ProviderX, OutputProfile: "x.post"},
			operation:  providerreadiness.OperationPublishImmediate,
			intent:     providerreadiness.ExecutionIntentProduction,
		},
	}
	_, err := srv.service.publishProviderWithUsage(
		t.Context(), target.writeScope("readiness", "publish"), "publish",
		&platform.PublishRequest{Content: "Readiness", Profile: models.ContentProfileShortText, OutputProfile: "x.post"},
		nil,
	)
	var notReady *providerreadiness.NotReadyError
	require.ErrorAs(t, err, &notReady)
	require.Equal(t, providerreadiness.EffectiveStateDegraded, notReady.Decision.State)
	require.False(t, notReady.Decision.Publishable)
	require.Contains(t, notReady.Decision.Blockers, providerreadiness.Blocker{Code: providerreadiness.BlockerReadinessUnavailable})
	require.Zero(t, adapter.publishCalls)
}
