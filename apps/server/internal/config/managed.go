package config

import (
	"fmt"
	"net/mail"
	"net/url"
	"strconv"
	"strings"

	"github.com/openpost/backend/internal/platform/zernio"
)

type ManagedSettingKind string

const (
	ManagedSettingBoolean ManagedSettingKind = "boolean"
	ManagedSettingInteger ManagedSettingKind = "integer"
	ManagedSettingString  ManagedSettingKind = "string"
	ManagedSettingSecret  ManagedSettingKind = "secret"
	ManagedSettingURL     ManagedSettingKind = "url"
	ManagedSettingEmail   ManagedSettingKind = "email"
	ManagedSettingEnum    ManagedSettingKind = "enum"
	ManagedSettingList    ManagedSettingKind = "list"
)

type ManagedSettingOption struct {
	Value string
	Label string
}

// ManagedSettingDefinition is the allowlist used by the admin configuration
// API. Bootstrap, database, encryption, network, and storage settings remain
// deployment-owned because OpenPost needs them before it can read this
// database-backed layer. Billing is safe here because runtime validation and
// billing service construction happen after stored instance settings load.
type ManagedSettingDefinition struct {
	Key         string
	Group       string
	Label       string
	Description string
	Kind        ManagedSettingKind
	Secret      bool
	Optional    bool
	MinValue    *int64
	MaxValue    *int64
	EnvVars     []string
	Options     []ManagedSettingOption
}

func int64Ptr(v int64) *int64 { return &v }

