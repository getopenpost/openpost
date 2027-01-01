package config

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/netip"
	"net/url"
	"os"
	"slices"
	"sort"
	"strconv"
	"strings"
	"unicode"

	"github.com/openpost/backend/internal/legalpolicy"
	"github.com/openpost/backend/internal/netguard"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/providerlimits"
)

type MastodonServerConfig struct {
	Name         string `json:"name"`
	ClientID     string `json:"client_id"`
	ClientSecret string `json:"client_secret"`
	InstanceURL  string `json:"instance_url"`
}

// defaultDiagnosticsReceiverURL is the official OpenPost diagnostics
// receiver. Instances report here unless the operator overrides
// OPENPOST_DIAGNOSTICS_RECEIVER_URL or disables reporting with
// OPENPOST_DIAGNOSTICS_ENABLED=false. It is a public endpoint address,
// not a secret.
const defaultDiagnosticsReceiverURL = "https://app.openpo.st/api/v1/diagnostics/ingest"

type Config struct {
	Zernio                   ZernioKey `json:"-"`
	ZernioWebhookSecret      string    `json:"-"`
	Edition                  string
	AppE2EHostedSignup       bool
	AppE2EDeliveryProjection bool
	Port                     string
	// DatabaseURL is the PostgreSQL database, from OPENPOST_DATABASE_URL or
	// DATABASE_URL. Without it, self-hosted processes run the bundled
	// PostgreSQL when its programs are installed (BundledPostgres).
	DatabaseURL string
	// BundledPostgres is set by the process when DatabaseURL is empty and the
	// image's PostgreSQL programs are available; startup then fills DatabaseURL.
	BundledPostgres bool
	// V7SQLiteImportPath is where a v7 SQLite database may still live
	// (OPENPOST_DATABASE_PATH). v8 only reads it to import that file.
	V7SQLiteImportPath                       string
	JWTSecret                                string
	EncryptionKey                            string
	EncryptionKeyID                          string
	EncryptionPreviousKeys                   map[string]string
	MediaSigningKey                          string
	ProxyAuthSecret                          string
	ProxyAuthWorkspaceName                   string
	DisableRegistrations                     bool
	HostedWaitlistEnabled                    bool
	HostedSignupLinkHash                     string
	OAuthDCR                                 bool
	MCPMode                                  string
	PublicProfilesEnabled                    bool
	LinkSharedHost, LinkCNAME, LinkCountryDB string
	LinkStopIssuance                         bool
	FrontendURL                              string
	PublicURL                                string
	UploadURL                                string
	CORSOrigins                              []string
	TrustedProxyCIDRs                        []string
	AllowedPrivateCIDRs                      []string
	WorkflowsAIEnabled                       bool
	WorkflowsAIMonthlyCalls                  int64
	WebAuthnRPID                             string
	LegalAcceptanceRequired                  bool
	TermsURL                                 string
	PrivacyURL                               string
	TermsVersion                             string
	PrivacyVersion                           string
	SupportEmail                             string
	OpenAIAPIKey                             string
	DirectOpenAI                             bool
	AIAPIKey                                 string
	AIBaseURL                                string
	FalAPIKey                                string
	ContentAIProvider                        string
	ContentAIRequireZDR                      bool
	DecisionAIEnabled                        bool
	DecisionModel                            string
	DecisionAIProvider                       string
	DecisionAIRequireZDR                     bool
	decisionAIRequireZDRSet                  bool
	ImageCaptionModel                        string
	ImageCaptionProvider                     string
	ImageCaptionRequireZDR                   bool
	TextGenerationModel                      string
	EditorAgentModel                         string
	WorkflowDecisionModel                    string
	MemeGeneratorEnabled                     bool
	MemeGenerationModel                      string
	ImageEditorEnabled                       bool
	ImageEditorModelBaseURL                  string
	StockMediaEnabled                        bool
	PexelsAPIKey                             string
	UnsplashAccessKey                        string
	PexelsRequestsPerHour                    int
	PexelsRequestsPerMonth                   int
	UnsplashRequestsPerHour                  int
	PixabayAPIKey                            string
	OwnerPostHogSecret                       string
	OwnerUserID                              string
	FounderDiscordBotToken                   string
	FounderDiscordChannelID                  string
	FounderDiscordUserID                     string
	FeedbackEnabled                          bool
	FeedbackDestinationURL                   string
	FeedbackRecipient                        string
	FeedbackSupportURL                       string
	DiscordPresenceStreamURL                 string
	DiagnosticsEnabled                       bool
	DiagnosticsEnvSet                        bool
	DiagnosticsReceiverURL                   string
	// DiagnosticsIngestEnabled gates the public cross-instance ingest
	// endpoint. It stays off unless the operator runs the official
	// receiver (Hosted sets it alongside DiagnosticsDiscordWebhookURL).
	// The webhook URL is a secret: it lives only in the environment and
	// is never logged, exposed, or committed.
	DiagnosticsIngestEnabled     bool
	DiagnosticsDiscordWebhookURL string
	TelemetryEnabled             bool
	PostHogProjectToken          string
	PostHogAPIHost               string
	PostHogBrowserHost           string
	PostHogUIHost                string
	TelemetryEnvironment         string
	UpdateCheckEnabled           bool
	OIDCIssuer                   string
	OIDCClientID                 string
	OIDCClientSecret             string
	OIDCName                     string
	OIDCScopes                   []string
	OIDCJITEnabled               bool
	OIDCBootstrapAllowlist       []string
	OIDCBreakGlassEmails         []string
	OIDCNativeCallbackURL        string
	GoogleAuthClientID           string
	GoogleAuthClientSecret       string

	EmailVerificationRequired  bool
	EmailProvider              string
	EmailFrom                  string
	ResendAPIKey               string
	CloudflareEmailAccountID   string
	CloudflareEmailAPIToken    string
	EmailDeliveryWebhookSecret string

	SMTPHost       string
	SMTPPort       int
	SMTPUsername   string
	SMTPPassword   string
	SMTPFrom       string
	SMTPTLSMode    string
	SMTPServerName string

	TwitterClientID                string
	TwitterClientSecret            string
	TwitterRedirectURI             string
	XOAuth2ClientID                string
	XOAuth2ClientSecret            string
	XMonthlyBudgetMicrousd         int64
	XPostCreateCostMicrousd        int64
	XPostCreateWithURLCostMicrousd int64
	XEngagementDailyReadBudget     int
	ProviderUsageRetentionDays     int

	MastodonRedirectURI string
	MastodonServers     []MastodonServerConfig
	PixelfedServers     []MastodonServerConfig

	LinkedInClientID              string
	LinkedInClientSecret          string
	LinkedInRedirectURI           string
	LinkedInAuthMode              string
	DisableLinkedInThreadReplies  bool
	EnableLinkedInOrganizations   bool
	EnableLinkedInMemberReads     bool
	EnableLinkedInMemberAnalytics bool

	ThreadsClientID     string
	ThreadsClientSecret string
	ThreadsRedirectURI  string

	EnableFacebookInsights   bool
	DisableTikTokDisplayAPI  bool
	DisableTikTokDirectPost  bool
	DisableTikTokInboxUpload bool

	ProviderApps                  []platform.AppConfig
	ConnectorsFile                string
	DisabledProviders             []string
	ProviderCertificationEnforced bool

	StorageDriver string
	MediaPath     string
	// RecentPagesPath holds page code from recent versions. Empty keeps none.
	RecentPagesPath   string
	MediaURL          string
	S3Endpoint        string
	S3Region          string
	S3Bucket          string
	S3AccessKeyID     string
	S3SecretAccessKey string
	S3PublicBaseURL   string
	S3ForcePathStyle  bool

	PaddleAPIKey                string
	PaddleAPIBaseURL            string
	PaddleEnvironment           string
	PaddleClientToken           string
	PaddleWebhookSecret         string
	BillingDiscordWebhookURL    string
	PaddleCheckoutReturnURL     string
	PaddleFounderMonthlyPriceID string
	PaddleFounderAnnualPriceID  string
	PaddleTeamMonthlyPriceID    string
	PaddleTeamAnnualPriceID     string
	PaddleAgencyMonthlyPriceID  string
	PaddleAgencyAnnualPriceID   string

	encryptionKeyringLoadErr error

	// registrationsClosedByDefault is true when DisableRegistrations comes
	// from the self-hosted default rather than the environment or Settings.
	registrationsClosedByDefault bool
}

const (
	minSecretLength              = 32
	managedPostHogBrowserHostURL = "https://cool.openpo.st"
	managedPostHogUIHostURL      = "https://eu.posthog.com"
)

const (
	EditionSelfHost = "selfhost"
	EditionCloud    = "cloud"

	// DefaultV7SQLiteImportPath is the v7 container image's SQLite location.
	DefaultV7SQLiteImportPath = "/data/db/openpost.db"

	StorageDriverLocal = "local"
	StorageDriverS3    = "s3"

	MCPModeDirect = "direct"
	MCPModeSearch = "search"
	MCPModeBoth   = "both"
)

const LunaModel = "gpt-6-luna"

