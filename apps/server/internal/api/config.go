package api

import (
	"strings"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/automationcatalog"
)

type operationClass string

const (
	classPublic       operationClass = "public"
	classWorkspace    operationClass = "workspace"
	classOrganization operationClass = "organization"
	classPerson       operationClass = "person"
	classInstance     operationClass = "instance"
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
	"finish-login-passkey":            limitedByCaller,
	"get-public-profile":              limitedByCaller,
	"ingest-diagnostics":              limitedByCaller,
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

// pathGroupClasses classifies every non-public API operation from the first
// segment of its path. TestEveryOperationIsClassifiedAndMatchesDeclaredSecurity
// fails for any new path group that is missing here or any entry that is gone.
var pathGroupClasses = map[string]operationClass{
	// Instance administration.
	"admin": classInstance,

	// The signed-in person's own account, credentials, and personal decisions.
	"api-tokens":                       classPerson,
	"app":                              classPerson,
	"auth":                             classPerson,
	"cli":                              classPerson,
	"diagnostics":                      classPerson,
	"external-applications":            classPerson,
	"feedback":                         classPerson,
	"organization-ownership-transfers": classPerson,
	"workspace-invitations":            classPerson,

	// Organization billing, governance, and shared theme libraries.
	"billing":       classOrganization,
	"organizations": classOrganization,
	"theme-assets":  classOrganization,
	"themes":        classOrganization,

	// Workspace-scoped content, accounts, media, automation, and settings.
	"account-features":          classWorkspace,
	"accounts":                  classWorkspace,
	"analytics":                 classWorkspace,
	"app-branding":              classWorkspace,
	"capabilities":              classWorkspace,
	"comments":                  classWorkspace,
	"connection-links":          classWorkspace,
	"crosspost-items":           classWorkspace,
	"crosspost-rules":           classWorkspace,
	"editor-agent":              classWorkspace,
	"engagement":                classWorkspace,
	"engagement-and-messaging":  classWorkspace,
	"external-comment-settings": classWorkspace,
	"external-webhooks":         classWorkspace,
	"growth":                    classWorkspace,
	"image-editor":              classWorkspace,
	"image-generations":         classWorkspace,
	"inbox":                     classWorkspace,
	"jobs":                      classWorkspace,
	"link-previews":             classWorkspace,
	"mcp":                       classWorkspace,
	"media":                     classWorkspace,
	"memes":                     classWorkspace,
	"messages":                  classWorkspace,
	"notifications":             classWorkspace,
	"people":                    classWorkspace,
	"post-builder":              classWorkspace,
	"posting-schedules":         classWorkspace,
	"prompts":                   classWorkspace,
	"provider-readiness":        classWorkspace,
	"publication-builds":        classWorkspace,
	"publication-opportunities": classWorkspace,
	"publication-reviews":       classWorkspace,
	"publications":              classWorkspace,
	"renditions":                classWorkspace,
	"repost-account-grants":     classWorkspace,
	"repost-automation":         classWorkspace,
	"repurpose-suggestions":     classWorkspace,
	"review-links":              classWorkspace,
	"scratchpad":                classWorkspace,
	"screenshot-templates":      classWorkspace,
	"search":                    classWorkspace,
	"social-sets":               classWorkspace,
	"theme-assignments":         classWorkspace,
	"theme-settings":            classWorkspace,
	"today":                     classWorkspace,
	"video-project-summaries":   classWorkspace,
	"video-projects":            classWorkspace,
	"voice-profile-assignments": classWorkspace,
	"voice-profiles":            classWorkspace,
	"website-start":             classWorkspace,
	"workflow-connections":      classWorkspace,
	"workflow-run-summaries":    classWorkspace,
	"workflow-runs":             classWorkspace,
	"workflow-sources":          classWorkspace,
	"workflows":                 classWorkspace,
	"workspaces":                classWorkspace,
}

// operationClassOverrides lists the individual operations whose class differs
// from their path group.
var operationClassOverrides = map[string]operationClass{
	// Person decisions under non-person path groups.
	"confirm-first-workspace-purchase": classPerson,
	"create-mcp-oauth-authorization":   classPerson,
	"update-notification-preferences":  classPerson,

	// Organization operations under workspace path groups.
	"create-workspace":                   classOrganization,
	"delete-workspace":                   classOrganization,
	"get-workspace-deletion-preview":     classOrganization,
	"update-app-branding":                classOrganization,
	"update-organization-theme-settings": classOrganization,

	// Workspace theme reads under organization theme path groups.
	"get-available-custom-theme": classWorkspace,
	"get-theme-asset-content":    classWorkspace,
	"list-available-themes":      classWorkspace,
	"list-built-in-themes":       classWorkspace,
	"resolve-theme":              classWorkspace,
}

// optionalAuthOperations return an anonymous state to callers without a
// credential they accept.
var optionalAuthOperations = map[string][]map[string][]string{
	// A phone paired with a code holds an API token and starts with this read.
	"get-app-bootstrap":      middleware.OptionalSecurity,
	"get-auth-session-state": middleware.OptionalSessionOnlySecurity,
}

// tokenSelfOperationIDs are the only other person-class operations an API token
// may call: reading who the token belongs to, signing out and revoking itself.
var tokenSelfOperationIDs = map[string]struct{}{
	"get-me":           {},
	"logout":           {},
	"revoke-api-token": {},
}

// sessionOnlyOperationOverrides lists workspace and organization operations
// that require a signed-in session even though their class defaults to allowing
// API tokens.
var sessionOnlyOperationOverrides = map[string]struct{}{
	// Organization ownership, member roles, and destructive deletion flows.
	"cancel-organization-checkout-attempts":    {},
	"delete-organization":                      {},
	"delete-workspace":                         {},
	"get-organization-deletion-preview":        {},
	"get-organization-ownership-transfer":      {},
	"get-workspace-deletion-preview":           {},
	"initiate-organization-ownership-transfer": {},
	"revoke-organization-ownership-transfer":   {},
	"update-organization-member-role":          {},

	// Interactive browser editor sessions and assistant.
	"close-editor-agent-session":       {},
	"editor-agent-assistant-status":    {},
	"get-editor-agent-browser-request": {},
	"poll-editor-agent-session":        {},
	"record-editor-library-choice":     {},
	"register-editor-agent-session":    {},
	"respond-editor-agent-request":     {},
	"run-editor-agent-assistant":       {},

	// Interactive browser account connection flows.
	"complete-zernio":        {},
	"configure-zernio":       {},
	"connect-zernio":         {},
	"create-connection-link": {},
	"disconnect-zernio":      {},
	"get-zernio-settings":    {},
	"list-connection-links":  {},
	"list-zernio-profiles":   {},
	"revoke-connection-link": {},
}

func operationPathGroup(path string) string {
	trimmed := strings.TrimPrefix(strings.TrimSpace(path), "/")
	if trimmed == "" {
		return ""
	}
	group, _, _ := strings.Cut(trimmed, "/")
	return group
}

func classifyOperation(operation *huma.Operation) (operationClass, bool) {
	if operation == nil {
		return "", false
	}
	if _, public := publicOperations[operation.OperationID]; public {
		return classPublic, true
	}
	if override, ok := operationClassOverrides[operation.OperationID]; ok {
		return override, true
	}
	class, ok := pathGroupClasses[operationPathGroup(operation.Path)]
	return class, ok
}

func configureAutomationContract(config *huma.Config) {
	if config.Components.SecuritySchemes == nil {
		config.Components.SecuritySchemes = make(map[string]*huma.SecurityScheme)
	}
	config.Components.SecuritySchemes[middleware.BearerSecurityScheme] = &huma.SecurityScheme{
		Type:         "http",
		Scheme:       "bearer",
		BearerFormat: "OpenPost API token or session JWT",
	}
	config.Components.SecuritySchemes[middleware.SessionCookieSecurityScheme] = &huma.SecurityScheme{
		Type: "apiKey",
		In:   "cookie",
		Name: "openpost_session",
	}
	config.Security = []map[string][]string{
		{middleware.BearerSecurityScheme: {}},
		{middleware.SessionCookieSecurityScheme: {}},
	}
	config.OnAddOperation = append(config.OnAddOperation, configureOperationContract)
}

func configureOperationContract(_ *huma.OpenAPI, operation *huma.Operation) {
	if security, optional := optionalAuthOperations[operation.OperationID]; optional {
		operation.Security = security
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