var managedSettingDefinitions = []ManagedSettingDefinition{
	{Key: "OPENPOST_DISABLE_REGISTRATIONS", Group: "accounts", Label: "Disable new registrations", Description: "Stop new password and identity-provider registrations once the first account exists. Invitations and existing users are not affected.", Kind: ManagedSettingBoolean, EnvVars: []string{"OPENPOST_DISABLE_REGISTRATIONS"}},
	{Key: "OPENPOST_OAUTH_DYNAMIC_REGISTRATION_ENABLED", Group: "authentication", Label: "OAuth dynamic client registration", Description: "Allow external applications to register OAuth clients without operator approval.", Kind: ManagedSettingBoolean, EnvVars: []string{"OPENPOST_OAUTH_DYNAMIC_REGISTRATION_ENABLED"}},
	{Key: "OPENPOST_PUBLIC_PROFILES_ENABLED", Group: "accounts", Label: "Public profiles", Description: "Allow users to publish username-based profiles with per-field visibility controls.", Kind: ManagedSettingBoolean, EnvVars: []string{"OPENPOST_PUBLIC_PROFILES_ENABLED"}},
	{Key: "OPENPOST_LEGAL_ACCEPTANCE_REQUIRED", Group: "accounts", Label: "Require legal acceptance", Description: "Require users to accept the configured terms and privacy policy versions.", Kind: ManagedSettingBoolean, EnvVars: []string{"OPENPOST_LEGAL_ACCEPTANCE_REQUIRED"}},
	{Key: "OPENPOST_TERMS_URL", Group: "accounts", Label: "Terms URL", Description: "Public URL for the terms of service.", Kind: ManagedSettingURL, Optional: true, EnvVars: []string{"OPENPOST_TERMS_URL"}},
	{Key: "OPENPOST_PRIVACY_URL", Group: "accounts", Label: "Privacy URL", Description: "Public URL for the privacy policy.", Kind: ManagedSettingURL, Optional: true, EnvVars: []string{"OPENPOST_PRIVACY_URL"}},
	{Key: "OPENPOST_TERMS_VERSION", Group: "accounts", Label: "Terms version", Description: "Version recorded when a user accepts the terms.", Kind: ManagedSettingString, Optional: true, EnvVars: []string{"OPENPOST_TERMS_VERSION"}},
	{Key: "OPENPOST_PRIVACY_VERSION", Group: "accounts", Label: "Privacy version", Description: "Version recorded when a user accepts the privacy policy.", Kind: ManagedSettingString, Optional: true, EnvVars: []string{"OPENPOST_PRIVACY_VERSION"}},
	{Key: "OPENPOST_SUPPORT_EMAIL", Group: "accounts", Label: "Support email", Description: "Contact address shown in account and policy flows.", Kind: ManagedSettingEmail, Optional: true, EnvVars: []string{"OPENPOST_SUPPORT_EMAIL"}},
	{Key: "OPENPOST_UPDATE_CHECK_ENABLED", Group: "accounts", Label: "Release checks", Description: "Check for new stable OpenPost releases in Instance settings.", Kind: ManagedSettingBoolean, EnvVars: []string{"OPENPOST_UPDATE_CHECK_ENABLED"}},

	{Key: "OPENPOST_PADDLE_API_KEY", Group: "billing", Label: "Paddle API key", Description: "Write-only server key used to reconcile customers and subscriptions and create portal sessions.", Kind: ManagedSettingSecret, Secret: true, Optional: true, EnvVars: []string{"OPENPOST_PADDLE_API_KEY"}},
	{Key: "OPENPOST_PADDLE_ENVIRONMENT", Group: "billing", Label: "Paddle environment", Description: "Explicitly set sandbox for testing or production for live billing.", Kind: ManagedSettingString, Optional: true, EnvVars: []string{"OPENPOST_PADDLE_ENVIRONMENT"}},
	{Key: "OPENPOST_PADDLE_CLIENT_TOKEN", Group: "billing", Label: "Paddle client token", Description: "Browser-safe token used to initialize Paddle.js checkout and localized price previews.", Kind: ManagedSettingString, Optional: true, EnvVars: []string{"OPENPOST_PADDLE_CLIENT_TOKEN"}},
	{Key: "OPENPOST_PADDLE_WEBHOOK_SECRET", Group: "billing", Label: "Paddle webhook secret", Description: "Write-only endpoint secret used to verify raw Paddle webhook requests.", Kind: ManagedSettingSecret, Secret: true, Optional: true, EnvVars: []string{"OPENPOST_PADDLE_WEBHOOK_SECRET"}},
	{Key: "OPENPOST_PADDLE_CHECKOUT_RETURN_URL", Group: "billing", Label: "Checkout return URL", Description: "OpenPost URL Paddle returns customers to after checkout completes.", Kind: ManagedSettingURL, Optional: true, EnvVars: []string{"OPENPOST_PADDLE_CHECKOUT_RETURN_URL"}},
	{Key: "OPENPOST_PADDLE_FOUNDER_MONTHLY_PRICE_ID", Group: "billing", Label: "Solo monthly price ID", Description: "Paddle price used for monthly Solo subscriptions.", Kind: ManagedSettingString, Optional: true, EnvVars: []string{"OPENPOST_PADDLE_FOUNDER_MONTHLY_PRICE_ID"}},
	{Key: "OPENPOST_PADDLE_FOUNDER_ANNUAL_PRICE_ID", Group: "billing", Label: "Solo annual price ID", Description: "Paddle price used for annual Solo subscriptions.", Kind: ManagedSettingString, Optional: true, EnvVars: []string{"OPENPOST_PADDLE_FOUNDER_ANNUAL_PRICE_ID"}},
	{Key: "OPENPOST_PADDLE_TEAM_MONTHLY_PRICE_ID", Group: "billing", Label: "Team monthly price ID", Description: "Paddle price used for monthly Team subscriptions.", Kind: ManagedSettingString, Optional: true, EnvVars: []string{"OPENPOST_PADDLE_TEAM_MONTHLY_PRICE_ID"}},
	{Key: "OPENPOST_PADDLE_TEAM_ANNUAL_PRICE_ID", Group: "billing", Label: "Team annual price ID", Description: "Paddle price used for annual Team subscriptions.", Kind: ManagedSettingString, Optional: true, EnvVars: []string{"OPENPOST_PADDLE_TEAM_ANNUAL_PRICE_ID"}},
	{Key: "OPENPOST_PADDLE_AGENCY_MONTHLY_PRICE_ID", Group: "billing", Label: "Agency monthly price ID", Description: "Paddle price used for monthly Agency subscriptions.", Kind: ManagedSettingString, Optional: true, EnvVars: []string{"OPENPOST_PADDLE_AGENCY_MONTHLY_PRICE_ID"}},
	{Key: "OPENPOST_PADDLE_AGENCY_ANNUAL_PRICE_ID", Group: "billing", Label: "Agency annual price ID", Description: "Paddle price used for annual Agency subscriptions.", Kind: ManagedSettingString, Optional: true, EnvVars: []string{"OPENPOST_PADDLE_AGENCY_ANNUAL_PRICE_ID"}},

	{Key: "OPENPOST_EMAIL_VERIFICATION_REQUIRED", Group: "email", Label: "Require email verification", Description: "Require a six-digit email code before a password account can sign in.", Kind: ManagedSettingBoolean, EnvVars: []string{"OPENPOST_EMAIL_VERIFICATION_REQUIRED"}},
	{Key: "OPENPOST_EMAIL_PROVIDER", Group: "email", Label: "Email provider", Description: "Delivery service for authentication and user notification messages.", Kind: ManagedSettingEnum, Optional: true, EnvVars: []string{"OPENPOST_EMAIL_PROVIDER"}, Options: []ManagedSettingOption{{Value: "", Label: "Not configured"}, {Value: "smtp", Label: "SMTP"}, {Value: "resend", Label: "Resend"}, {Value: "cloudflare", Label: "Cloudflare Email"}}},
	{Key: "OPENPOST_EMAIL_FROM", Group: "email", Label: "From address", Description: "Sender address used for authentication and notification messages.", Kind: ManagedSettingString, Optional: true, EnvVars: []string{"OPENPOST_EMAIL_FROM", "OPENPOST_SMTP_FROM"}},
	{Key: "OPENPOST_RESEND_API_KEY", Group: "email", Label: "Resend API key", Description: "API key used only when Resend is selected.", Kind: ManagedSettingSecret, Secret: true, Optional: true, EnvVars: []string{"OPENPOST_RESEND_API_KEY"}},
	{Key: "OPENPOST_CLOUDFLARE_EMAIL_ACCOUNT_ID", Group: "email", Label: "Cloudflare account ID", Description: "Cloudflare account that owns the email sending service.", Kind: ManagedSettingString, Optional: true, EnvVars: []string{"OPENPOST_CLOUDFLARE_EMAIL_ACCOUNT_ID"}},
	{Key: "OPENPOST_CLOUDFLARE_EMAIL_API_TOKEN", Group: "email", Label: "Cloudflare API token", Description: "Scoped token used only for transactional email delivery.", Kind: ManagedSettingSecret, Secret: true, Optional: true, EnvVars: []string{"OPENPOST_CLOUDFLARE_EMAIL_API_TOKEN"}},
	{Key: "OPENPOST_EMAIL_DELIVERY_WEBHOOK_SECRET", Group: "email", Label: "Email delivery webhook secret", Description: "Write-only HMAC secret used to authenticate delivery outcome callbacks.", Kind: ManagedSettingSecret, Secret: true, Optional: true, EnvVars: []string{"OPENPOST_EMAIL_DELIVERY_WEBHOOK_SECRET"}},
	{Key: "OPENPOST_SMTP_HOST", Group: "email", Label: "SMTP host", Description: "Hostname of the SMTP server.", Kind: ManagedSettingString, Optional: true, EnvVars: []string{"OPENPOST_SMTP_HOST"}},
	{Key: "OPENPOST_SMTP_PORT", Group: "email", Label: "SMTP port", Description: "Port used to connect to the SMTP server.", Kind: ManagedSettingInteger, MinValue: int64Ptr(1), MaxValue: int64Ptr(65535), EnvVars: []string{"OPENPOST_SMTP_PORT"}},
	{Key: "OPENPOST_SMTP_USERNAME", Group: "email", Label: "SMTP username", Description: "Optional SMTP authentication username.", Kind: ManagedSettingString, Optional: true, EnvVars: []string{"OPENPOST_SMTP_USERNAME"}},
	{Key: "OPENPOST_SMTP_PASSWORD", Group: "email", Label: "SMTP password", Description: "Password used when the SMTP server requires authentication.", Kind: ManagedSettingSecret, Secret: true, Optional: true, EnvVars: []string{"OPENPOST_SMTP_PASSWORD"}},
	{Key: "OPENPOST_SMTP_TLS_MODE", Group: "email", Label: "SMTP TLS mode", Description: "Transport security used for the SMTP connection.", Kind: ManagedSettingEnum, EnvVars: []string{"OPENPOST_SMTP_TLS_MODE"}, Options: []ManagedSettingOption{{Value: "starttls", Label: "STARTTLS"}, {Value: "tls", Label: "TLS"}, {Value: "none", Label: "None"}}},
	{Key: "OPENPOST_SMTP_SERVER_NAME", Group: "email", Label: "SMTP TLS server name", Description: "Optional TLS server name override used for certificate verification.", Kind: ManagedSettingString, Optional: true, EnvVars: []string{"OPENPOST_SMTP_SERVER_NAME"}},

	{Key: "OPENPOST_AUTH_GOOGLE_CLIENT_ID", Group: "authentication", Label: "Google client ID", Description: "OAuth client ID for first-party Google sign-in and account linking.", Kind: ManagedSettingString, Optional: true, EnvVars: []string{"OPENPOST_AUTH_GOOGLE_CLIENT_ID"}},
	{Key: "OPENPOST_AUTH_GOOGLE_CLIENT_SECRET", Group: "authentication", Label: "Google client secret", Description: "OAuth client secret for first-party Google sign-in and account linking.", Kind: ManagedSettingSecret, Secret: true, Optional: true, EnvVars: []string{"OPENPOST_AUTH_GOOGLE_CLIENT_SECRET"}},
	{Key: "OPENPOST_OIDC_ISSUER", Group: "authentication", Label: "OIDC issuer", Description: "Issuer URL for the operator-managed OpenID Connect provider.", Kind: ManagedSettingURL, Optional: true, EnvVars: []string{"OPENPOST_OIDC_ISSUER"}},
	{Key: "OPENPOST_OIDC_CLIENT_ID", Group: "authentication", Label: "OIDC client ID", Description: "Client ID for the operator-managed OpenID Connect provider.", Kind: ManagedSettingString, Optional: true, EnvVars: []string{"OPENPOST_OIDC_CLIENT_ID"}},
	{Key: "OPENPOST_OIDC_CLIENT_SECRET", Group: "authentication", Label: "OIDC client secret", Description: "Client secret for the operator-managed OpenID Connect provider.", Kind: ManagedSettingSecret, Secret: true, Optional: true, EnvVars: []string{"OPENPOST_OIDC_CLIENT_SECRET"}},
	{Key: "OPENPOST_OIDC_NAME", Group: "authentication", Label: "OIDC display name", Description: "Name shown to users for the operator-managed identity provider.", Kind: ManagedSettingString, EnvVars: []string{"OPENPOST_OIDC_NAME"}},
	{Key: "OPENPOST_OIDC_SCOPES", Group: "authentication", Label: "OIDC scopes", Description: "Space- or comma-separated OpenID Connect scopes.", Kind: ManagedSettingList, EnvVars: []string{"OPENPOST_OIDC_SCOPES"}},
	{Key: "OPENPOST_OIDC_JIT_ENABLED", Group: "authentication", Label: "OIDC just-in-time users", Description: "Allow the OIDC provider to create a user on first sign-in.", Kind: ManagedSettingBoolean, EnvVars: []string{"OPENPOST_OIDC_JIT_ENABLED"}},
	{Key: "OPENPOST_OIDC_BOOTSTRAP_ALLOWLIST", Group: "authentication", Label: "OIDC bootstrap subjects", Description: "Subject identifiers allowed to bootstrap organization SSO administration.", Kind: ManagedSettingList, Optional: true, EnvVars: []string{"OPENPOST_OIDC_BOOTSTRAP_ALLOWLIST"}},
	{Key: "OPENPOST_SSO_BREAK_GLASS_EMAILS", Group: "authentication", Label: "SSO break-glass emails", Description: "Accounts that retain direct access if organization SSO is unavailable.", Kind: ManagedSettingList, Optional: true, EnvVars: []string{"OPENPOST_SSO_BREAK_GLASS_EMAILS"}},
	{Key: "OPENPOST_OIDC_NATIVE_CALLBACK_URL", Group: "authentication", Label: "Native OIDC callback", Description: "Callback URI used by native OpenPost clients.", Kind: ManagedSettingString, EnvVars: []string{"OPENPOST_OIDC_NATIVE_CALLBACK_URL"}},

	{Key: "OPENPOST_IMAGE_EDITOR_ENABLED", Group: "features", Label: "OpenPost Image Editor", Description: "Enable the design workspace and its model assets.", Kind: ManagedSettingBoolean, EnvVars: []string{"OPENPOST_IMAGE_EDITOR_ENABLED"}},
	{Key: "OPENPOST_IMAGE_EDITOR_MODEL_BASE_URL", Group: "features", Label: "OpenPost Image Editor model path", Description: "URL or application path used to load OpenPost Image Editor models.", Kind: ManagedSettingString, EnvVars: []string{"OPENPOST_IMAGE_EDITOR_MODEL_BASE_URL"}},
	{Key: "OPENPOST_MEME_GENERATOR_ENABLED", Group: "features", Label: "Meme generator", Description: "Enable OpenPost's built-in meme templates and local renderer.", Kind: ManagedSettingBoolean, EnvVars: []string{"OPENPOST_MEME_GENERATOR_ENABLED"}},
	{Key: "FAL_KEY", Group: "features", Label: "fal API key", Description: "Server-only key for Image Editor generation and edits, including request billing access.", Kind: ManagedSettingSecret, Secret: true, Optional: true, EnvVars: []string{"FAL_KEY"}},
	{Key: "OPENPOST_CONTENT_AI_PROVIDER", Group: "features", Label: "Content AI provider", Description: "Exact OpenRouter provider used for post and meme generation.", Kind: ManagedSettingString, Optional: true, EnvVars: []string{"OPENPOST_CONTENT_AI_PROVIDER"}},
	{Key: "OPENPOST_CONTENT_AI_REQUIRE_ZDR", Group: "features", Label: "Content AI zero retention", Description: "Restrict post and meme generation to OpenRouter endpoints with zero data retention.", Kind: ManagedSettingBoolean, EnvVars: []string{"OPENPOST_CONTENT_AI_REQUIRE_ZDR"}},
	{Key: "OPENPOST_DECISION_AI_ENABLED", Group: "features", Label: "AI decisions", Description: "Enable structured AI decision evaluations independently of text generation.", Kind: ManagedSettingBoolean, EnvVars: []string{"OPENPOST_DECISION_AI_ENABLED"}},
	{Key: "OPENPOST_DECISION_MODEL", Group: "features", Label: "Decision model", Description: "OpenRouter Decisions model (or compatible gateway model) used for workflow routing, Post Builder checks, and structured classifications.", Kind: ManagedSettingString, EnvVars: []string{"OPENPOST_DECISION_MODEL", "OPENPOST_WORKFLOW_DECISION_MODEL"}},
	{Key: "OPENPOST_DECISION_AI_PROVIDER", Group: "features", Label: "Decision AI provider", Description: "Exact OpenRouter provider used for AI decisions. Defaults to typesafe for typesafe/* models.", Kind: ManagedSettingString, Optional: true, EnvVars: []string{"OPENPOST_DECISION_AI_PROVIDER"}},
	{Key: "OPENPOST_DECISION_AI_REQUIRE_ZDR", Group: "features", Label: "Decision AI zero retention", Description: "Restrict AI decisions to OpenRouter endpoints with zero data retention.", Kind: ManagedSettingBoolean, EnvVars: []string{"OPENPOST_DECISION_AI_REQUIRE_ZDR", "OPENPOST_CONTENT_AI_REQUIRE_ZDR", "OPENPOST_IMAGE_CAPTION_REQUIRE_ZDR"}},
	{Key: "OPENPOST_TEXT_GENERATION_MODEL", Group: "features", Label: "Text generation model", Description: "OpenRouter model used to build publication copy from an idea.", Kind: ManagedSettingString, EnvVars: []string{"OPENPOST_TEXT_GENERATION_MODEL"}},
	{Key: "OPENPOST_EDITOR_AGENT_MODEL", Group: "features", Label: "Editor assistant model", Description: "OpenRouter model used by the paid Hosted image and video editor assistant.", Kind: ManagedSettingString, EnvVars: []string{"OPENPOST_EDITOR_AGENT_MODEL"}},
	{Key: "OPENPOST_MEME_GENERATION_MODEL", Group: "features", Label: "Meme generation model", Description: "OpenRouter model used to select templates and write meme captions.", Kind: ManagedSettingString, EnvVars: []string{"OPENPOST_MEME_GENERATION_MODEL"}},
	{Key: "OPENPOST_STOCK_MEDIA_ENABLED", Group: "features", Label: "Stock media search", Description: "Enable stock search when at least one provider key is configured.", Kind: ManagedSettingBoolean, EnvVars: []string{"OPENPOST_STOCK_MEDIA_ENABLED"}},
	{Key: "OPENPOST_PEXELS_API_KEY", Group: "features", Label: "Pexels API key", Description: "Optional API key for Pexels stock search.", Kind: ManagedSettingSecret, Secret: true, Optional: true, EnvVars: []string{"OPENPOST_PEXELS_API_KEY"}},
	{Key: "OPENPOST_PEXELS_REQUESTS_PER_HOUR", Group: "features", Label: "Pexels requests an hour", Description: "What Pexels allows your key. Raise it only if Pexels did. OpenPost uses up to nine tenths.", Kind: ManagedSettingInteger, MinValue: int64Ptr(10), EnvVars: []string{"OPENPOST_PEXELS_REQUESTS_PER_HOUR"}},
	{Key: "OPENPOST_PEXELS_REQUESTS_PER_MONTH", Group: "features", Label: "Pexels requests a month", Description: "What Pexels allows your key. Raise it only if Pexels did. OpenPost uses up to nine tenths.", Kind: ManagedSettingInteger, MinValue: int64Ptr(10), EnvVars: []string{"OPENPOST_PEXELS_REQUESTS_PER_MONTH"}},
	{Key: "OPENPOST_UNSPLASH_ACCESS_KEY", Group: "features", Label: "Unsplash access key", Description: "Optional access key for Unsplash stock search.", Kind: ManagedSettingSecret, Secret: true, Optional: true, EnvVars: []string{"OPENPOST_UNSPLASH_ACCESS_KEY"}},
	{Key: "OPENPOST_UNSPLASH_REQUESTS_PER_HOUR", Group: "features", Label: "Unsplash requests an hour", Description: "What Unsplash allows your key: 50 for a new one, usually 1000 once approved. OpenPost uses up to nine tenths.", Kind: ManagedSettingInteger, MinValue: int64Ptr(10), EnvVars: []string{"OPENPOST_UNSPLASH_REQUESTS_PER_HOUR"}},
	{Key: "OPENPOST_PIXABAY_API_KEY", Group: "features", Label: "Pixabay API key", Description: "Optional API key for Pixabay stock search.", Kind: ManagedSettingSecret, Secret: true, Optional: true, EnvVars: []string{"OPENPOST_PIXABAY_API_KEY"}},
	{Key: "OPENPOST_FEEDBACK_ENABLED", Group: "features", Label: "In-app feedback", Description: "Send reports to the OpenPost team on Discord by default. Turn off to show the support link instead.", Kind: ManagedSettingBoolean, EnvVars: []string{"OPENPOST_FEEDBACK_ENABLED"}},
	{Key: "OPENPOST_FEEDBACK_DESTINATION_URL", Group: "features", Label: "Feedback destination", Description: "Set an HTTPS Discord webhook and a recipient name to receive reports instead of the OpenPost team.", Kind: ManagedSettingSecret, Secret: true, Optional: true, EnvVars: []string{"OPENPOST_FEEDBACK_DESTINATION_URL"}},
	{Key: "OPENPOST_FEEDBACK_RECIPIENT", Group: "features", Label: "Feedback recipient", Description: "Name shown before sending to your custom webhook. Leave blank for the OpenPost team.", Kind: ManagedSettingString, Optional: true, EnvVars: []string{"OPENPOST_FEEDBACK_RECIPIENT"}},
	{Key: "OPENPOST_FEEDBACK_SUPPORT_URL", Group: "features", Label: "Support link", Description: "Fallback URL shown when direct feedback delivery is unavailable.", Kind: ManagedSettingURL, Optional: true, EnvVars: []string{"OPENPOST_FEEDBACK_SUPPORT_URL"}},
	{Key: "OPENPOST_TELEMETRY_ENABLED", Group: "features", Label: "Product telemetry", Description: "Send privacy-limited product events and errors to the configured PostHog project after restart.", Kind: ManagedSettingBoolean, EnvVars: []string{"OPENPOST_TELEMETRY_ENABLED"}},
	{Key: "OPENPOST_POSTHOG_PROJECT_TOKEN", Group: "features", Label: "PostHog project token", Description: "Browser-safe write token for the operator-owned PostHog project.", Kind: ManagedSettingString, Optional: true, EnvVars: []string{"OPENPOST_POSTHOG_PROJECT_TOKEN"}},
	{Key: "OPENPOST_POSTHOG_API_HOST", Group: "features", Label: "PostHog server endpoint", Description: "Direct PostHog ingestion endpoint used by the OpenPost backend.", Kind: ManagedSettingURL, Optional: true, EnvVars: []string{"OPENPOST_POSTHOG_API_HOST"}},
	{Key: "OPENPOST_POSTHOG_BROWSER_HOST", Group: "features", Label: "PostHog browser endpoint", Description: "Browser ingestion endpoint or reverse proxy exposed to the OpenPost app.", Kind: ManagedSettingURL, Optional: true, EnvVars: []string{"OPENPOST_POSTHOG_BROWSER_HOST"}},
	{Key: "OPENPOST_POSTHOG_UI_HOST", Group: "features", Label: "PostHog UI host", Description: "PostHog application URL used by the browser SDK for generated links.", Kind: ManagedSettingURL, Optional: true, EnvVars: []string{"OPENPOST_POSTHOG_UI_HOST"}},
	{Key: "OPENPOST_TELEMETRY_ENVIRONMENT", Group: "features", Label: "Telemetry environment", Description: "Stable environment label attached to every event, such as production or staging.", Kind: ManagedSettingString, EnvVars: []string{"OPENPOST_TELEMETRY_ENVIRONMENT"}},

	{Key: "OPENPOST_DISABLE_LINKEDIN_THREAD_REPLIES", Group: "providers", Label: "Disable LinkedIn thread replies", Description: "Publish only the first segment of LinkedIn threads.", Kind: ManagedSettingBoolean, EnvVars: []string{"OPENPOST_DISABLE_LINKEDIN_THREAD_REPLIES", "LINKEDIN_DISABLE_THREAD_REPLIES"}},
	{Key: "OPENPOST_LINKEDIN_AUTH_MODE", Group: "providers", Label: "LinkedIn authentication", Description: "Use OpenID Connect for self-service apps or the Profile API for an approved Community Management app.", Kind: ManagedSettingEnum, EnvVars: []string{"OPENPOST_LINKEDIN_AUTH_MODE"}, Options: []ManagedSettingOption{{Value: "openid", Label: "OpenID Connect"}, {Value: "community_management", Label: "Community Management"}}},
	{Key: "OPENPOST_LINKEDIN_ORGANIZATIONS_ENABLED", Group: "providers", Label: "LinkedIn organizations", Description: "Allow publishing through LinkedIn organization pages when the app has permission.", Kind: ManagedSettingBoolean, EnvVars: []string{"OPENPOST_LINKEDIN_ORGANIZATIONS_ENABLED"}},
	{Key: "OPENPOST_LINKEDIN_MEMBER_ANALYTICS_ENABLED", Group: "providers", Label: "LinkedIn member analytics", Description: "Request r_member_profileAnalytics and r_member_postAnalytics with approved Community Management API access. Initial Development Tier access requires a separate app without other products; approved Standard Tier access can be added to an existing Advertising API app.", Kind: ManagedSettingBoolean, EnvVars: []string{"OPENPOST_LINKEDIN_MEMBER_ANALYTICS_ENABLED"}},
	{Key: "OPENPOST_ZERNIO_INSTANCE_API_KEY", Group: "providers", Label: "Zernio instance API key", Description: "Use a dedicated read and write key with access to all profiles. OpenPost creates a profile for each workspace on first sign-in.", Kind: ManagedSettingSecret, Secret: true, Optional: true, EnvVars: []string{"OPENPOST_ZERNIO_INSTANCE_API_KEY"}},
	{Key: "OPENPOST_ZERNIO_INSTANCE_PLATFORMS", Group: "providers", Label: "Zernio networks", Description: "Route new connections in every workspace through Zernio. Enter a comma-separated selection from " + strings.Join(zernio.ConnectionPlatforms(), ", ") + ".", Kind: ManagedSettingList, Optional: true, EnvVars: []string{"OPENPOST_ZERNIO_INSTANCE_PLATFORMS"}},
	{Key: "OPENPOST_ENABLE_FACEBOOK_INSIGHTS", Group: "providers", Label: "Request Facebook Page insights", Description: "Reconnect existing Pages for visibility and reach. Turn this off if your Meta app cannot request read_insights.", Kind: ManagedSettingBoolean, EnvVars: []string{"OPENPOST_ENABLE_FACEBOOK_INSIGHTS"}},
	{Key: "OPENPOST_DISABLE_TIKTOK_DISPLAY_API", Group: "providers", Label: "Disable TikTok Display API scopes", Description: "Request only the TikTok publishing scopes (user.info.basic plus video.publish and video.upload for the enabled posting modes) for apps without Display API approval. Usernames, analytics, and public video ID reconciliation stay unavailable.", Kind: ManagedSettingBoolean, EnvVars: []string{"OPENPOST_DISABLE_TIKTOK_DISPLAY_API"}},
	{Key: "OPENPOST_DISABLE_TIKTOK_DIRECT_POST", Group: "providers", Label: "Disable TikTok Direct Post", Description: "Stop requesting the video.publish scope and offer only Upload to TikTok inbox. Use this when the TikTok app has only video.upload. Cannot be combined with disabling inbox upload.", Kind: ManagedSettingBoolean, EnvVars: []string{"OPENPOST_DISABLE_TIKTOK_DIRECT_POST"}},
	{Key: "OPENPOST_DISABLE_TIKTOK_INBOX_UPLOAD", Group: "providers", Label: "Disable TikTok inbox upload", Description: "Stop requesting the video.upload scope and offer only Direct Post. Use this when the TikTok app has only video.publish. Cannot be combined with disabling Direct Post.", Kind: ManagedSettingBoolean, EnvVars: []string{"OPENPOST_DISABLE_TIKTOK_INBOX_UPLOAD"}},
	{Key: "OPENPOST_X_MONTHLY_BUDGET_MICROUSD", Group: "providers", Label: "X monthly API budget", Description: "Hosted X API budget in millionths of a US dollar.", Kind: ManagedSettingInteger, EnvVars: []string{"OPENPOST_X_MONTHLY_BUDGET_MICROUSD"}},
	{Key: "OPENPOST_X_POST_CREATE_COST_MICROUSD", Group: "providers", Label: "X post API cost", Description: "Estimated cost of an X post request in millionths of a US dollar.", Kind: ManagedSettingInteger, EnvVars: []string{"OPENPOST_X_POST_CREATE_COST_MICROUSD"}},
	{Key: "OPENPOST_X_POST_CREATE_WITH_URL_COST_MICROUSD", Group: "providers", Label: "X post-with-URL API cost", Description: "Estimated cost of an X post request containing a URL.", Kind: ManagedSettingInteger, EnvVars: []string{"OPENPOST_X_POST_CREATE_WITH_URL_COST_MICROUSD"}},
	{Key: "OPENPOST_X_ENGAGEMENT_DAILY_READ_BUDGET", Group: "providers", Label: "X engagement daily read budget", Description: "Maximum provider-reaching X engagement read attempts per account and UTC day.", Kind: ManagedSettingInteger, EnvVars: []string{"OPENPOST_X_ENGAGEMENT_DAILY_READ_BUDGET"}},
	{Key: "OPENPOST_PROVIDER_USAGE_RETENTION_DAYS", Group: "providers", Label: "Provider usage retention", Description: "Days to keep provider usage and reservation records. Use zero to keep them.", Kind: ManagedSettingInteger, EnvVars: []string{"OPENPOST_PROVIDER_USAGE_RETENTION_DAYS"}},
}