func Load() *Config {
	// FrontendURL is computed up front so the platform-specific OAuth
	// redirect URIs can be derived from it when the operator hasn't set
	// the *_REDIRECT_URI env vars. This avoids the previous footgun
	// where copying `.env.example` to `.env` produced a working-looking
	// setup that emitted OAuth callbacks pointing at localhost:5173
	// (Vite's dev port) regardless of where the binary was actually
	// deployed.
	frontendURL := strings.TrimRight(getEnvWithFallbacks("OPENPOST_APP_URL", "http://localhost:8080", "OPENPOST_FRONTEND_URL"), "/")
	edition := getEnvEnum("OPENPOST_EDITION", EditionSelfHost, EditionSelfHost, EditionCloud)
	telemetryEnabledByDefault, telemetryEnvironment := telemetryDefaults(edition)
	postHogAPIHost := strings.TrimRight(strings.TrimSpace(getEnvDefault("OPENPOST_POSTHOG_API_HOST", "")), "/")
	postHogBrowserHost, postHogUIHost := postHogBrowserDefaults(edition, postHogAPIHost)
	legalRequired := edition == EditionCloud
	defaultTermsURL := ""
	defaultPrivacyURL := ""
	defaultTermsVersion := ""
	defaultPrivacyVersion := ""
	defaultSupportEmail := ""
	encryptionKeyID, encryptionKeyIDErr := getEncryptionKeyringEnvDefault("OPENPOST_ENCRYPTION_KEY_ID", "")
	if legalRequired {
		defaultTermsURL = legalpolicy.TermsURL
		defaultPrivacyURL = legalpolicy.PrivacyURL
		defaultTermsVersion = legalpolicy.TermsVersion
		defaultPrivacyVersion = legalpolicy.PrivacyVersion
		defaultSupportEmail = "rodrigo@openpo.st"
	}

	cfg := &Config{
		Edition:                edition,
		Port:                   getEnvWithFallbacks("OPENPOST_PORT", "8080"),
		V7SQLiteImportPath:     getEnvWithFallbacks("OPENPOST_DATABASE_PATH", DefaultV7SQLiteImportPath, "OPENPOST_DB_PATH"),
		DatabaseURL:            getEnvWithFallbacks("OPENPOST_DATABASE_URL", "", "DATABASE_URL"),
		JWTSecret:              getEnvWithFallbacks("OPENPOST_JWT_SECRET", "", "JWT_SECRET"),
		EncryptionKey:          getEnvWithFallbacks("OPENPOST_ENCRYPTION_KEY", "", "ENCRYPTION_KEY"),
		EncryptionKeyID:        strings.TrimSpace(encryptionKeyID),
		ProxyAuthSecret:        getEnvDefault("OPENPOST_PROXY_AUTH_SECRET", ""),
		ProxyAuthWorkspaceName: strings.TrimSpace(getEnvDefault("OPENPOST_PROXY_AUTH_WORKSPACE_NAME", "My Workspace")),
		// Self-hosted registration closes after the first account unless the
		// operator sets false; Hosted admission is governed by the waitlist.
		DisableRegistrations:    getEnvBoolWithAliases(edition != EditionCloud, "OPENPOST_DISABLE_REGISTRATIONS"),
		HostedSignupLinkHash:    getEnvDefault("OPENPOST_HOSTED_SIGNUP_LINK_SHA256", ""),
		HostedWaitlistEnabled:   edition == EditionCloud && getEnvBoolWithAliases(true, "OPENPOST_HOSTED_WAITLIST_ENABLED"),
		OAuthDCR:                getEnvBoolWithAliases(false, "OPENPOST_OAUTH_DYNAMIC_REGISTRATION_ENABLED"),
		MCPMode:                 getEnvEnum("OPENPOST_MCP_MODE", MCPModeDirect, MCPModeDirect, MCPModeSearch, MCPModeBoth),
		PublicProfilesEnabled:   getEnvBoolWithAliases(true, "OPENPOST_PUBLIC_PROFILES_ENABLED"),
		FrontendURL:             frontendURL,
		LinkStopIssuance:        getEnvBoolWithAliases(false, "OPENPOST_LINK_STOP_SHARED_ISSUANCE"),
		LinkSharedHost:          strings.ToLower(strings.TrimSpace(getEnvDefault("OPENPOST_LINK_SHARED_HOST", ""))),
		LinkCNAME:               strings.ToLower(strings.TrimSpace(getEnvDefault("OPENPOST_LINK_CNAME", ""))),
		LinkCountryDB:           strings.TrimSpace(getEnvDefault("OPENPOST_LINK_COUNTRY_DB", "")),
		PublicURL:               strings.TrimRight(strings.TrimSpace(getEnvDefault("OPENPOST_PUBLIC_URL", "")), "/"),
		UploadURL:               strings.TrimRight(strings.TrimSpace(getEnvDefault("OPENPOST_UPLOAD_URL", "")), "/"),
		LegalAcceptanceRequired: getEnvBoolWithAliases(legalRequired, "OPENPOST_LEGAL_ACCEPTANCE_REQUIRED"),
		TermsURL:                strings.TrimRight(getEnvDefault("OPENPOST_TERMS_URL", defaultTermsURL), "/"),
		PrivacyURL:              strings.TrimRight(getEnvDefault("OPENPOST_PRIVACY_URL", defaultPrivacyURL), "/"),
		TermsVersion:            getEnvDefault("OPENPOST_TERMS_VERSION", defaultTermsVersion),
		PrivacyVersion:          getEnvDefault("OPENPOST_PRIVACY_VERSION", defaultPrivacyVersion),
		SupportEmail:            getEnvDefault("OPENPOST_SUPPORT_EMAIL", defaultSupportEmail),
		AIAPIKey:                strings.TrimSpace(getEnvWithFallbacks("OPENPOST_AI_API_KEY", "", "OPENROUTER_API_KEY")),
		AIBaseURL:               strings.TrimSpace(getEnvDefault("OPENPOST_AI_BASE_URL", "")),
		FalAPIKey:               strings.TrimSpace(getEnvDefault("FAL_KEY", "")),
		ContentAIProvider:       strings.TrimSpace(getEnvWithFallbacks("OPENPOST_CONTENT_AI_PROVIDER", "", "OPENPOST_IMAGE_CAPTION_PROVIDER")),
		ContentAIRequireZDR:     getEnvBoolWithAliases(false, "OPENPOST_CONTENT_AI_REQUIRE_ZDR", "OPENPOST_IMAGE_CAPTION_REQUIRE_ZDR"),
		DecisionAIEnabled:       getEnvBoolWithAliases(true, "OPENPOST_DECISION_AI_ENABLED"),
		DecisionModel:           strings.TrimSpace(getEnvWithFallbacks("OPENPOST_DECISION_MODEL", "typesafe/jev-1.13", "OPENPOST_WORKFLOW_DECISION_MODEL")),
		DecisionAIProvider:      strings.TrimSpace(getEnvDefault("OPENPOST_DECISION_AI_PROVIDER", "")),
		DecisionAIRequireZDR:    getEnvBoolWithAliases(false, "OPENPOST_DECISION_AI_REQUIRE_ZDR", "OPENPOST_CONTENT_AI_REQUIRE_ZDR", "OPENPOST_IMAGE_CAPTION_REQUIRE_ZDR"),
		decisionAIRequireZDRSet: isEnvSet("OPENPOST_DECISION_AI_REQUIRE_ZDR"),
		ImageCaptionModel:       strings.TrimSpace(getEnvDefault("OPENPOST_IMAGE_CAPTION_MODEL", "openai/gpt-6-luna")),
		ImageCaptionProvider:    strings.TrimSpace(getEnvDefault("OPENPOST_IMAGE_CAPTION_PROVIDER", "")),
		ImageCaptionRequireZDR:  getEnvBoolWithAliases(false, "OPENPOST_IMAGE_CAPTION_REQUIRE_ZDR"),
		WorkflowDecisionModel:   strings.TrimSpace(getEnvWithFallbacks("OPENPOST_DECISION_MODEL", "typesafe/jev-1.13", "OPENPOST_WORKFLOW_DECISION_MODEL")),
		TextGenerationModel:     strings.TrimSpace(getEnvDefault("OPENPOST_TEXT_GENERATION_MODEL", "openai/gpt-6-luna")),
		EditorAgentModel:        strings.TrimSpace(getEnvDefault("OPENPOST_EDITOR_AGENT_MODEL", "google/gemini-3.8-flash")),
		MemeGeneratorEnabled:    getEnvBoolWithAliases(true, "OPENPOST_MEME_GENERATOR_ENABLED"),
		MemeGenerationModel:     strings.TrimSpace(getEnvDefault("OPENPOST_MEME_GENERATION_MODEL", "openai/gpt-6-luna")),
		ImageEditorEnabled: getEnvBoolWithAliases(
			true,
			"OPENPOST_IMAGE_EDITOR_ENABLED",
			"OPENPOST_STUDIO_ENABLED",
		),
		ImageEditorModelBaseURL: strings.TrimRight(
			getEnvWithFallbacks(
				"OPENPOST_IMAGE_EDITOR_MODEL_BASE_URL",
				"/image-editor-models",
				"OPENPOST_STUDIO_MODEL_BASE_URL",
			),
			"/",
		),
		StockMediaEnabled:            getEnvBoolWithAliases(false, "OPENPOST_STOCK_MEDIA_ENABLED"),
		PexelsAPIKey:                 strings.TrimSpace(getEnvDefault("OPENPOST_PEXELS_API_KEY", "")),
		UnsplashAccessKey:            strings.TrimSpace(getEnvDefault("OPENPOST_UNSPLASH_ACCESS_KEY", "")),
		PexelsRequestsPerHour:        getEnvInt("OPENPOST_PEXELS_REQUESTS_PER_HOUR", providerlimits.PexelsRequestsPerHour),
		PexelsRequestsPerMonth:       getEnvInt("OPENPOST_PEXELS_REQUESTS_PER_MONTH", providerlimits.PexelsRequestsPerMonth),
		UnsplashRequestsPerHour:      getEnvInt("OPENPOST_UNSPLASH_REQUESTS_PER_HOUR", providerlimits.UnsplashRequestsPerHour),
		PixabayAPIKey:                strings.TrimSpace(getEnvDefault("OPENPOST_PIXABAY_API_KEY", "")),
		OwnerPostHogSecret:           strings.TrimSpace(getEnvDefault("OPENPOST_OWNER_POSTHOG_SECRET", "")),
		OwnerUserID:                  strings.TrimSpace(getEnvDefault("OPENPOST_OWNER_USER_ID", "")),
		FounderDiscordBotToken:       strings.TrimSpace(getEnvDefault("OPENPOST_FOUNDER_DISCORD_BOT_TOKEN", "")),
		FounderDiscordChannelID:      strings.TrimSpace(getEnvDefault("OPENPOST_FOUNDER_DISCORD_CHANNEL_ID", "")),
		FounderDiscordUserID:         strings.TrimSpace(getEnvDefault("OPENPOST_FOUNDER_DISCORD_USER_ID", "")),
		FeedbackEnabled:              getEnvBoolWithAliases(edition == EditionSelfHost, "OPENPOST_FEEDBACK_ENABLED"),
		FeedbackDestinationURL:       getEnvDefault("OPENPOST_FEEDBACK_DESTINATION_URL", ""),
		FeedbackRecipient:            getEnvDefault("OPENPOST_FEEDBACK_RECIPIENT", ""),
		FeedbackSupportURL:           getEnvDefault("OPENPOST_FEEDBACK_SUPPORT_URL", "https://github.com/getopenpost/openpost/issues/new"),
		DiscordPresenceStreamURL:     strings.TrimSpace(getEnvDefault("OPENPOST_DISCORD_PRESENCE_STREAM_URL", "")),
		DiagnosticsEnabled:           getEnvBoolWithAliases(true, "OPENPOST_DIAGNOSTICS_ENABLED"),
		DiagnosticsEnvSet:            isEnvSet("OPENPOST_DIAGNOSTICS_ENABLED"),
		DiagnosticsReceiverURL:       strings.TrimRight(strings.TrimSpace(getEnvDefault("OPENPOST_DIAGNOSTICS_RECEIVER_URL", defaultDiagnosticsReceiverURL)), "/"),
		DiagnosticsIngestEnabled:     getEnvBoolWithAliases(false, "OPENPOST_DIAGNOSTICS_INGEST_ENABLED"),
		DiagnosticsDiscordWebhookURL: strings.TrimSpace(getEnvDefault("OPENPOST_DIAGNOSTICS_DISCORD_WEBHOOK_URL", "")),
		TelemetryEnabled:             getEnvBoolWithAliases(telemetryEnabledByDefault, "OPENPOST_TELEMETRY_ENABLED"),
		PostHogProjectToken:          strings.TrimSpace(getEnvDefault("OPENPOST_POSTHOG_PROJECT_TOKEN", "")),
		PostHogAPIHost:               postHogAPIHost,
		PostHogBrowserHost: strings.TrimRight(strings.TrimSpace(
			getEnvDefault("OPENPOST_POSTHOG_BROWSER_HOST", postHogBrowserHost),
		), "/"),
		PostHogUIHost:          strings.TrimRight(strings.TrimSpace(getEnvDefault("OPENPOST_POSTHOG_UI_HOST", postHogUIHost)), "/"),
		TelemetryEnvironment:   strings.TrimSpace(getEnvDefault("OPENPOST_TELEMETRY_ENVIRONMENT", telemetryEnvironment)),
		UpdateCheckEnabled:     getEnvBoolWithAliases(true, "OPENPOST_UPDATE_CHECK_ENABLED"),
		ConnectorsFile:         strings.TrimSpace(os.Getenv("OPENPOST_CONNECTORS_FILE")),
		OIDCIssuer:             strings.TrimSpace(getEnvDefault("OPENPOST_OIDC_ISSUER", "")),
		OIDCClientID:           strings.TrimSpace(getEnvDefault("OPENPOST_OIDC_CLIENT_ID", "")),
		OIDCClientSecret:       getEnvDefault("OPENPOST_OIDC_CLIENT_SECRET", ""),
		OIDCName:               strings.TrimSpace(getEnvDefault("OPENPOST_OIDC_NAME", "Single sign-on")),
		OIDCScopes:             parseStringList(getEnvDefault("OPENPOST_OIDC_SCOPES", "openid profile email")),
		OIDCJITEnabled:         getEnvBoolWithAliases(false, "OPENPOST_OIDC_JIT_ENABLED"),
		OIDCBootstrapAllowlist: parseStringList(getEnvDefault("OPENPOST_OIDC_BOOTSTRAP_ALLOWLIST", "")),
		OIDCBreakGlassEmails:   parseStringList(getEnvDefault("OPENPOST_SSO_BREAK_GLASS_EMAILS", "")),
		OIDCNativeCallbackURL:  strings.TrimSpace(getEnvDefault("OPENPOST_OIDC_NATIVE_CALLBACK_URL", "openpost://oidc/callback")),
		GoogleAuthClientID:     strings.TrimSpace(getEnvDefault("OPENPOST_AUTH_GOOGLE_CLIENT_ID", "")),
		GoogleAuthClientSecret: getEnvDefault("OPENPOST_AUTH_GOOGLE_CLIENT_SECRET", ""),

		EmailVerificationRequired:  getEnvBoolWithAliases(edition == EditionCloud, "OPENPOST_EMAIL_VERIFICATION_REQUIRED"),
		EmailProvider:              getEnvEnum("OPENPOST_EMAIL_PROVIDER", "", "smtp", "resend", "cloudflare"),
		EmailFrom:                  strings.TrimSpace(getEnvDefault("OPENPOST_EMAIL_FROM", "")),
		ResendAPIKey:               getEnvDefault("OPENPOST_RESEND_API_KEY", ""),
		CloudflareEmailAccountID:   strings.TrimSpace(getEnvDefault("OPENPOST_CLOUDFLARE_EMAIL_ACCOUNT_ID", "")),
		CloudflareEmailAPIToken:    getEnvDefault("OPENPOST_CLOUDFLARE_EMAIL_API_TOKEN", ""),
		EmailDeliveryWebhookSecret: getEnvDefault("OPENPOST_EMAIL_DELIVERY_WEBHOOK_SECRET", ""),

		SMTPHost:       getEnvDefault("OPENPOST_SMTP_HOST", ""),
		SMTPPort:       getEnvInt("OPENPOST_SMTP_PORT", 587),
		SMTPUsername:   strings.TrimSpace(getEnvDefault("OPENPOST_SMTP_USERNAME", "")),
		SMTPPassword:   getEnvDefault("OPENPOST_SMTP_PASSWORD", ""),
		SMTPFrom:       getEnvDefault("OPENPOST_SMTP_FROM", ""),
		SMTPTLSMode:    getEnvEnum("OPENPOST_SMTP_TLS_MODE", "starttls", "starttls", "tls", "none"),
		SMTPServerName: getEnvDefault("OPENPOST_SMTP_SERVER_NAME", ""),

		TwitterClientID:                getEnvWithFallbacks("X_CLIENT_ID", "", "TWITTER_CLIENT_ID"),
		TwitterClientSecret:            getEnvWithFallbacks("X_CLIENT_SECRET", "", "TWITTER_CLIENT_SECRET"),
		TwitterRedirectURI:             oauthRedirectFromFrontend("X_REDIRECT_URI", "TWITTER_REDIRECT_URI", frontendURL, "/api/v1/accounts/x/callback"),
		XOAuth2ClientID:                getEnvDefault("X_OAUTH2_CLIENT_ID", ""),
		XOAuth2ClientSecret:            getEnvDefault("X_OAUTH2_CLIENT_SECRET", ""),
		XMonthlyBudgetMicrousd:         getEnvInt64("OPENPOST_X_MONTHLY_BUDGET_MICROUSD", 5_000_000),
		XPostCreateCostMicrousd:        getEnvInt64("OPENPOST_X_POST_CREATE_COST_MICROUSD", 15_000),
		XPostCreateWithURLCostMicrousd: getEnvInt64("OPENPOST_X_POST_CREATE_WITH_URL_COST_MICROUSD", 200_000),
		XEngagementDailyReadBudget:     getEnvInt("OPENPOST_X_ENGAGEMENT_DAILY_READ_BUDGET", 12),
		ProviderUsageRetentionDays:     getEnvInt("OPENPOST_PROVIDER_USAGE_RETENTION_DAYS", 180),

		// Mastodon's OOB flow uses a special URI scheme rather than a
		// real callback URL, so we don't derive from FrontendURL here.
		// Operators who need a real URL can still override via env.
		MastodonRedirectURI: getEnvDefault("MASTODON_REDIRECT_URI", "urn:ietf:wg:oauth:2.0:oob"),

		LinkedInClientID:              getEnvWithFallbacks("LINKEDIN_CLIENT_ID", ""),
		LinkedInClientSecret:          getEnvWithFallbacks("LINKEDIN_CLIENT_SECRET", ""),
		LinkedInRedirectURI:           oauthRedirectFromFrontend("LINKEDIN_REDIRECT_URI", "", frontendURL, "/api/v1/accounts/linkedin/callback"),
		DisableLinkedInThreadReplies:  getEnvBoolWithAliases(false, "OPENPOST_DISABLE_LINKEDIN_THREAD_REPLIES", "LINKEDIN_DISABLE_THREAD_REPLIES"),
		LinkedInAuthMode:              getEnvDefault("OPENPOST_LINKEDIN_AUTH_MODE", "openid"),
		EnableLinkedInOrganizations:   getEnvBoolWithAliases(false, "OPENPOST_LINKEDIN_ORGANIZATIONS_ENABLED"),
		EnableLinkedInMemberReads:     getEnvBoolWithAliases(false, "OPENPOST_LINKEDIN_MEMBER_READS_ENABLED"),
		EnableLinkedInMemberAnalytics: getEnvBoolWithAliases(false, "OPENPOST_LINKEDIN_MEMBER_ANALYTICS_ENABLED"),

		ThreadsClientID:               getEnvWithFallbacks("THREADS_CLIENT_ID", ""),
		ThreadsClientSecret:           getEnvWithFallbacks("THREADS_CLIENT_SECRET", ""),
		ThreadsRedirectURI:            oauthRedirectFromFrontend("THREADS_REDIRECT_URI", "", frontendURL, "/api/v1/accounts/threads/callback"),
		EnableFacebookInsights:        getEnvBoolWithAliases(true, "OPENPOST_ENABLE_FACEBOOK_INSIGHTS"),
		DisableTikTokDisplayAPI:       getEnvBoolWithAliases(false, "OPENPOST_DISABLE_TIKTOK_DISPLAY_API"),
		DisableTikTokDirectPost:       getEnvBoolWithAliases(false, "OPENPOST_DISABLE_TIKTOK_DIRECT_POST"),
		DisableTikTokInboxUpload:      getEnvBoolWithAliases(false, "OPENPOST_DISABLE_TIKTOK_INBOX_UPLOAD"),
		DisabledProviders:             parseStringList(getEnvDefault("OPENPOST_DISABLED_PROVIDERS", "")),
		ProviderCertificationEnforced: getEnvBoolWithAliases(false, "OPENPOST_PROVIDER_CERTIFICATION_ENFORCED"),

		StorageDriver:     getEnvEnum("OPENPOST_STORAGE_DRIVER", StorageDriverLocal, StorageDriverLocal, StorageDriverS3),
		MediaPath:         getEnvDefault("OPENPOST_MEDIA_PATH", "./media"),
		RecentPagesPath:   getEnvDefault("OPENPOST_RECENT_PAGES_PATH", ""),
		MediaURL:          getEnvDefault("OPENPOST_MEDIA_URL", "/media"),
		S3Endpoint:        getEnvDefault("OPENPOST_S3_ENDPOINT", ""),
		S3Region:          getEnvDefault("OPENPOST_S3_REGION", ""),
		S3Bucket:          getEnvDefault("OPENPOST_S3_BUCKET", ""),
		S3AccessKeyID:     getEnvDefault("OPENPOST_S3_ACCESS_KEY_ID", ""),
		S3SecretAccessKey: getEnvDefault("OPENPOST_S3_SECRET_ACCESS_KEY", ""),
		S3PublicBaseURL:   strings.TrimRight(getEnvDefault("OPENPOST_S3_PUBLIC_BASE_URL", ""), "/"),
		S3ForcePathStyle:  getEnvBoolWithAliases(false, "OPENPOST_S3_FORCE_PATH_STYLE"),

		AppE2EHostedSignup:          getEnvBoolWithAliases(false, "OPENPOST_APP_E2E_HOSTED_SIGNUP"),
		AppE2EDeliveryProjection:    getEnvBoolWithAliases(false, "OPENPOST_APP_E2E_DELIVERY_PROJECTION"),
		PaddleAPIKey:                getEnvDefault("OPENPOST_PADDLE_API_KEY", ""),
		PaddleAPIBaseURL:            strings.TrimRight(strings.TrimSpace(getEnvDefault("OPENPOST_PADDLE_API_BASE_URL", "")), "/"),
		PaddleEnvironment:           strings.ToLower(strings.TrimSpace(getEnvDefault("OPENPOST_PADDLE_ENVIRONMENT", ""))),
		PaddleClientToken:           getEnvDefault("OPENPOST_PADDLE_CLIENT_TOKEN", ""),
		PaddleWebhookSecret:         getEnvDefault("OPENPOST_PADDLE_WEBHOOK_SECRET", ""),
		BillingDiscordWebhookURL:    strings.TrimSpace(getEnvDefault("OPENPOST_BILLING_DISCORD_WEBHOOK_URL", "")),
		PaddleCheckoutReturnURL:     strings.TrimSpace(getEnvDefault("OPENPOST_PADDLE_CHECKOUT_RETURN_URL", "")),
		PaddleFounderMonthlyPriceID: getEnvDefault("OPENPOST_PADDLE_FOUNDER_MONTHLY_PRICE_ID", ""),
		PaddleFounderAnnualPriceID:  getEnvDefault("OPENPOST_PADDLE_FOUNDER_ANNUAL_PRICE_ID", ""),
		PaddleTeamMonthlyPriceID:    getEnvDefault("OPENPOST_PADDLE_TEAM_MONTHLY_PRICE_ID", ""),
		PaddleTeamAnnualPriceID:     getEnvDefault("OPENPOST_PADDLE_TEAM_ANNUAL_PRICE_ID", ""),
		PaddleAgencyMonthlyPriceID:  getEnvDefault("OPENPOST_PADDLE_AGENCY_MONTHLY_PRICE_ID", ""),
		PaddleAgencyAnnualPriceID:   getEnvDefault("OPENPOST_PADDLE_AGENCY_ANNUAL_PRICE_ID", ""),
	}
	cfg.Zernio = ZernioKey{
		WorkspaceID:       strings.TrimSpace(getEnvDefault("OPENPOST_ZERNIO_WORKSPACE_ID", "")),
		APIKey:            strings.TrimSpace(getEnvDefault("OPENPOST_ZERNIO_API_KEY", "")),
		InstanceAPIKey:    strings.TrimSpace(getEnvDefault("OPENPOST_ZERNIO_INSTANCE_API_KEY", "")),
		InstancePlatforms: parseStringList(getEnvDefault("OPENPOST_ZERNIO_INSTANCE_PLATFORMS", "")),
		Hosted:            edition == EditionCloud,
	}
	cfg.ZernioWebhookSecret = strings.TrimSpace(getEnvDefault("OPENPOST_ZERNIO_WEBHOOK_SECRET", ""))
	// Ambient developer credentials must not switch an existing deployment.
	cfg.DirectOpenAI = getEnvBoolWithAliases(false, "OPENPOST_DIRECT_OPENAI")
	if cfg.DirectOpenAI {
		cfg.OpenAIAPIKey = strings.TrimSpace(getEnvDefault("OPENAI_API_KEY", ""))
		cfg.TextGenerationModel, cfg.EditorAgentModel, cfg.ImageCaptionModel, cfg.MemeGenerationModel = LunaModel, LunaModel, LunaModel, LunaModel
		cfg.DecisionModel, cfg.WorkflowDecisionModel = LunaModel, LunaModel
		cfg.AIAPIKey = ""
		cfg.ImageCaptionProvider, cfg.ContentAIProvider, cfg.DecisionAIProvider = "", "", ""
		cfg.ImageCaptionRequireZDR, cfg.ContentAIRequireZDR, cfg.DecisionAIRequireZDR = false, false, false
	}
	cfg.registrationsClosedByDefault = edition != EditionCloud && !envValueSet("OPENPOST_DISABLE_REGISTRATIONS")
	finalizeLoadedConfig(cfg, encryptionKeyIDErr)
	return cfg
}

