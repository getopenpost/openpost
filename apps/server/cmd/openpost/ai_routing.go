package main

import (
	"strings"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/config"
)

const (
	contentAIRequestTimeout = 150 * time.Second
	contentAIMaxRetries     = 12
	// A four-option build runs the director, the writer and, after a creative
	// critique, one rewrite in sequence. Each request may take the full request
	// timeout, and the build must still finish inside its 10-minute job.
	publicationBuilderTimeout = 8 * time.Minute
)

func openRouterConfigs(cfg *config.Config) (ai.OpenRouterConfig, ai.OpenRouterConfig) {
	base := ai.OpenRouterConfig{
		APIKey:             cfg.AIAPIKey,
		BaseURL:            cfg.AIBaseURL,
		CompatibleEndpoint: strings.TrimSpace(cfg.AIBaseURL) != "",
		HTTPReferer:        cfg.PublicURL,
		XTitle:             "OpenPost",
	}
	imageConfig := base
	imageConfig.Provider = cfg.ImageCaptionProvider
	imageConfig.RequireZDR = cfg.ImageCaptionRequireZDR
	contentConfig := base
	contentConfig.Timeout = contentAIRequestTimeout
	contentConfig.MaxRetries = contentAIMaxRetries
	contentConfig.Provider = cfg.ContentAIProvider
	contentConfig.RequireZDR = cfg.ContentAIRequireZDR
	return imageConfig, contentConfig
}

// openRouterDecisionConfig builds the dedicated decision-model client config.
// It returns ok=false when decisions are disabled, no AI key is configured, or
// no decision model is set.
func openRouterDecisionConfig(cfg *config.Config) (ai.OpenRouterConfig, bool) {
	if strings.TrimSpace(cfg.AIAPIKey) == "" || !cfg.DecisionAIEnabled || cfg.EffectiveDecisionModel() == "" {
		return ai.OpenRouterConfig{}, false
	}
	return ai.OpenRouterConfig{
		APIKey:             cfg.AIAPIKey,
		BaseURL:            cfg.AIBaseURL,
		CompatibleEndpoint: strings.TrimSpace(cfg.AIBaseURL) != "",
		HTTPReferer:        cfg.PublicURL,
		XTitle:             "OpenPost",
		Timeout:            contentAIRequestTimeout,
		Provider:           cfg.EffectiveDecisionProvider(),
		RequireZDR:         cfg.EffectiveDecisionRequireZDR(),
	}, true
}