func ManagedSettingDefinitions() []ManagedSettingDefinition {
	definitions := make([]ManagedSettingDefinition, len(managedSettingDefinitions))
	copy(definitions, managedSettingDefinitions)
	return definitions
}

var legacyManagedSettingAliases = map[string]string{
	"OPENPOST_WORKFLOW_DECISION_MODEL": "OPENPOST_DECISION_MODEL",
}

// CanonicalManagedSettingKey resolves a renamed setting key to its current
// canonical managed key and reports whether the input was a legacy alias.
func CanonicalManagedSettingKey(key string) (string, bool) {
	if canonical, ok := legacyManagedSettingAliases[key]; ok {
		return canonical, true
	}
	return key, false
}

// LegacyManagedSettingKeys returns deprecated keys that map to canonicalKey.
func LegacyManagedSettingKeys(canonicalKey string) []string {
	var keys []string
	for legacy, canonical := range legacyManagedSettingAliases {
		if canonical == canonicalKey {
			keys = append(keys, legacy)
		}
	}
	return keys
}

func ManagedSettingDefinitionFor(key string) (ManagedSettingDefinition, bool) {
	for _, definition := range managedSettingDefinitions {
		if definition.Key == key {
			return definition, true
		}
	}
	return ManagedSettingDefinition{}, false
}