// RegistrationsClosedByDefault reports whether registration is closed only by
// the self-hosted default. Accounts that single sign-on providers create on
// first sign-in stay allowed then; an explicit true closes those too.
func (c *Config) RegistrationsClosedByDefault() bool {
	return c.DisableRegistrations && c.registrationsClosedByDefault
}

func finalizeLoadedConfig(cfg *Config, encryptionKeyIDErr error) {
	cfg.setEncryptionKeyringLoadError(encryptionKeyIDErr)
	if cfg.PublicURL == "" {
		cfg.PublicURL = cfg.FrontendURL
	}
	if cfg.UploadURL == "" {
		cfg.UploadURL = cfg.PublicURL
	}
	cfg.MediaURL = resolveMediaURL(cfg.MediaURL, cfg.PublicURL)
	resolveEmailDefaults(cfg)
	if parsed, err := url.Parse(cfg.PublicURL); err == nil && parsed.Hostname() != "" {
		cfg.WebAuthnRPID = parsed.Hostname()
	} else {
		cfg.WebAuthnRPID = "localhost"
	}
	loadLegacyMastodonServers("MASTODON_SERVERS", &cfg.MastodonServers)
	loadLegacyMastodonServers("PIXELFED_SERVERS", &cfg.PixelfedServers)
	cfg.ProviderApps = providerAppsFromLegacyConfig(cfg)
	if raw := getEnvDefault("OPENPOST_PROVIDER_APPS", ""); raw != "" {
		var apps []platform.AppConfig
		if err := json.Unmarshal([]byte(raw), &apps); err != nil {
			log.Printf("WARNING: failed to parse OPENPOST_PROVIDER_APPS JSON: %v", err)
		} else {
			cfg.ProviderApps = platform.MergeAppConfigs(cfg.ProviderApps, defaultProviderAppConfig(cfg, apps)...)
		}
	}
	warnOnXOAuth1Only(cfg.ProviderApps)
	loadPreviousEncryptionKeys(cfg)
	mediaSigningKey, mediaSigningKeyErr := getEncryptionKeyringEnvDefault("OPENPOST_MEDIA_SIGNING_KEY", cfg.EncryptionKey)
	cfg.MediaSigningKey = mediaSigningKey
	cfg.setEncryptionKeyringLoadError(mediaSigningKeyErr)
	cfg.TrustedProxyCIDRs = nil
	for _, cidr := range strings.Split(getEnvDefault("OPENPOST_TRUSTED_PROXY_CIDRS", ""), ",") {
		if cidr = strings.TrimSpace(cidr); cidr != "" {
			cfg.TrustedProxyCIDRs = append(cfg.TrustedProxyCIDRs, cidr)
		}
	}
	cfg.AllowedPrivateCIDRs = nil
	for _, cidr := range strings.Split(getEnvDefault("OPENPOST_ALLOWED_PRIVATE_CIDRS", ""), ",") {
		if cidr = strings.TrimSpace(cidr); cidr != "" {
			cfg.AllowedPrivateCIDRs = append(cfg.AllowedPrivateCIDRs, cidr)
		}
	}
	cfg.WorkflowsAIEnabled = getEnvBoolWithAliases(true, "OPENPOST_WORKFLOWS_AI_ENABLED")
	cfg.WorkflowsAIMonthlyCalls = getEnvInt64("OPENPOST_WORKFLOWS_AI_MONTHLY_CALL_LIMIT", 1000)
	cfg.CORSOrigins = buildCORSOrigins(
		cfg.Edition,
		cfg.FrontendURL,
		getEnvWithFallbacks("OPENPOST_EXTRA_CORS_ORIGINS", "", "OPENPOST_CORS_EXTRA_ORIGINS"),
	)
	warnOnPlaceholderURL(cfg)
	warnOnIgnoredPaddleVars()
}

