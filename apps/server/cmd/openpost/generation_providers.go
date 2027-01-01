package main

import (
	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/config"
	"github.com/openpost/backend/internal/services/mediageneration"
)

// generationProviders lists who can make videos, images and audio, the
// preferred one first.
func generationProviders(cfg *config.Config) []mediageneration.Provider {
	return []mediageneration.Provider{{
		MediaProvider: ai.NewStudioRouter(cfg.StudioRouterBaseURL),
		ID:            "studiorouter",
		Name:          "Studio Router",
		KeysURL:       "https://studiorouter.com/dashboard#keys",
		ServerKey:     cfg.StudioRouterAPIKey,
	}}
}