func ManagedEnvironmentSource(key string) (string, bool) {
	definition, ok := ManagedSettingDefinitionFor(key)
	if !ok {
		return "", false
	}
	for _, envKey := range definition.EnvVars {
		if _, source, set := getEnvValue(envKey); set {
			return source, true
		}
	}
	return "", false
}

type managedSettingBinding struct {
	get func(*Config) string
	set func(*Config, string)
}

func stringBinding(field func(*Config) *string) managedSettingBinding {
	return managedSettingBinding{
		get: func(c *Config) string { return *field(c) },
		set: func(c *Config, value string) { *field(c) = value },
	}
}

func trimmedStringBinding(field func(*Config) *string) managedSettingBinding {
	binding := stringBinding(field)
	binding.set = func(c *Config, value string) { *field(c) = strings.TrimRight(value, "/") }
	return binding
}

func decisionModelBinding() managedSettingBinding {
	return managedSettingBinding{
		get: func(c *Config) string { return c.EffectiveDecisionModel() },
		set: func(c *Config, value string) {
			trimmed := strings.TrimRight(strings.TrimSpace(value), "/")
			c.DecisionModel = trimmed
			c.WorkflowDecisionModel = trimmed
		},
	}
}

func decisionRequireZDRBinding() managedSettingBinding {
	return managedSettingBinding{
		get: func(c *Config) string { return strconv.FormatBool(c.EffectiveDecisionRequireZDR()) },
		set: func(c *Config, value string) {
			parsed, _ := strconv.ParseBool(value)
			c.DecisionAIRequireZDR = parsed
			c.decisionAIRequireZDRSet = true
		},
	}
}