func resolveEmailDefaults(cfg *Config) {
	if cfg.EmailFrom == "" {
		cfg.EmailFrom = strings.TrimSpace(cfg.SMTPFrom)
	}
	if cfg.EmailProvider != "" {
		return
	}
	switch {
	case strings.TrimSpace(cfg.ResendAPIKey) != "":
		cfg.EmailProvider = "resend"
	case strings.TrimSpace(cfg.CloudflareEmailAccountID) != "" || strings.TrimSpace(cfg.CloudflareEmailAPIToken) != "":
		cfg.EmailProvider = "cloudflare"
	case strings.TrimSpace(cfg.SMTPHost) != "":
		cfg.EmailProvider = "smtp"
	}
}

func loadLegacyMastodonServers(envName string, destination *[]MastodonServerConfig) {
	raw := getEnvDefault(envName, "")
	if raw == "" {
		return
	}
	var servers []MastodonServerConfig
	if err := json.Unmarshal([]byte(raw), &servers); err != nil {
		log.Printf("WARNING: failed to parse %s JSON: %v", envName, err)
		return
	}
	*destination = servers
}

func postHogBrowserDefaults(edition, apiHost string) (string, string) {
	if edition == EditionCloud {
		return managedPostHogBrowserHostURL, managedPostHogUIHostURL
	}
	return apiHost, ""
}

func telemetryDefaults(edition string) (bool, string) {
	if edition == EditionCloud {
		return true, "production"
	}
	return false, "selfhost"
}

func resolveMediaURL(mediaURL, publicURL string) string {
	mediaURL = strings.TrimSpace(mediaURL)
	if mediaURL == "" {
		return mediaURL
	}
	parsedMediaURL, err := url.Parse(mediaURL)
	if err != nil || parsedMediaURL.IsAbs() {
		return strings.TrimRight(mediaURL, "/")
	}
	parsedPublicURL, err := url.Parse(strings.TrimRight(strings.TrimSpace(publicURL), "/") + "/")
	if err != nil || !parsedPublicURL.IsAbs() {
		return strings.TrimRight(mediaURL, "/")
	}
	return strings.TrimRight(parsedPublicURL.ResolveReference(parsedMediaURL).String(), "/")
}

func providerAppsFromLegacyConfig(cfg *Config) []platform.AppConfig {
	apps := []platform.AppConfig{{Provider: "bluesky"}, {Provider: "devnull"}, {Provider: "discord"}, {Provider: "peertube"}, {Provider: "lemmy"}, {Provider: "piefed"}, {Provider: "slack"}}
	if cfg.TwitterClientID != "" || cfg.XOAuth2ClientID != "" {
		apps = append(apps, platform.AppConfig{
			Provider:           "x",
			ClientID:           cfg.TwitterClientID,
			ClientSecret:       cfg.TwitterClientSecret,
			RedirectURI:        cfg.TwitterRedirectURI,
			OAuth2ClientID:     cfg.XOAuth2ClientID,
			OAuth2ClientSecret: cfg.XOAuth2ClientSecret,
		})
	}
	for _, server := range cfg.MastodonServers {
		apps = append(apps, platform.AppConfig{
			Provider:     "mastodon",
			Name:         server.Name,
			ClientID:     server.ClientID,
			ClientSecret: server.ClientSecret,
			RedirectURI:  cfg.MastodonRedirectURI,
			InstanceURL:  server.InstanceURL,
		})
	}
	for _, server := range cfg.PixelfedServers {
		apps = append(apps, platform.AppConfig{
			Provider:     "pixelfed",
			Name:         server.Name,
			ClientID:     server.ClientID,
			ClientSecret: server.ClientSecret,
			RedirectURI:  cfg.MastodonRedirectURI,
			InstanceURL:  server.InstanceURL,
		})
	}
	if cfg.LinkedInClientID != "" {
		apps = append(apps, platform.AppConfig{
			Provider:     "linkedin",
			ClientID:     cfg.LinkedInClientID,
			ClientSecret: cfg.LinkedInClientSecret,
			RedirectURI:  cfg.LinkedInRedirectURI,
		})
	}
	if cfg.ThreadsClientID != "" {
		apps = append(apps, platform.AppConfig{
			Provider:     "threads",
			ClientID:     cfg.ThreadsClientID,
			ClientSecret: cfg.ThreadsClientSecret,
			RedirectURI:  cfg.ThreadsRedirectURI,
		})
	}
	return defaultProviderAppConfig(cfg, apps)
}

