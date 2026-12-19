package providerreadiness

import (
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

func TestSnapchatPublicationRequiresProfileScope(t *testing.T) {
	app := platform.AppConfig{Provider: "snapchat", ClientID: "client", ClientSecret: "fixture", RedirectURI: "https://post.example/api/v1/accounts/snapchat/callback", SnapchatPublicProfileApproved: true}
	catalog, err := NewConfigurationCatalog(OperatorRuntimeApps([]platform.AppConfig{app}, ProviderEnvironmentDevelopment))
	require.NoError(t, err)
	service := NewService(&fakeLedger{
		control: RuntimeControl{State: RuntimeControlStateEnabled}, approvalErr: ErrLedgerFactNotFound, localErr: ErrLedgerFactNotFound, liveErr: ErrLedgerFactNotFound,
	}, ServiceOptions{Configurations: catalog, DefaultControl: RuntimeControlStateEnabled})
	capability, ok := capabilities.FindOutput("snapchat", "snapchat.story")
	require.True(t, ok)
	for _, operation := range []Operation{OperationPublishImmediate, OperationPublishScheduled} {
		input := PublicationDecisionInput{
			Provider: "snapchat", Capability: capability, Operation: operation, Intent: ExecutionIntentProduction,
			CurrentAccountReferenceHash: "sha256:" + strings.Repeat("f", 64),
			Authorization:               AuthorizationEvidence{State: AuthorizationStateValid, ValidatedAt: time.Now().Add(-time.Minute), ExpiresAt: time.Now().Add(time.Hour), GrantedScopes: []string{"snapchat-profile-api"}},
		}
		decision := service.DecidePublication(t.Context(), input)
		require.True(t, decision.Publishable, "%s: %+v", operation, decision.Blockers)
		input.Authorization.GrantedScopes = []string{"snapchat-marketing-api"}
		decision = service.DecidePublication(t.Context(), input)
		require.False(t, decision.Publishable)
		require.Len(t, decision.Blockers, 1)
		require.Equal(t, BlockerMissingScope, decision.Blockers[0].Code)
	}
}