func boolBinding(field func(*Config) *bool) managedSettingBinding {
	return managedSettingBinding{
		get: func(c *Config) string { return strconv.FormatBool(*field(c)) },
		set: func(c *Config, value string) { *field(c), _ = strconv.ParseBool(value) },
	}
}

// registrationsBinding records that a value saved in Settings replaces the
// self-hosted default.
func registrationsBinding() managedSettingBinding {
	binding := boolBinding(func(c *Config) *bool { return &c.DisableRegistrations })
	set := binding.set
	binding.set = func(c *Config, value string) {
		set(c, value)
		c.registrationsClosedByDefault = false
	}
	return binding
}

func intBinding(field func(*Config) *int) managedSettingBinding {
	return managedSettingBinding{
		get: func(c *Config) string { return strconv.Itoa(*field(c)) },
		set: func(c *Config, value string) { *field(c), _ = strconv.Atoi(value) },
	}
}

func int64Binding(field func(*Config) *int64) managedSettingBinding {
	return managedSettingBinding{
		get: func(c *Config) string { return strconv.FormatInt(*field(c), 10) },
		set: func(c *Config, value string) { *field(c), _ = strconv.ParseInt(value, 10, 64) },
	}
}

func listBinding(field func(*Config) *[]string) managedSettingBinding {
	return managedSettingBinding{
		get: func(c *Config) string { return strings.Join(*field(c), ", ") },
		set: func(c *Config, value string) { *field(c) = parseStringList(value) },
	}
}