func defaultProviderAppConfig(cfg *Config, apps []platform.AppConfig) []platform.AppConfig {
	out := make([]platform.AppConfig, 0, len(apps))
	for _, app := range apps {
		app = platform.NormalizeAppConfig(app)
		if app.Provider == "snapchat" && (cfg.Edition != EditionSelfHost || !app.SnapchatPublicProfileApproved) {
			continue
		}
		if app.RedirectURI == "" && (app.Provider != "discord" || app.ConnectionMode != platform.ConnectionModeWebhook) {
			app.RedirectURI = providerRedirectURI(cfg, app.Provider)
		}
		out = append(out, app)
	}
	return out
}

func providerRedirectURI(cfg *Config, provider string) string {
	redirects := map[string]string{
		"x":              cfg.TwitterRedirectURI,
		"discord":        oauthRedirectFromFrontend("", "", cfg.FrontendURL, "/api/v1/accounts/discord/callback"),
		"facebook":       oauthRedirectFromFrontend("", "", cfg.FrontendURL, "/api/v1/accounts/facebook/callback"),
		"googlebusiness": oauthRedirectFromFrontend("", "", cfg.FrontendURL, "/api/v1/accounts/googlebusiness/callback"),
		"instagram":      oauthRedirectFromFrontend("", "", cfg.FrontendURL, "/api/v1/accounts/instagram/callback"),
		"mastodon":       cfg.MastodonRedirectURI,
		"pixelfed":       cfg.MastodonRedirectURI,
		"snapchat":       oauthRedirectFromFrontend("", "", cfg.FrontendURL, "/api/v1/accounts/snapchat/callback"),
		"pinterest":      oauthRedirectFromFrontend("", "", cfg.FrontendURL, "/api/v1/accounts/pinterest/callback"),
		"linkedin":       cfg.LinkedInRedirectURI,
		"threads":        cfg.ThreadsRedirectURI,
		"tiktok":         oauthRedirectFromFrontend("", "", cfg.FrontendURL, "/api/v1/accounts/tiktok/callback"),
		"youtube":        oauthRedirectFromFrontend("", "", cfg.FrontendURL, "/api/v1/accounts/youtube/callback"),
	}
	return redirects[provider]
}

// buildCORSOrigins lists the origins that may call the API with credentials:
// the app itself and what the operator added. Nothing is trusted by default,
// because any program on a person's computer can answer on localhost.
func buildCORSOrigins(edition, frontendURL, extraRaw string) []string {
	origins := make([]string, 0, 3)
	addOrigin := func(origin string) {
		origin = strings.TrimRight(strings.TrimSpace(origin), "/")
		if origin == "" {
			return
		}
		for _, existing := range origins {
			if existing == origin {
				return
			}
		}
		origins = append(origins, origin)
	}

	addOrigin(frontendURL)
	if edition == EditionCloud && frontendURL == "https://app.openpo.st" {
		// The hosted marketing site reads the cached public GitHub count from the app API.
		addOrigin("https://openpo.st")
	}
	for _, origin := range strings.Split(extraRaw, ",") {
		addOrigin(origin)
	}
	return origins
}

func parseStringList(raw string) []string {
	parts := strings.FieldsFunc(raw, func(r rune) bool {
		return r == ',' || r == ';' || r == '\n' || r == '\t' || r == ' '
	})
	values := make([]string, 0, len(parts))
	for _, part := range parts {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		if !slices.Contains(values, part) {
			values = append(values, part)
		}
	}
	return values
}

func loadPreviousEncryptionKeys(cfg *Config) {
	raw, err := getEncryptionKeyringEnvDefault("OPENPOST_ENCRYPTION_PREVIOUS_KEYS", "")
	if err != nil {
		cfg.setEncryptionKeyringLoadError(err)
		return
	}
	if raw == "" {
		return
	}
	var keys map[string]string
	if err := json.Unmarshal([]byte(raw), &keys); err != nil || keys == nil {
		cfg.setEncryptionKeyringLoadError(fmt.Errorf("OPENPOST_ENCRYPTION_PREVIOUS_KEYS must be a valid JSON object"))
		return
	}
	cfg.EncryptionPreviousKeys = make(map[string]string, len(keys))
	for keyID, key := range keys {
		normalizedKeyID := strings.TrimSpace(keyID)
		if _, exists := cfg.EncryptionPreviousKeys[normalizedKeyID]; exists {
			cfg.setEncryptionKeyringLoadError(fmt.Errorf("OPENPOST_ENCRYPTION_PREVIOUS_KEYS contains duplicate normalized key IDs"))
			return
		}
		cfg.EncryptionPreviousKeys[normalizedKeyID] = key
	}
}

func (c *Config) setEncryptionKeyringLoadError(err error) {
	if err != nil && c.encryptionKeyringLoadErr == nil {
		c.encryptionKeyringLoadErr = err
	}
}

func getEncryptionKeyringEnvDefault(key, fallback string) (string, error) {
	if value := os.Getenv(key); value != "" {
		return value, nil
	}

	fileKey := key + "_FILE"
	path := strings.TrimSpace(os.Getenv(fileKey))
	if path == "" {
		return fallback, nil
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return "", fmt.Errorf("%s must reference a readable file", fileKey)
	}
	value := strings.TrimSpace(string(raw))
	if value == "" {
		return "", fmt.Errorf("%s must reference a nonempty file", fileKey)
	}
	return value, nil
}

func (c *Config) ValidateRuntime() error {
	if err := c.ValidateEncryptionKeyring(); err != nil {
		return err
	}
	if err := c.ValidateManagedSettings(); err != nil {
		return err
	}
	if err := c.validateProxyAuthentication(); err != nil {
		return err
	}
	if err := c.validateOwnerConsole(); err != nil {
		return err
	}
	if err := c.validateFounderChat(); err != nil {
		return err
	}
	if err := validateBillingDiscordWebhookURL(c.BillingDiscordWebhookURL); err != nil {
		return err
	}
	if _, err := platform.NormalizeDiscordPresenceStreamURL(c.DiscordPresenceStreamURL); err != nil {
		return fmt.Errorf("OPENPOST_DISCORD_PRESENCE_STREAM_URL: %w", err)
	}
	if err := c.validateSecurityRuntime(); err != nil {
		return err
	}

	if c.Edition != EditionCloud {
		if strings.TrimSpace(c.DatabaseURL) == "" && !c.BundledPostgres {
			return errors.New("OPENPOST_DATABASE_URL is required: set it to a PostgreSQL 17 database URL, or run the official container image, which bundles PostgreSQL")
		}
		return nil
	}

	missing := append(c.missingCloudDataPlaneConfig(), c.missingCloudManagedConfig()...)
	missing = append(missing, c.invalidCloudImageCaptionConfig()...)
	missing = append(missing, c.invalidCloudCORSConfig()...)
	if len(missing) > 0 {
		return fmt.Errorf("OPENPOST_EDITION=cloud requires: %s", strings.Join(missing, ", "))
	}
	return nil
}

// ValidateManagedRuntimeSettings checks both edition-neutral managed rules and
// cloud-edition constraints governed by managed settings so saving overrides
// cannot persist a configuration that startup ValidateRuntime would reject.
func (c *Config) ValidateManagedRuntimeSettings() error {
	if err := c.ValidateManagedSettings(); err != nil {
		return err
	}
	if c.FeedbackEnabled {
		if err := ValidateFeedbackDestination(c.Edition == EditionCloud, c.FeedbackRecipient, c.FeedbackDestinationURL); err != nil {
			return err
		}
	}
	if c.Edition == EditionCloud {
		if missing := c.missingCloudManagedConfig(); len(missing) > 0 {
			return fmt.Errorf("OPENPOST_EDITION=cloud requires: %s", strings.Join(missing, ", "))
		}
	}
	return nil
}

func (c *Config) missingCloudManagedConfig() []string {
	missing := append([]string{}, c.missingCloudBillingConfig()...)
	missing = append(missing, c.missingCloudAccountConfig()...)
	missing = append(missing, c.invalidCloudContentAIConfig()...)
	missing = append(missing, c.invalidCloudDecisionAIConfig()...)
	missing = append(missing, c.missingCloudTelemetryConfig()...)
	missing = append(missing, c.invalidCloudUsageBudgetConfig()...)
	return missing
}

// invalidCloudUsageBudgetConfig lists the provider budget and retention
// settings that must not be negative.
func (c *Config) invalidCloudUsageBudgetConfig() []string {
	var invalid []string
	for _, setting := range []struct {
		name  string
		value int64
	}{
		{"OPENPOST_X_MONTHLY_BUDGET_MICROUSD", c.XMonthlyBudgetMicrousd},
		{"OPENPOST_X_POST_CREATE_COST_MICROUSD", c.XPostCreateCostMicrousd},
		{"OPENPOST_X_POST_CREATE_WITH_URL_COST_MICROUSD", c.XPostCreateWithURLCostMicrousd},
		{"OPENPOST_X_ENGAGEMENT_DAILY_READ_BUDGET", int64(c.XEngagementDailyReadBudget)},
		{"OPENPOST_PROVIDER_USAGE_RETENTION_DAYS", int64(c.ProviderUsageRetentionDays)},
	} {
		if setting.value < 0 {
			invalid = append(invalid, setting.name+" >= 0")
		}
	}
	return invalid
}

func validateBillingDiscordWebhookURL(rawURL string) error {
	rawURL = strings.TrimSpace(rawURL)
	if rawURL == "" {
		return nil
	}
	parsed, err := url.Parse(rawURL)
	if err != nil || parsed.Scheme != "https" || parsed.User != nil || parsed.Hostname() == "" {
		return fmt.Errorf("OPENPOST_BILLING_DISCORD_WEBHOOK_URL must be an HTTPS Discord webhook URL")
	}
	host := strings.ToLower(parsed.Hostname())
	if host != "discord.com" && host != "discordapp.com" {
		return fmt.Errorf("OPENPOST_BILLING_DISCORD_WEBHOOK_URL must use discord.com or discordapp.com")
	}
	if !strings.HasPrefix(parsed.EscapedPath(), "/api/webhooks/") {
		return fmt.Errorf("OPENPOST_BILLING_DISCORD_WEBHOOK_URL must point to a Discord webhook")
	}
	return nil
}

func (c *Config) validateProxyAuthentication() error {
	if c.ProxyAuthSecret == "" {
		return nil
	}
	if err := secretError("OPENPOST_PROXY_AUTH_SECRET", c.ProxyAuthSecret); err != nil {
		return err
	}
	if c.Edition == EditionCloud {
		return errors.New("OPENPOST_PROXY_AUTH_SECRET is only supported with OPENPOST_EDITION=selfhost")
	}
	return nil
}

