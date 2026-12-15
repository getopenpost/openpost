package main

import (
	"testing"

	"github.com/openpost/backend/internal/config"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/stretchr/testify/require"
)

func TestPublicationBuilderDeadlineFitsItsSequentialRequests(t *testing.T) {
	// Director, writer, and one rewrite after the creative critique.
	require.GreaterOrEqual(t, publicationBuilderTimeout, 3*contentAIRequestTimeout)
	require.Less(t, publicationBuilderTimeout, jobregistry.Timeout(jobregistry.TypePublicationBuild))
}

func TestOpenRouterDecisionConfigRespectsEnablementRoutingAndGateway(t *testing.T) {
	cfg := &config.Config{
		AIAPIKey:             "or-key",
		PublicURL:            "https://app.openpo.st",
		DecisionAIEnabled:    true,
		DecisionModel:        "typesafe/jev-1.13",
		DecisionAIRequireZDR: true,
	}
	decisionCfg, ok := openRouterDecisionConfig(cfg)
	require.True(t, ok)
	require.Equal(t, "typesafe", decisionCfg.Provider)
	require.True(t, decisionCfg.RequireZDR)
	require.False(t, decisionCfg.CompatibleEndpoint)

	cfg.DecisionAIProvider = "azure/eu"
	decisionCfg, ok = openRouterDecisionConfig(cfg)
	require.True(t, ok)
	require.Equal(t, "azure/eu", decisionCfg.Provider)

	cfg.AIBaseURL = "https://gateway.example.test/v1"
	decisionCfg, ok = openRouterDecisionConfig(cfg)
	require.True(t, ok)
	require.True(t, decisionCfg.CompatibleEndpoint)
	require.Empty(t, decisionCfg.Provider)

	cfg.DecisionAIEnabled = false
	_, ok = openRouterDecisionConfig(cfg)
	require.False(t, ok)
}