var managedSettingBindings = map[string]managedSettingBinding{
	"OPENPOST_DISABLE_REGISTRATIONS":                registrationsBinding(),
	"OPENPOST_OAUTH_DYNAMIC_REGISTRATION_ENABLED":   boolBinding(func(c *Config) *bool { return &c.OAuthDCR }),
	"OPENPOST_PUBLIC_PROFILES_ENABLED":              boolBinding(func(c *Config) *bool { return &c.PublicProfilesEnabled }),
	"OPENPOST_LEGAL_ACCEPTANCE_REQUIRED":            boolBinding(func(c *Config) *bool { return &c.LegalAcceptanceRequired }),
	"OPENPOST_TERMS_URL":                            stringBinding(func(c *Config) *string { return &c.TermsURL }),
	"OPENPOST_PRIVACY_URL":                          stringBinding(func(c *Config) *string { return &c.PrivacyURL }),
	"OPENPOST_TERMS_VERSION":                        stringBinding(func(c *Config) *string { return &c.TermsVersion }),
	"OPENPOST_PRIVACY_VERSION":                      stringBinding(func(c *Config) *string { return &c.PrivacyVersion }),
	"OPENPOST_SUPPORT_EMAIL":                        stringBinding(func(c *Config) *string { return &c.SupportEmail }),
	"OPENPOST_UPDATE_CHECK_ENABLED":                 boolBinding(func(c *Config) *bool { return &c.UpdateCheckEnabled }),
	"OPENPOST_PADDLE_API_KEY":                       stringBinding(func(c *Config) *string { return &c.PaddleAPIKey }),
	"OPENPOST_PADDLE_ENVIRONMENT":                   stringBinding(func(c *Config) *string { return &c.PaddleEnvironment }),
	"OPENPOST_PADDLE_CLIENT_TOKEN":                  stringBinding(func(c *Config) *string { return &c.PaddleClientToken }),
	"OPENPOST_PADDLE_WEBHOOK_SECRET":                stringBinding(func(c *Config) *string { return &c.PaddleWebhookSecret }),
	"OPENPOST_PADDLE_CHECKOUT_RETURN_URL":           stringBinding(func(c *Config) *string { return &c.PaddleCheckoutReturnURL }),
	"OPENPOST_PADDLE_FOUNDER_MONTHLY_PRICE_ID":      stringBinding(func(c *Config) *string { return &c.PaddleFounderMonthlyPriceID }),
	"OPENPOST_PADDLE_FOUNDER_ANNUAL_PRICE_ID":       stringBinding(func(c *Config) *string { return &c.PaddleFounderAnnualPriceID }),
	"OPENPOST_PADDLE_TEAM_MONTHLY_PRICE_ID":         stringBinding(func(c *Config) *string { return &c.PaddleTeamMonthlyPriceID }),
	"OPENPOST_PADDLE_TEAM_ANNUAL_PRICE_ID":          stringBinding(func(c *Config) *string { return &c.PaddleTeamAnnualPriceID }),
	"OPENPOST_PADDLE_AGENCY_MONTHLY_PRICE_ID":       stringBinding(func(c *Config) *string { return &c.PaddleAgencyMonthlyPriceID }),
	"OPENPOST_PADDLE_AGENCY_ANNUAL_PRICE_ID":        stringBinding(func(c *Config) *string { return &c.PaddleAgencyAnnualPriceID }),
	"OPENPOST_EMAIL_VERIFICATION_REQUIRED":          boolBinding(func(c *Config) *bool { return &c.EmailVerificationRequired }),
	"OPENPOST_EMAIL_PROVIDER":                       stringBinding(func(c *Config) *string { return &c.EmailProvider }),
	"OPENPOST_EMAIL_FROM":                           stringBinding(func(c *Config) *string { return &c.EmailFrom }),
	"OPENPOST_RESEND_API_KEY":                       stringBinding(func(c *Config) *string { return &c.ResendAPIKey }),
	"OPENPOST_CLOUDFLARE_EMAIL_ACCOUNT_ID":          stringBinding(func(c *Config) *string { return &c.CloudflareEmailAccountID }),
	"OPENPOST_CLOUDFLARE_EMAIL_API_TOKEN":           stringBinding(func(c *Config) *string { return &c.CloudflareEmailAPIToken }),
	"OPENPOST_EMAIL_DELIVERY_WEBHOOK_SECRET":        stringBinding(func(c *Config) *string { return &c.EmailDeliveryWebhookSecret }),
	"OPENPOST_SMTP_HOST":                            stringBinding(func(c *Config) *string { return &c.SMTPHost }),
	"OPENPOST_SMTP_PORT":                            intBinding(func(c *Config) *int { return &c.SMTPPort }),
	"OPENPOST_SMTP_USERNAME":                        stringBinding(func(c *Config) *string { return &c.SMTPUsername }),
	"OPENPOST_SMTP_PASSWORD":                        stringBinding(func(c *Config) *string { return &c.SMTPPassword }),
	"OPENPOST_SMTP_TLS_MODE":                        stringBinding(func(c *Config) *string { return &c.SMTPTLSMode }),
	"OPENPOST_SMTP_SERVER_NAME":                     stringBinding(func(c *Config) *string { return &c.SMTPServerName }),
	"OPENPOST_AUTH_GOOGLE_CLIENT_ID":                stringBinding(func(c *Config) *string { return &c.GoogleAuthClientID }),
	"OPENPOST_AUTH_GOOGLE_CLIENT_SECRET":            stringBinding(func(c *Config) *string { return &c.GoogleAuthClientSecret }),
	"OPENPOST_OIDC_ISSUER":                          stringBinding(func(c *Config) *string { return &c.OIDCIssuer }),
	"OPENPOST_OIDC_CLIENT_ID":                       stringBinding(func(c *Config) *string { return &c.OIDCClientID }),
	"OPENPOST_OIDC_CLIENT_SECRET":                   stringBinding(func(c *Config) *string { return &c.OIDCClientSecret }),
	"OPENPOST_OIDC_NAME":                            stringBinding(func(c *Config) *string { return &c.OIDCName }),
	"OPENPOST_OIDC_SCOPES":                          listBinding(func(c *Config) *[]string { return &c.OIDCScopes }),
	"OPENPOST_OIDC_JIT_ENABLED":                     boolBinding(func(c *Config) *bool { return &c.OIDCJITEnabled }),
	"OPENPOST_OIDC_BOOTSTRAP_ALLOWLIST":             listBinding(func(c *Config) *[]string { return &c.OIDCBootstrapAllowlist }),
	"OPENPOST_SSO_BREAK_GLASS_EMAILS":               listBinding(func(c *Config) *[]string { return &c.OIDCBreakGlassEmails }),
	"OPENPOST_OIDC_NATIVE_CALLBACK_URL":             stringBinding(func(c *Config) *string { return &c.OIDCNativeCallbackURL }),
	"FAL_KEY":                                       stringBinding(func(c *Config) *string { return &c.FalAPIKey }),
	"OPENPOST_IMAGE_EDITOR_ENABLED":                 boolBinding(func(c *Config) *bool { return &c.ImageEditorEnabled }),
	"OPENPOST_IMAGE_EDITOR_MODEL_BASE_URL":          trimmedStringBinding(func(c *Config) *string { return &c.ImageEditorModelBaseURL }),
	"OPENPOST_MEME_GENERATOR_ENABLED":               boolBinding(func(c *Config) *bool { return &c.MemeGeneratorEnabled }),
	"OPENPOST_CONTENT_AI_PROVIDER":                  trimmedStringBinding(func(c *Config) *string { return &c.ContentAIProvider }),
	"OPENPOST_CONTENT_AI_REQUIRE_ZDR":               boolBinding(func(c *Config) *bool { return &c.ContentAIRequireZDR }),
	"OPENPOST_DECISION_AI_ENABLED":                  boolBinding(func(c *Config) *bool { return &c.DecisionAIEnabled }),
	"OPENPOST_DECISION_MODEL":                       decisionModelBinding(),
	"OPENPOST_DECISION_AI_PROVIDER":                 trimmedStringBinding(func(c *Config) *string { return &c.DecisionAIProvider }),
	"OPENPOST_DECISION_AI_REQUIRE_ZDR":              decisionRequireZDRBinding(),
	"OPENPOST_WORKFLOW_DECISION_MODEL":              decisionModelBinding(),
	"OPENPOST_TEXT_GENERATION_MODEL":                trimmedStringBinding(func(c *Config) *string { return &c.TextGenerationModel }),
	"OPENPOST_EDITOR_AGENT_MODEL":                   trimmedStringBinding(func(c *Config) *string { return &c.EditorAgentModel }),
	"OPENPOST_MEME_GENERATION_MODEL":                trimmedStringBinding(func(c *Config) *string { return &c.MemeGenerationModel }),
	"OPENPOST_STOCK_MEDIA_ENABLED":                  boolBinding(func(c *Config) *bool { return &c.StockMediaEnabled }),
	"OPENPOST_PEXELS_API_KEY":                       stringBinding(func(c *Config) *string { return &c.PexelsAPIKey }),
	"OPENPOST_UNSPLASH_ACCESS_KEY":                  stringBinding(func(c *Config) *string { return &c.UnsplashAccessKey }),
	"OPENPOST_UNSPLASH_REQUESTS_PER_HOUR":           intBinding(func(c *Config) *int { return &c.UnsplashRequestsPerHour }),
	"OPENPOST_PEXELS_REQUESTS_PER_MONTH":            intBinding(func(c *Config) *int { return &c.PexelsRequestsPerMonth }),
	"OPENPOST_PEXELS_REQUESTS_PER_HOUR":             intBinding(func(c *Config) *int { return &c.PexelsRequestsPerHour }),
	"OPENPOST_PIXABAY_API_KEY":                      stringBinding(func(c *Config) *string { return &c.PixabayAPIKey }),
	"OPENPOST_FEEDBACK_ENABLED":                     boolBinding(func(c *Config) *bool { return &c.FeedbackEnabled }),
	"OPENPOST_FEEDBACK_DESTINATION_URL":             stringBinding(func(c *Config) *string { return &c.FeedbackDestinationURL }),
	"OPENPOST_FEEDBACK_RECIPIENT":                   stringBinding(func(c *Config) *string { return &c.FeedbackRecipient }),
	"OPENPOST_FEEDBACK_SUPPORT_URL":                 stringBinding(func(c *Config) *string { return &c.FeedbackSupportURL }),
	"OPENPOST_TELEMETRY_ENABLED":                    boolBinding(func(c *Config) *bool { return &c.TelemetryEnabled }),
	"OPENPOST_POSTHOG_PROJECT_TOKEN":                stringBinding(func(c *Config) *string { return &c.PostHogProjectToken }),
	"OPENPOST_POSTHOG_API_HOST":                     trimmedStringBinding(func(c *Config) *string { return &c.PostHogAPIHost }),
	"OPENPOST_POSTHOG_BROWSER_HOST":                 trimmedStringBinding(func(c *Config) *string { return &c.PostHogBrowserHost }),
	"OPENPOST_POSTHOG_UI_HOST":                      trimmedStringBinding(func(c *Config) *string { return &c.PostHogUIHost }),
	"OPENPOST_TELEMETRY_ENVIRONMENT":                stringBinding(func(c *Config) *string { return &c.TelemetryEnvironment }),
	"OPENPOST_DISABLE_LINKEDIN_THREAD_REPLIES":      boolBinding(func(c *Config) *bool { return &c.DisableLinkedInThreadReplies }),
	"OPENPOST_LINKEDIN_AUTH_MODE":                   stringBinding(func(c *Config) *string { return &c.LinkedInAuthMode }),
	"OPENPOST_LINKEDIN_ORGANIZATIONS_ENABLED":       boolBinding(func(c *Config) *bool { return &c.EnableLinkedInOrganizations }),
	"OPENPOST_LINKEDIN_MEMBER_ANALYTICS_ENABLED":    boolBinding(func(c *Config) *bool { return &c.EnableLinkedInMemberAnalytics }),
	"OPENPOST_ZERNIO_INSTANCE_API_KEY":              stringBinding(func(c *Config) *string { return &c.Zernio.InstanceAPIKey }),
	"OPENPOST_ZERNIO_INSTANCE_PLATFORMS":            listBinding(func(c *Config) *[]string { return &c.Zernio.InstancePlatforms }),
	"OPENPOST_ENABLE_FACEBOOK_INSIGHTS":             boolBinding(func(c *Config) *bool { return &c.EnableFacebookInsights }),
	"OPENPOST_DISABLE_TIKTOK_DISPLAY_API":           boolBinding(func(c *Config) *bool { return &c.DisableTikTokDisplayAPI }),
	"OPENPOST_DISABLE_TIKTOK_DIRECT_POST":           boolBinding(func(c *Config) *bool { return &c.DisableTikTokDirectPost }),
	"OPENPOST_DISABLE_TIKTOK_INBOX_UPLOAD":          boolBinding(func(c *Config) *bool { return &c.DisableTikTokInboxUpload }),
	"OPENPOST_X_MONTHLY_BUDGET_MICROUSD":            int64Binding(func(c *Config) *int64 { return &c.XMonthlyBudgetMicrousd }),
	"OPENPOST_X_POST_CREATE_COST_MICROUSD":          int64Binding(func(c *Config) *int64 { return &c.XPostCreateCostMicrousd }),
	"OPENPOST_X_POST_CREATE_WITH_URL_COST_MICROUSD": int64Binding(func(c *Config) *int64 { return &c.XPostCreateWithURLCostMicrousd }),
	"OPENPOST_X_ENGAGEMENT_DAILY_READ_BUDGET":       intBinding(func(c *Config) *int { return &c.XEngagementDailyReadBudget }),
	"OPENPOST_PROVIDER_USAGE_RETENTION_DAYS":        intBinding(func(c *Config) *int { return &c.ProviderUsageRetentionDays }),
}