func (c *Config) ValidateEncryptionKeyring() error {
	if c.encryptionKeyringLoadErr != nil {
		return c.encryptionKeyringLoadErr
	}
	if c.EncryptionKeyID == "" {
		if len(c.EncryptionPreviousKeys) > 0 {
			return fmt.Errorf("OPENPOST_ENCRYPTION_PREVIOUS_KEYS requires an explicit OPENPOST_ENCRYPTION_KEY_ID")
		}
		return validateMediaSigningKey(c.MediaSigningKey, c.EncryptionKey)
	}
	if err := validateEncryptionKeyID(c.EncryptionKeyID); err != nil {
		return fmt.Errorf("OPENPOST_ENCRYPTION_KEY_ID is invalid: %w", err)
	}

	keyIDs := make([]string, 0, len(c.EncryptionPreviousKeys))
	for keyID := range c.EncryptionPreviousKeys {
		keyIDs = append(keyIDs, keyID)
	}
	sort.Strings(keyIDs)
	for _, keyID := range keyIDs {
		if err := validateEncryptionKeyID(keyID); err != nil {
			return fmt.Errorf("OPENPOST_ENCRYPTION_PREVIOUS_KEYS contains an invalid key ID: %w", err)
		}
		if keyID == c.EncryptionKeyID {
			return fmt.Errorf("OPENPOST_ENCRYPTION_PREVIOUS_KEYS must not contain the current primary key ID")
		}
		if err := secretError(fmt.Sprintf("OPENPOST_ENCRYPTION_PREVIOUS_KEYS key %q", keyID), c.EncryptionPreviousKeys[keyID]); err != nil {
			return err
		}
	}
	return validateMediaSigningKey(c.MediaSigningKey, c.EncryptionKey)
}

func validateMediaSigningKey(key, encryptionKey string) error {
	if key == "" || key == encryptionKey {
		return nil
	}
	return secretError("OPENPOST_MEDIA_SIGNING_KEY", key)
}

func validateEncryptionKeyID(keyID string) error {
	if keyID == "" {
		return fmt.Errorf("a key ID is required")
	}
	if len(keyID) > 255 {
		return fmt.Errorf("a key ID must not exceed 255 bytes")
	}
	for _, character := range keyID {
		if character >= 'a' && character <= 'z' ||
			character >= 'A' && character <= 'Z' ||
			character >= '0' && character <= '9' ||
			character == '.' || character == '_' || character == '-' {
			continue
		}
		return fmt.Errorf("key IDs may contain only letters, numbers, periods, underscores, and hyphens")
	}
	return nil
}

func (c *Config) missingCloudTelemetryConfig() []string {
	missing := make([]string, 0, 5)
	if !c.TelemetryEnabled {
		missing = append(missing, "OPENPOST_TELEMETRY_ENABLED=true")
	}
	for key, value := range map[string]string{
		"OPENPOST_POSTHOG_PROJECT_TOKEN": c.PostHogProjectToken,
		"OPENPOST_POSTHOG_API_HOST":      c.PostHogAPIHost,
		"OPENPOST_POSTHOG_BROWSER_HOST":  c.PostHogBrowserHost,
		"OPENPOST_POSTHOG_UI_HOST":       c.PostHogUIHost,
	} {
		if strings.TrimSpace(value) == "" {
			missing = append(missing, key)
		}
	}
	sort.Strings(missing)
	return missing
}

func (c *Config) invalidCloudImageCaptionConfig() []string {
	if strings.TrimSpace(c.AIAPIKey) == "" {
		return nil
	}
	var invalid []string
	if c.ImageCaptionProvider != "azure/eu" {
		invalid = append(invalid, "OPENPOST_IMAGE_CAPTION_PROVIDER=azure/eu")
	}
	if !c.ImageCaptionRequireZDR {
		invalid = append(invalid, "OPENPOST_IMAGE_CAPTION_REQUIRE_ZDR=true")
	}
	return invalid
}

func (c *Config) invalidCloudContentAIConfig() []string {
	if strings.TrimSpace(c.AIBaseURL) != "" {
		return []string{"OPENPOST_AI_BASE_URL must be empty for Hosted OpenRouter routing"}
	}
	if strings.TrimSpace(c.AIAPIKey) == "" {
		return nil
	}
	var invalid []string
	if c.ContentAIProvider != "azure/eu" {
		invalid = append(invalid, "OPENPOST_CONTENT_AI_PROVIDER=azure/eu")
	}
	if !c.ContentAIRequireZDR {
		invalid = append(invalid, "OPENPOST_CONTENT_AI_REQUIRE_ZDR=true")
	}
	return invalid
}

// EffectiveDecisionModel returns the canonical decision model, falling back to
// the legacy workflow decision field if only the legacy field was populated.
func (c *Config) EffectiveDecisionModel() string {
	if model := strings.TrimSpace(c.DecisionModel); model != "" {
		return model
	}
	return strings.TrimSpace(c.WorkflowDecisionModel)
}

// EffectiveDecisionProvider returns the OpenRouter provider pin for AI
// decisions. Custom gateways return an empty provider because OpenRouter
// provider routing does not apply to them.
func (c *Config) EffectiveDecisionProvider() string {
	if strings.TrimSpace(c.AIBaseURL) != "" {
		return ""
	}
	if provider := strings.TrimSpace(c.DecisionAIProvider); provider != "" {
		return provider
	}
	if strings.HasPrefix(strings.ToLower(c.EffectiveDecisionModel()), "typesafe/") {
		return "typesafe"
	}
	return ""
}

func isMovingDecisionModelAlias(model string) bool {
	lower := strings.ToLower(strings.TrimSpace(model))
	return lower == "latest" || strings.HasSuffix(lower, ":latest") || strings.HasSuffix(lower, "-latest") || strings.HasSuffix(lower, "/latest")
}

// EffectiveDecisionRequireZDR returns the explicit decision ZDR setting when
// configured, otherwise inheriting ContentAIRequireZDR (including runtime
// managed-setting overrides).
func (c *Config) EffectiveDecisionRequireZDR() bool {
	if c.decisionAIRequireZDRSet {
		return c.DecisionAIRequireZDR
	}
	return c.DecisionAIRequireZDR || c.ContentAIRequireZDR
}

func (c *Config) invalidCloudDecisionAIConfig() []string {
	if strings.TrimSpace(c.AIAPIKey) == "" || !c.DecisionAIEnabled {
		return nil
	}
	var invalid []string
	model := c.EffectiveDecisionModel()
	if model == "" {
		invalid = append(invalid, "OPENPOST_DECISION_MODEL")
	} else if isMovingDecisionModelAlias(model) {
		invalid = append(invalid, "OPENPOST_DECISION_MODEL must pin a tested model version instead of a moving latest alias")
	}
	if c.EffectiveDecisionProvider() == "" {
		invalid = append(invalid, "OPENPOST_DECISION_AI_PROVIDER")
	}
	if !c.EffectiveDecisionRequireZDR() {
		invalid = append(invalid, "OPENPOST_DECISION_AI_REQUIRE_ZDR=true")
	}
	return invalid
}

func (c *Config) validateDirectOpenAI() error {
	if !c.DirectOpenAI {
		return nil
	}
	if c.OpenAIAPIKey == "" {
		return errors.New("OPENPOST_DIRECT_OPENAI requires OPENAI_API_KEY or OPENAI_API_KEY_FILE")
	}
	if c.AIBaseURL != "" {
		return errors.New("unset OPENPOST_AI_BASE_URL to use direct OpenAI")
	}
	if c.TextGenerationModel != LunaModel || c.EditorAgentModel != LunaModel || c.ImageCaptionModel != LunaModel || c.MemeGenerationModel != LunaModel || c.EffectiveDecisionModel() != LunaModel {
		return errors.New("remove saved model overrides to use direct OpenAI with gpt-6-luna")
	}
	if c.ContentAIProvider != "" || c.DecisionAIProvider != "" || c.EffectiveDecisionRequireZDR() || c.ContentAIRequireZDR {
		return errors.New("remove saved OpenRouter provider and retention overrides to use direct OpenAI")
	}
	return nil
}

func (c *Config) ValidateManagedSettings() error {
	if err := c.validateDirectOpenAI(); err != nil {
		return err
	}
	if err := c.Zernio.validate(); err != nil {
		return err
	}
	if err := c.validateZernioWebhookSecret(); err != nil {
		return err
	}
	if c.Edition == EditionCloud && strings.TrimSpace(c.ConnectorsFile) != "" {
		return fmt.Errorf("operator-installed connectors are limited to self-hosted deployments")
	}
	if c.Edition == EditionCloud && len(c.AllowedPrivateCIDRs) > 0 {
		return fmt.Errorf("allowed private networks are limited to self-hosted deployments")
	}
	if invalid := c.invalidAuthenticationConfig(); len(invalid) > 0 {
		return fmt.Errorf("invalid authentication configuration: %s", strings.Join(invalid, ", "))
	}
	if c.DisableTikTokDirectPost && c.DisableTikTokInboxUpload {
		return fmt.Errorf("OPENPOST_DISABLE_TIKTOK_DIRECT_POST and OPENPOST_DISABLE_TIKTOK_INBOX_UPLOAD cannot both be true; TikTok needs at least one posting mode")
	}
	return nil
}

// ValidateFeedbackDestination rejects partial overrides before an admin
// can save settings that prevent startup or mislabel the recipient.
func ValidateFeedbackDestination(hosted bool, recipient, webhook string) error {
	recipient, webhook = strings.TrimSpace(recipient), strings.TrimSpace(webhook)
	if !hosted && recipient == "" && webhook == "" {
		return nil
	}
	if recipient == "" || webhook == "" {
		return errors.New("set both OPENPOST_FEEDBACK_RECIPIENT and OPENPOST_FEEDBACK_DESTINATION_URL for a custom destination")
	}
	parsed, err := url.Parse(webhook)
	if err != nil || parsed.Scheme != "https" || parsed.Hostname() == "" || parsed.User != nil {
		return errors.New("OPENPOST_FEEDBACK_DESTINATION_URL must be an HTTPS webhook URL")
	}
	return nil
}

func (c *Config) missingCloudAccountConfig() []string {
	missing := make([]string, 0, 12)
	if !c.LegalAcceptanceRequired {
		missing = append(missing, "OPENPOST_LEGAL_ACCEPTANCE_REQUIRED=true")
	}
	if !c.EmailVerificationRequired {
		missing = append(missing, "OPENPOST_EMAIL_VERIFICATION_REQUIRED=true")
	}
	for key, value := range map[string]string{
		"OPENPOST_TERMS_URL":       c.TermsURL,
		"OPENPOST_PRIVACY_URL":     c.PrivacyURL,
		"OPENPOST_TERMS_VERSION":   c.TermsVersion,
		"OPENPOST_PRIVACY_VERSION": c.PrivacyVersion,
		"OPENPOST_SUPPORT_EMAIL":   c.SupportEmail,
	} {
		if strings.TrimSpace(value) == "" {
			missing = append(missing, key)
		}
	}
	officialPolicy := map[string]struct {
		configured string
		expected   string
	}{
		"OPENPOST_TERMS_URL":       {configured: c.TermsURL, expected: legalpolicy.TermsURL},
		"OPENPOST_PRIVACY_URL":     {configured: c.PrivacyURL, expected: legalpolicy.PrivacyURL},
		"OPENPOST_TERMS_VERSION":   {configured: c.TermsVersion, expected: legalpolicy.TermsVersion},
		"OPENPOST_PRIVACY_VERSION": {configured: c.PrivacyVersion, expected: legalpolicy.PrivacyVersion},
	}
	for key, policy := range officialPolicy {
		configured := strings.TrimSpace(policy.configured)
		expected := policy.expected
		if configured != "" && configured != expected {
			missing = append(missing, key+"="+expected)
		}
	}
	sort.Strings(missing)
	return missing
}

