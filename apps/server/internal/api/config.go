package api

import (
	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/automationcatalog"
)

const (
	bearerSecurityScheme        = "bearerAuth"
	sessionCookieSecurityScheme = "sessionCookie"
)

// publicOperation says what stops one stranger from using up an operation that
// answers without signing in.
type publicOperation struct {
	// callerLimited operations refuse a request whose caller has used up their
	// own allowance, and a request without a known caller.
	callerLimited bool
	// unlimited is why an operation needs no caller limit.
	unlimited string
}

var limitedByCaller = publicOperation{callerLimited: true}

// publicOperations lists every operation that answers a request without an
// account. TestPublicOperationsLimitEveryCaller calls all registered operations
// and fails for one that is missing here or does not keep what it says.
var publicOperations = map[string]publicOperation{
	"begin-login-passkey":             limitedByCaller,
	"complete-oidc-login":             limitedByCaller,
	"confirm-email-verification":      limitedByCaller,
	"confirm-connection-link":         limitedByCaller,
	"consume-user-impersonation-link": limitedByCaller,
	"decide-review-link":              limitedByCaller,
	"discover-oidc-provider":          limitedByCaller,
	"exchange-native-oidc-handoff":    limitedByCaller,
	"finish-login-passkey":            limitedByCaller,
	"get-public-profile":              limitedByCaller,
	"ingest-feedback":                 limitedByCaller,
	"join-hosted-waitlist":            limitedByCaller,
	"login":                           limitedByCaller,
	"oidc-backchannel-logout":         limitedByCaller,
	"open-review-link":                limitedByCaller,
	"poll-cli-auth":                   limitedByCaller,
	"preview-connection-link":         limitedByCaller,
	"preview-workspace-invitation":    limitedByCaller,
	"register":                        limitedByCaller,
	"request-password-reset":          limitedByCaller,
	"resend-email-verification":       limitedByCaller,
	"reset-password":                  limitedByCaller,
	"review-connection-link":          limitedByCaller,
	"search-stock-media":              limitedByCaller,
	"select-stock-media":              limitedByCaller,
	"start-cli-auth":                  limitedByCaller,
	"start-connection-link":           limitedByCaller,
	"start-oidc-login":                limitedByCaller,
	"verify-login-recovery-code":      limitedByCaller,
	"verify-login-totp":               limitedByCaller,

	"create-purchase-choice":             {unlimited: "signs plan facts in memory and stores nothing"},
	"get-auth-configuration":             {unlimited: "reads settings of this instance"},
	"get-billing-checkout-config":        {unlimited: "reads settings in memory"},
	"get-diagnostics-public-config":      {unlimited: "reads one switch in memory"},
	"get-github-star-count":              {unlimited: "answers from one cached count shared by everybody"},
	"get-running-version":                {unlimited: "reads build facts in memory"},
	"get-telemetry-config":               {unlimited: "reads settings in memory"},
	"health-check":                       {unlimited: "must answer a probe at any time"},
	"health-probe":                       {unlimited: "must answer a probe at any time"},
	"ingest-diagnostics":                 {unlimited: "the diagnostics receiver has its own quotas"},
	"ingest-owner-posthog":               {unlimited: "requires a shared secret"},
	"list-capabilities":                  {unlimited: "reads a catalogue in memory"},
	"list-image-editor-presets":          {unlimited: "reads a catalogue in memory"},
	"list-login-oidc-providers":          {unlimited: "reads the few stored sign-in providers"},
	"list-public-image-editor-templates": {unlimited: "reads stored templates"},
	"list-stock-media-providers":         {unlimited: "reads a catalogue in memory"},
	"oauth-callback":                     {unlimited: "completes only a one-time request a signed-in person started"},
	"readiness-check":                    {unlimited: "must answer a probe at any time"},
	"unsubscribe-owner-email":            {unlimited: "acts only on a long random token, and mail services send it for many people"},
	"unsubscribe-owner-email-form":       {unlimited: "shows a fixed page"},
}

var optionalAuthOperationIDs = map[string]struct{}{
	"get-app-bootstrap":      {},
	"get-auth-session-state": {},
}

var sessionOnlyOperationIDs = map[string]struct{}{
	"append-provider-approval-review": {},
	"append-provider-runtime-control": {},
	"append-provider-certification":   {},
}

func configureAutomationContract(config *huma.Config) {
	if config.Components.SecuritySchemes == nil {
		config.Components.SecuritySchemes = make(map[string]*huma.SecurityScheme)
	}
	config.Components.SecuritySchemes[bearerSecurityScheme] = &huma.SecurityScheme{
		Type:         "http",
		Scheme:       "bearer",
		BearerFormat: "OpenPost API token or session JWT",
	}
	config.Components.SecuritySchemes[sessionCookieSecurityScheme] = &huma.SecurityScheme{
		Type: "apiKey",
		In:   "cookie",
		Name: "openpost_session",
	}
	config.Security = []map[string][]string{
		{bearerSecurityScheme: {}},
		{sessionCookieSecurityScheme: {}},
	}
	config.OnAddOperation = append(config.OnAddOperation, configureOperationContract)
}

func configureOperationContract(_ *huma.OpenAPI, operation *huma.Operation) {
	if _, optionalAuth := optionalAuthOperationIDs[operation.OperationID]; optionalAuth {
		operation.Security = []map[string][]string{
			{},
			{bearerSecurityScheme: {}},
			{sessionCookieSecurityScheme: {}},
		}
	}
	if _, sessionOnly := sessionOnlyOperationIDs[operation.OperationID]; sessionOnly {
		operation.Security = []map[string][]string{{sessionCookieSecurityScheme: {}}}
	}
	if _, public := publicOperations[operation.OperationID]; public {
		operation.Security = []map[string][]string{}
	}
	automation, ok := automationcatalog.Lookup(operation.OperationID)
	if !ok {
		return
	}
	if operation.Extensions == nil {
		operation.Extensions = make(map[string]any)
	}
	operation.Extensions["x-openpost-automation"] = automation.Metadata()
}