func (c *Config) ManagedValue(key string) (string, error) {
	binding, ok := managedSettingBindings[key]
	if !ok {
		return "", fmt.Errorf("unsupported managed setting %q", key)
	}
	return binding.get(c), nil
}

type managedSettingValidator func(ManagedSettingDefinition, string) (string, error)

var managedSettingValidators = map[ManagedSettingKind]managedSettingValidator{
	ManagedSettingBoolean: func(_ ManagedSettingDefinition, value string) (string, error) {
		parsed, err := strconv.ParseBool(value)
		if err != nil {
			return "", fmt.Errorf("must be true or false")
		}
		return strconv.FormatBool(parsed), nil
	},
	ManagedSettingInteger: func(definition ManagedSettingDefinition, value string) (string, error) {
		parsed, err := strconv.ParseInt(value, 10, 64)
		if err != nil {
			return "", fmt.Errorf("must be an integer")
		}
		if definition.MinValue != nil && definition.MaxValue != nil {
			if parsed < *definition.MinValue || parsed > *definition.MaxValue {
				return "", fmt.Errorf("must be between %d and %d", *definition.MinValue, *definition.MaxValue)
			}
		} else if definition.MinValue != nil {
			if parsed < *definition.MinValue {
				return "", fmt.Errorf("must be at least %d", *definition.MinValue)
			}
		} else if parsed < 0 {
			return "", fmt.Errorf("must be zero or greater")
		}
		return strconv.FormatInt(parsed, 10), nil
	},
	ManagedSettingEnum: func(definition ManagedSettingDefinition, value string) (string, error) {
		value = strings.ToLower(value)
		for _, option := range definition.Options {
			if option.Value == value {
				return value, nil
			}
		}
		return "", fmt.Errorf("must be one of the supported values")
	},
	ManagedSettingURL: func(_ ManagedSettingDefinition, value string) (string, error) {
		parsed, err := url.Parse(value)
		if err != nil || parsed.Scheme == "" || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
			return "", fmt.Errorf("must be an absolute HTTP or HTTPS URL")
		}
		return strings.TrimRight(value, "/"), nil
	},
	ManagedSettingEmail: func(_ ManagedSettingDefinition, value string) (string, error) {
		address, err := mail.ParseAddress(value)
		if err != nil || !strings.Contains(address.Address, "@") {
			return "", fmt.Errorf("must be a valid email address")
		}
		return address.Address, nil
	},
	ManagedSettingList: func(_ ManagedSettingDefinition, value string) (string, error) {
		return strings.Join(parseStringList(value), ", "), nil
	},
}

func ValidateManagedValue(definition ManagedSettingDefinition, raw string) (string, error) {
	value := strings.TrimSpace(raw)
	if value == "" && definition.Optional {
		return "", nil
	}
	validator, ok := managedSettingValidators[definition.Kind]
	if !ok {
		return value, nil
	}
	return validator(definition, value)
}

func (c *Config) ApplyManagedValue(key, raw string) error {
	definition, ok := ManagedSettingDefinitionFor(key)
	if !ok {
		return fmt.Errorf("unsupported managed setting %q", key)
	}
	value, err := ValidateManagedValue(definition, raw)
	if err != nil {
		return fmt.Errorf("%s %w", key, err)
	}
	binding, ok := managedSettingBindings[key]
	if !ok {
		return fmt.Errorf("unsupported managed setting %q", key)
	}
	binding.set(c, value)
	return nil
}