func (c *Config) invalidAuthenticationConfig() []string {
	invalid := make([]string, 0, 8)
	invalid = append(invalid, c.invalidGoogleAuthenticationConfig()...)
	invalid = append(invalid, c.invalidEmailProviderConfig()...)
	sort.Strings(invalid)
	return invalid
}

func (c *Config) invalidGoogleAuthenticationConfig() []string {
	googleID := strings.TrimSpace(c.GoogleAuthClientID)
	googleSecret := strings.TrimSpace(c.GoogleAuthClientSecret)
	if (googleID == "") != (googleSecret == "") {
		return []string{"OPENPOST_AUTH_GOOGLE_CLIENT_ID and OPENPOST_AUTH_GOOGLE_CLIENT_SECRET must be configured together"}
	}
	return nil
}

func (c *Config) invalidEmailProviderConfig() []string {
	invalid := make([]string, 0, 6)
	if c.EmailProvider != "" && strings.TrimSpace(c.EmailFrom) == "" {
		invalid = append(invalid, "OPENPOST_EMAIL_FROM is required when an email provider is configured")
	}
	switch c.EmailProvider {
	case "":
	case "smtp":
		if strings.TrimSpace(c.SMTPHost) == "" {
			invalid = append(invalid, "OPENPOST_SMTP_HOST is required for the SMTP email provider")
		}
		if strings.TrimSpace(c.SMTPUsername) != "" && strings.TrimSpace(c.SMTPPassword) == "" {
			invalid = append(invalid, "OPENPOST_SMTP_PASSWORD is required when an SMTP username is configured")
		}
	case "resend":
		if strings.TrimSpace(c.ResendAPIKey) == "" {
			invalid = append(invalid, "OPENPOST_RESEND_API_KEY is required for the Resend email provider")
		}
	case "cloudflare":
		if strings.TrimSpace(c.CloudflareEmailAccountID) == "" {
			invalid = append(invalid, "OPENPOST_CLOUDFLARE_EMAIL_ACCOUNT_ID is required for the Cloudflare email provider")
		}
		if strings.TrimSpace(c.CloudflareEmailAPIToken) == "" {
			invalid = append(invalid, "OPENPOST_CLOUDFLARE_EMAIL_API_TOKEN is required for the Cloudflare email provider")
		}
	default:
		invalid = append(invalid, "OPENPOST_EMAIL_PROVIDER must be smtp, resend, or cloudflare")
	}
	return invalid
}

func (c *Config) missingCloudDataPlaneConfig() []string {
	missing := make([]string, 0, 8)
	if strings.TrimSpace(c.DatabaseURL) == "" {
		missing = append(missing, "OPENPOST_DATABASE_URL")
	}
	if c.StorageDriver != StorageDriverS3 {
		missing = append(missing, "OPENPOST_STORAGE_DRIVER=s3")
	}
	if strings.TrimSpace(c.S3Region) == "" {
		missing = append(missing, "OPENPOST_S3_REGION")
	}
	if strings.TrimSpace(c.S3Bucket) == "" {
		missing = append(missing, "OPENPOST_S3_BUCKET")
	}
	if strings.TrimSpace(c.S3AccessKeyID) == "" {
		missing = append(missing, "OPENPOST_S3_ACCESS_KEY_ID")
	}
	if strings.TrimSpace(c.S3SecretAccessKey) == "" {
		missing = append(missing, "OPENPOST_S3_SECRET_ACCESS_KEY")
	}
	if strings.TrimSpace(c.S3PublicBaseURL) == "" {
		missing = append(missing, "OPENPOST_S3_PUBLIC_BASE_URL")
	}
	return missing
}

func (c *Config) missingCloudBillingConfig() []string {
	missing := make([]string, 0, 16)
	for _, required := range []struct {
		value string
		name  string
	}{
		{c.PaddleAPIKey, "OPENPOST_PADDLE_API_KEY"},
		{c.PaddleEnvironment, "OPENPOST_PADDLE_ENVIRONMENT"},
		{c.PaddleClientToken, "OPENPOST_PADDLE_CLIENT_TOKEN"},
		{c.PaddleWebhookSecret, "OPENPOST_PADDLE_WEBHOOK_SECRET"},
		{c.PaddleFounderMonthlyPriceID, "OPENPOST_PADDLE_FOUNDER_MONTHLY_PRICE_ID"},
		{c.PaddleFounderAnnualPriceID, "OPENPOST_PADDLE_FOUNDER_ANNUAL_PRICE_ID"},
		{c.PaddleTeamMonthlyPriceID, "OPENPOST_PADDLE_TEAM_MONTHLY_PRICE_ID"},
		{c.PaddleTeamAnnualPriceID, "OPENPOST_PADDLE_TEAM_ANNUAL_PRICE_ID"},
		{c.PaddleAgencyMonthlyPriceID, "OPENPOST_PADDLE_AGENCY_MONTHLY_PRICE_ID"},
		{c.PaddleAgencyAnnualPriceID, "OPENPOST_PADDLE_AGENCY_ANNUAL_PRICE_ID"},
	} {
		if strings.TrimSpace(required.value) == "" {
			missing = append(missing, required.name)
		}
	}
	return append(missing, paddleCredentialIssues(c.PaddleEnvironment, c.PaddleAPIKey, c.PaddleClientToken)...)
}

func paddleCredentialIssues(environment, apiKey, clientToken string) []string {
	var issues []string
	switch environment {
	case "":
		return issues
	case "sandbox":
		if apiKey != "" && !strings.HasPrefix(apiKey, "pdl_sdbx_") {
			issues = append(issues, "OPENPOST_PADDLE_API_KEY with pdl_sdbx_ prefix")
		}
		if clientToken != "" && !strings.HasPrefix(clientToken, "test_") {
			issues = append(issues, "OPENPOST_PADDLE_CLIENT_TOKEN with test_ prefix")
		}
	case "production":
		if apiKey != "" && !strings.HasPrefix(apiKey, "pdl_live_") {
			issues = append(issues, "OPENPOST_PADDLE_API_KEY with pdl_live_ prefix")
		}
		if clientToken != "" && !strings.HasPrefix(clientToken, "live_") {
			issues = append(issues, "OPENPOST_PADDLE_CLIENT_TOKEN with live_ prefix")
		}
	default:
		issues = append(issues, "OPENPOST_PADDLE_ENVIRONMENT=sandbox|production")
	}
	return issues
}

func (c *Config) invalidCloudCORSConfig() []string {
	for _, origin := range c.CORSOrigins {
		if strings.TrimSpace(origin) == "*" {
			return []string{"OPENPOST_EXTRA_CORS_ORIGINS without wildcard origins"}
		}
	}
	return nil
}

// warnOnIgnoredPaddleVars detects bare PADDLE_* variables that look
// configured but are never read by the backend. The backend only consumes
// OPENPOST_PADDLE_* from the backend process environment. A root-level
// PADDLE_API_KEY or PADDLE_SANDBOX_API_KEY therefore has no effect and
// creates a silent misconfiguration trap. This warning reports the exact
// ignored names without printing values.
func warnOnIgnoredPaddleVars() {
	ignored := ignoredBarePaddleVars()
	if len(ignored) == 0 {
		return
	}
	log.Printf("============================================================")
	log.Printf("WARNING: ignored Paddle variables without OPENPOST_ prefix:")
	log.Printf("         %s", strings.Join(ignored, ", "))
	log.Printf("         The backend only reads OPENPOST_PADDLE_* from the")
	log.Printf("         backend process environment (apps/server/.env for local")
	log.Printf("         devenv, or the container environment for Docker).")
	log.Printf("         Rename these to OPENPOST_PADDLE_* in that single")
	log.Printf("         runtime location. Bare PADDLE_* is never consumed.")
	log.Printf("============================================================")
}

func ignoredBarePaddleVars() []string {
	var out []string
	for _, env := range os.Environ() {
		key := strings.SplitN(env, "=", 2)[0]
		if key == "" {
			continue
		}
		if strings.HasPrefix(key, "OPENPOST_PADDLE_") {
			continue
		}
		if strings.HasPrefix(key, "OPENPOST_APP_E2E_PADDLE_") {
			continue
		}
		if strings.HasPrefix(key, "PADDLE_") {
			out = append(out, key)
		}
	}
	sort.Strings(out)
	return out
}

// warnOnPlaceholderURL emits a loud startup warning when the operator is
// running with the binary's default `http://localhost:8080` for
// OPENPOST_APP_URL/OPENPOST_PUBLIC_URL, which is almost always wrong in
// production. The check only fires when neither env var was set
// explicitly, so `devenv shell` and any operator who has set a real URL
// are not affected.
// warnOnXOAuth1Only flags an X app configured without OAuth 2.0 credentials.
// It keeps working with OAuth 1.0a until X retires it, so it does not block.
func warnOnXOAuth1Only(apps []platform.AppConfig) {
	for _, app := range apps {
		if app.Provider == "x" && app.ClientID != "" && app.OAuth2ClientID == "" {
			log.Printf("WARNING: X is configured with OAuth 1.0a only. X retires OAuth 1.0a on January 31, 2027, and new X apps cannot enable it. Set X_OAUTH2_CLIENT_ID and X_OAUTH2_CLIENT_SECRET (or oauth2_client_id and oauth2_client_secret in OPENPOST_PROVIDER_APPS) to migrate connected X accounts to OAuth 2.0.")
		}
	}
}

func warnOnPlaceholderURL(cfg *Config) {
	if envValueSet("OPENPOST_APP_URL") {
		return
	}
	if envValueSet("OPENPOST_FRONTEND_URL") {
		return
	}
	log.Printf("============================================================")
	log.Printf("WARNING: OPENPOST_APP_URL is not set; falling back to")
	log.Printf("         %s. OAuth callbacks, WebAuthn origins, and the", cfg.FrontendURL)
	log.Printf("         public media URL will all advertise this address.")
	log.Printf("         Set OPENPOST_APP_URL=https://your-public-host in")
	log.Printf("         production. See .env.example for details.")
	log.Printf("============================================================")
}

// isEnvSet reports whether an explicit environment choice exists for key,
// either directly or through its _FILE companion. Diagnostics uses it so an
// explicit OPENPOST_DIAGNOSTICS_ENABLED=false always wins over stored
// settings, even though the default is also disabled.
func isEnvSet(key string) bool {
	if _, _, ok := getEnvValue(key); ok {
		return true
	}
	return false
}

func getEnvDefault(key, fallback string) string {
	if value, _, ok := getEnvValue(key); ok {
		return value
	}
	return fallback
}

func getEnvWithFallbacks(primary, fallback string, aliases ...string) string {
	keys := append([]string{primary}, aliases...)
	for _, alias := range keys {
		if value, _, ok := getEnvValue(alias); ok {
			return value
		}
	}
	return fallback
}

func getEnvBoolWithAliases(fallback bool, keys ...string) bool {
	for _, key := range keys {
		value, source, ok := getEnvValue(key)
		if !ok {
			continue
		}

		parsed, err := strconv.ParseBool(strings.TrimSpace(value))
		if err != nil {
			log.Printf("WARNING: invalid boolean for %s=%q, using default %t", source, value, fallback)
			return fallback
		}
		return parsed
	}

	return fallback
}

