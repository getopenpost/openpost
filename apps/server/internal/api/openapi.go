package api

import (
	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/handlers"
)

const openAPIDescription = "OpenPost HTTP API for workspace-scoped social publishing. Use it to inspect accounts and provider readiness, manage media and publications, schedule work, and read publishing results. Every operation still follows token scopes, workspace roles, plan limits, provider capabilities, and destination validation."

// OpenAPIConfig returns the shared public contract metadata used by the server and generator.
// It also installs the problem details error model, so both describe the same errors.
func OpenAPIConfig(version string) huma.Config {
	InstallProblemDetails()
	config := huma.DefaultConfig("OpenPost API", version)
	// The log keeps the handler's own words, so it reads them first.
	config.Transformers = append(config.Transformers, handlers.TrackServerProblem, handlers.ExplainLostDatabase)
	configureAutomationContract(&config)
	// Huma builds the reference URL while registering routes, before finalization.
	config.Servers = []*huma.Server{{URL: "https://example.com/api/v1"}}
	config.Info.Description = openAPIDescription
	config.Info.TermsOfService = "https://openpo.st/terms"
	config.Info.Contact = &huma.Contact{
		Name:  "OpenPost support",
		URL:   "https://openpo.st/contact",
		Email: "rodrigo@openpo.st",
	}
	config.Info.License = &huma.License{
		Name:       "AGPL-3.0-only",
		Identifier: "AGPL-3.0-only",
	}
	return config
}

// FinalizeOpenAPIContract adds connectivity metadata after routes and schemas are registered.
// Delaying this avoids binding generated schema example URLs to the Hosted service origin.
func FinalizeOpenAPIContract(api huma.API) {
	api.OpenAPI().Servers = []*huma.Server{
		{
			URL:         "https://app.openpo.st/api/v1",
			Description: "OpenPost Hosted service",
		},
		{
			URL:         "/api/v1",
			Description: "The OpenPost instance serving this contract",
		},
	}
}