func getEnvInt(key string, fallback int) int {
	value, source, ok := getEnvValue(key)
	if !ok {
		return fallback
	}
	parsed, err := strconv.Atoi(strings.TrimSpace(value))
	if err != nil {
		log.Printf("WARNING: invalid integer for %s=%q, using default %d", source, value, fallback)
		return fallback
	}
	return parsed
}

func getEnvInt64(key string, fallback int64) int64 {
	value, source, ok := getEnvValue(key)
	if !ok {
		return fallback
	}
	parsed, err := strconv.ParseInt(strings.TrimSpace(value), 10, 64)
	if err != nil {
		log.Printf("WARNING: invalid integer for %s=%q, using default %d", source, value, fallback)
		return fallback
	}
	return parsed
}

func getEnvEnum(key, fallback string, allowed ...string) string {
	value := strings.ToLower(strings.TrimSpace(getEnvDefault(key, "")))
	if value == "" {
		return fallback
	}

	for _, candidate := range allowed {
		if value == candidate {
			return value
		}
	}

	log.Printf("WARNING: invalid value for %s=%q, using default %q", key, value, fallback)
	return fallback
}

func envValueSet(key string) bool {
	_, _, ok := getEnvValue(key)
	return ok
}

func getEnvValue(key string) (string, string, bool) {
	if key == "" {
		return "", "", false
	}
	if value := os.Getenv(key); value != "" {
		return value, key, true
	}

	fileKey := key + "_FILE"
	path := strings.TrimSpace(os.Getenv(fileKey))
	if path == "" {
		return "", "", false
	}

	raw, err := os.ReadFile(path)
	if err != nil {
		log.Printf("WARNING: failed to read %s=%q: %v", fileKey, path, err)
		return "", fileKey, false
	}

	value := strings.TrimSpace(string(raw))
	if value == "" {
		log.Printf("WARNING: %s=%q resolved to an empty value", fileKey, path)
		return "", fileKey, false
	}
	return value, fileKey, true
}

// oauthRedirectFromFrontend returns the OAuth redirect URI to register
// with an external provider, preferring the explicit env var (and any
// aliases) when set. If nothing is set, it derives a sensible default
// from the FrontendURL — this prevents the footgun where copying
// `.env.example` produced OAuth callbacks pointing at localhost:5173
// (Vite's dev port) regardless of where the binary was deployed.
func oauthRedirectFromFrontend(primary, alias, frontend, path string) string {
	keys := []string{primary}
	if alias != "" {
		keys = append(keys, alias)
	}
	if v := getEnvWithFallbacks(keys[0], "", keys[1:]...); v != "" {
		return v
	}
	return strings.TrimRight(frontend, "/") + path
}

// ValidateConfiguredSecrets checks the bootstrap secrets as configured, before
// ResolveInstanceSecrets runs. Self-hosted instances may leave them unset
// because they are generated on first start.
func (c *Config) ValidateConfiguredSecrets() error {
	if c.Edition == EditionCloud {
		return validateBootstrapSecrets(c.JWTSecret, c.EncryptionKey)
	}
	return validateSecrets(c.JWTSecret, c.EncryptionKey, true)
}

func validateBootstrapSecrets(jwtSecret, encryptionKey string) error {
	return validateSecrets(jwtSecret, encryptionKey, false)
}

func validateSecrets(jwtSecret, encryptionKey string, allowUnset bool) error {
	for _, secret := range []struct {
		name  string
		value string
	}{
		{name: "OPENPOST_JWT_SECRET", value: jwtSecret},
		{name: "OPENPOST_ENCRYPTION_KEY", value: encryptionKey},
	} {
		if secret.value == "" && allowUnset {
			continue
		}
		if err := secretError(secret.name, secret.value); err != nil {
			return fmt.Errorf("FATAL: %w", err)
		}
	}
	return nil
}

// publicExampleSecrets are values published in OpenPost templates, guides and
// third-party install walkthroughs. Anyone can read them, so an instance that
// uses one has no secret at all.
var publicExampleSecrets = map[string]bool{
	"replace-with-a-random-secret-at-least-32-characters-long": true,
	// mariushosting.com's Synology guide published these two values.
	strings.ToLower("qJpqQkoqvIGMg+54N8mTBGAMkkmzf6RIiX14/ehY9b8="): true,
	strings.ToLower("Zq3+HHO6+8hYt4mFhvO7TYgq1UIaGASgqoj0pouz268="): true,
}

var publicExampleSecretPrefixes = []string{"change-this-", "replace-with-", "your_generated_", "your-generated-"}

func publicExampleSecretReason(value string) string {
	normalized := strings.ToLower(strings.TrimSpace(value))
	if publicExampleSecrets[normalized] {
		return "is a published example value"
	}
	for _, prefix := range publicExampleSecretPrefixes {
		if strings.HasPrefix(normalized, prefix) {
			return "is a published example value"
		}
	}
	return ""
}

// WeakSecretReason says why a secret cannot protect an instance: it is unset,
// a published example value, or shorter than 32 characters. It returns ""
// for an acceptable secret.
func WeakSecretReason(value string) string {
	if value == "" {
		return "is not set"
	}
	if reason := publicExampleSecretReason(value); reason != "" {
		return reason
	}
	if len(value) < minSecretLength {
		return fmt.Sprintf("is shorter than %d characters", minSecretLength)
	}
	return ""
}

func hasWhitespaceOrControl(value string) bool {
	for _, r := range value {
		if r <= 0x20 || r == 0x7f || unicode.IsSpace(r) || unicode.IsControl(r) {
			return true
		}
	}
	return false
}

func (c *Config) validateZernioWebhookSecret() error {
	s := c.ZernioWebhookSecret
	if s == "" {
		return nil
	}
	if hasWhitespaceOrControl(s) || len(s) > 4096 {
		return errors.New("OPENPOST_ZERNIO_WEBHOOK_SECRET must not contain whitespace or control characters and must not exceed 4096 bytes")
	}
	if (c.Zernio.InstanceAPIKey != "" && s == c.Zernio.InstanceAPIKey) || (c.Zernio.APIKey != "" && s == c.Zernio.APIKey) {
		return errors.New("OPENPOST_ZERNIO_WEBHOOK_SECRET must be separate from OPENPOST_ZERNIO_API_KEY and OPENPOST_ZERNIO_INSTANCE_API_KEY")
	}
	if reason := publicExampleSecretReason(s); reason != "" {
		return fmt.Errorf("OPENPOST_ZERNIO_WEBHOOK_SECRET %s", reason)
	}
	if encoded, ok := strings.CutPrefix(s, "whsec_"); ok {
		decoded, err := base64.StdEncoding.DecodeString(encoded)
		if err != nil || len(decoded) < 16 {
			return errors.New("OPENPOST_ZERNIO_WEBHOOK_SECRET with whsec_ prefix must contain valid base64 encoding of at least 16 bytes")
		}
		if reason := publicExampleSecretReason(string(decoded)); reason != "" {
			return fmt.Errorf("OPENPOST_ZERNIO_WEBHOOK_SECRET %s", reason)
		}
		return nil
	}
	if len(s) < 24 {
		return errors.New("OPENPOST_ZERNIO_WEBHOOK_SECRET must be at least 24 bytes")
	}
	return nil
}

func secretError(name, value string) error {
	if reason := WeakSecretReason(value); reason != "" {
		return fmt.Errorf("%s %s", name, reason)
	}
	return nil
}

func (c *Config) validateSecurityRuntime() error {
	if c.UploadURL != "" && c.UploadURL != c.PublicURL {
		parsed, err := url.Parse(c.UploadURL)
		if err != nil || (parsed.Scheme != "https" && parsed.Scheme != "http") || parsed.Host == "" || (parsed.Path != "" && parsed.Path != "/") {
			return fmt.Errorf("OPENPOST_UPLOAD_URL must be an absolute http(s) origin")
		}
	}
	for _, cidr := range c.TrustedProxyCIDRs {
		if _, err := netguard.ParseTrustedProxyPrefix(cidr); err != nil {
			return fmt.Errorf("OPENPOST_TRUSTED_PROXY_CIDRS contains an invalid CIDR")
		}
	}
	if _, err := c.AllowedPrivateNetworks(); err != nil {
		return err
	}
	if c.WorkflowsAIMonthlyCalls < 0 {
		return fmt.Errorf("OPENPOST_WORKFLOWS_AI_MONTHLY_CALL_LIMIT must be >= 0")
	}
	if invalid := c.invalidCloudCORSConfig(); len(invalid) > 0 {
		return fmt.Errorf("%s", strings.Join(invalid, ", "))
	}
	return nil
}

// AllowedPrivateNetworks parses OPENPOST_ALLOWED_PRIVATE_CIDRS for
// netguard.AllowPrivateNetworks.
func (c *Config) AllowedPrivateNetworks() ([]netip.Prefix, error) {
	prefixes := make([]netip.Prefix, 0, len(c.AllowedPrivateCIDRs))
	for _, cidr := range c.AllowedPrivateCIDRs {
		prefix, err := netguard.ParsePrivateNetworkPrefix(cidr)
		if err != nil {
			return nil, fmt.Errorf("OPENPOST_ALLOWED_PRIVATE_CIDRS contains an invalid CIDR")
		}
		prefixes = append(prefixes, prefix)
	}
	return prefixes, nil
}

// ClientReviewsEnabled is a rollout gate, not a permission. Enable only after
// every web and worker process enforces publication reviews. Existing reviews
// remain enforced even when admission is disabled.
func ClientReviewsEnabled() bool {
	return getEnvBoolWithAliases(false, "OPENPOST_CLIENT_REVIEWS_ENABLED")
}

func (c *Config) validateFounderChat() error {
	if c.FounderDiscordBotToken == "" && c.FounderDiscordChannelID == "" && c.FounderDiscordUserID == "" {
		return nil
	}
	validID := func(id string) bool {
		n, err := strconv.ParseUint(id, 10, 64)
		return err == nil && n > 0 && id[0] != '0'
	}
	if c.Edition != EditionCloud || c.FounderDiscordBotToken == "" || !validID(c.FounderDiscordChannelID) || !validID(c.FounderDiscordUserID) {
		return errors.New("founder chat requires Hosted, OPENPOST_FOUNDER_DISCORD_BOT_TOKEN and numeric OPENPOST_FOUNDER_DISCORD_CHANNEL_ID and OPENPOST_FOUNDER_DISCORD_USER_ID")
	}
	return nil
}

func (c *Config) validateOwnerConsole() error {
	if c.OwnerPostHogSecret != "" && (len(c.OwnerPostHogSecret) < 32 || c.OwnerUserID == "") {
		return errors.New("owner PostHog webhook needs an owner ID and a secret of at least 32 bytes")
	}
	if c.OwnerUserID != "" && c.Edition != EditionCloud {
		return errors.New("OPENPOST_OWNER_USER_ID requires Cloud")
	}
	return nil
}
