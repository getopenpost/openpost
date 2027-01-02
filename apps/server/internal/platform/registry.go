package platform

import (
	"fmt"
	"strings"

	"github.com/openpost/backend/internal/settingx"
)

// AppConfig describes one configured provider application. Self-hosted installs
// usually populate these from legacy env vars; hosted deployments can build the
// same registry from structured config.
type AppConfig struct {
	Provider       string `json:"provider"`
	ConnectionMode string `json:"connection_mode,omitempty"`
	Name           string `json:"name,omitempty"`
	ClientID       string `json:"client_id,omitempty"`
	ClientSecret   string `json:"client_secret,omitempty"`
	RedirectURI    string `json:"redirect_uri,omitempty"`
	ConfigID       string `json:"config_id,omitempty"`
	InstanceURL    string `json:"instance_url,omitempty"`
	BotToken       string `json:"bot_token,omitempty"`
	BotUsername    string `json:"bot_username,omitempty"`
	WebhookSecret  string `json:"webhook_secret,omitempty"`
	// Only self-hosted operators can attest to Snap's app allowlisting.
	SnapchatPublicProfileApproved bool `json:"snapchat_public_profile_approved,omitempty"`
	// OAuth2ClientID and OAuth2ClientSecret are the OAuth 2.0 client of the
	// same X app whose OAuth 1.0a consumer key is ClientID. X only.
	OAuth2ClientID     string `json:"oauth2_client_id,omitempty"`
	OAuth2ClientSecret string `json:"oauth2_client_secret,omitempty"`
}

type RegistryOptions struct {
	LinkedInAuthMode              string
	DisableLinkedInThreadReplies  bool
	EnableLinkedInOrganizations   bool
	EnableLinkedInMemberReads     bool
	EnableLinkedInMemberAnalytics bool
	DisableFacebookInsights       bool
	DisableTikTokDisplayAPI       bool
	DisableTikTokDirectPost       bool
	DisableTikTokInboxUpload      bool
	// XCreditUsed hears that X answers nobody on this server any more, because
	// the API credit of its app is used up.
	XCreditUsed func()
}

type RegistryEntry struct {
	Key            string
	Provider       string
	ConnectionMode string
	Name           string
	InstanceURL    string
	Adapter        Adapter
}

type appBuilder func(AppConfig, RegistryOptions) (Adapter, error)

var appBuilders = map[string]appBuilder{
	providerX: func(app AppConfig, opts RegistryOptions) (Adapter, error) {
		if strings.TrimSpace(app.ClientID) == "" && strings.TrimSpace(app.OAuth2ClientID) == "" {
			return nil, fmt.Errorf("x provider app requires client_id or oauth2_client_id")
		}
		adapter := NewXAdapter(app.ClientID, app.ClientSecret, app.RedirectURI)
		adapter.SetOAuth2Client(app.OAuth2ClientID, app.OAuth2ClientSecret)
		adapter.creditUsed = opts.XCreditUsed
		return adapter, nil
	},
	providerMastodon: func(app AppConfig, _ RegistryOptions) (Adapter, error) {
		if strings.TrimSpace(app.ClientID) == "" || strings.TrimSpace(app.ClientSecret) == "" || strings.TrimSpace(app.InstanceURL) == "" {
			return nil, fmt.Errorf("mastodon provider app requires client_id, client_secret, and instance_url")
		}
		return NewMastodonAdapter(app.ClientID, app.ClientSecret, app.RedirectURI, app.InstanceURL), nil
	},
	providerLemmy: func(app AppConfig, _ RegistryOptions) (Adapter, error) {
		// An empty instance URL builds the template adapter used for
		// credential connects. Publishing resolves the server from the account.
		return NewLemmyAdapter(app.InstanceURL), nil
	},
	providerPieFed: func(app AppConfig, _ RegistryOptions) (Adapter, error) {
		return NewPieFedAdapter(app.InstanceURL), nil
	},
	providerPeerTube: func(app AppConfig, _ RegistryOptions) (Adapter, error) {
		return NewPeerTubeAdapter(app.InstanceURL), nil
	},
	providerPixelfed: func(app AppConfig, _ RegistryOptions) (Adapter, error) {
		if strings.TrimSpace(app.ClientID) == "" || strings.TrimSpace(app.ClientSecret) == "" || strings.TrimSpace(app.InstanceURL) == "" {
			return nil, fmt.Errorf("pixelfed provider app requires client_id, client_secret, and instance_url")
		}
		return NewPixelfedAdapter(app.ClientID, app.ClientSecret, app.RedirectURI, app.InstanceURL), nil
	},
	providerSlack: func(_ AppConfig, _ RegistryOptions) (Adapter, error) { return &SlackAdapter{}, nil },
	providerBluesky: func(_ AppConfig, _ RegistryOptions) (Adapter, error) {
		return NewBlueskyAdapter(""), nil
	},
	providerDevNull: func(_ AppConfig, _ RegistryOptions) (Adapter, error) {
		return NewDevNullAdapter(""), nil
	},
	providerDiscord: func(app AppConfig, _ RegistryOptions) (Adapter, error) {
		if app.ConnectionMode == ConnectionModeBot {
			return NewDiscordBotAdapter(app.ClientID, app.ClientSecret, app.BotToken, app.RedirectURI), nil
		}
		return NewDiscordAdapter(), nil
	},
	providerSnapchat: func(app AppConfig, _ RegistryOptions) (Adapter, error) {
		return &snapchatAdapter{clientID: app.ClientID, clientSecret: app.ClientSecret, redirectURI: app.RedirectURI}, nil
	},
	providerPinterest: func(app AppConfig, _ RegistryOptions) (Adapter, error) {
		if strings.TrimSpace(app.ClientID) == "" || strings.TrimSpace(app.ClientSecret) == "" || strings.TrimSpace(app.RedirectURI) == "" {
			return nil, fmt.Errorf("pinterest provider app requires client_id, client_secret, and redirect_uri")
		}
		return NewPinterestAdapter(app.ClientID, app.ClientSecret, app.RedirectURI), nil
	},
	providerFacebook: func(app AppConfig, opts RegistryOptions) (Adapter, error) {
		if strings.TrimSpace(app.ClientID) == "" {
			return nil, fmt.Errorf("facebook provider app requires client_id")
		}
		adapter := NewFacebookAdapter(app.ClientID, app.ClientSecret, app.RedirectURI)
		adapter.disableInsights = opts.DisableFacebookInsights
		return adapter, nil
	},
	providerGoogleBusiness: func(app AppConfig, _ RegistryOptions) (Adapter, error) {
		if strings.TrimSpace(app.ClientID) == "" {
			return nil, fmt.Errorf("googlebusiness provider app requires client_id")
		}
		return NewGoogleBusinessAdapter(app.ClientID, app.ClientSecret, app.RedirectURI), nil
	},
	providerInstagram: func(app AppConfig, _ RegistryOptions) (Adapter, error) {
		if strings.TrimSpace(app.ClientID) == "" {
			return nil, fmt.Errorf("instagram provider app requires client_id")
		}
		if app.ConnectionMode == ConnectionModeInstagramLogin {
			return NewInstagramLoginAdapter(app.ClientID, app.ClientSecret, app.RedirectURI), nil
		}
		adapter := NewInstagramAdapter(app.ClientID, app.ClientSecret, app.RedirectURI)
		adapter.configID = app.ConfigID
		return adapter, nil
	},
	providerLinkedIn: func(app AppConfig, opts RegistryOptions) (Adapter, error) {
		if strings.TrimSpace(app.ClientID) == "" {
			return nil, fmt.Errorf("linkedin provider app requires client_id")
		}
		if opts.LinkedInAuthMode != "" && opts.LinkedInAuthMode != "openid" && opts.LinkedInAuthMode != "community_management" {
			return nil, fmt.Errorf("unsupported linkedin auth mode %q", opts.LinkedInAuthMode)
		}
		adapter := NewLinkedInAdapter(app.ClientID, app.ClientSecret, app.RedirectURI, opts.DisableLinkedInThreadReplies, opts.EnableLinkedInOrganizations)
		adapter.authMode = opts.LinkedInAuthMode
		adapter.enableMemberReads = opts.EnableLinkedInMemberReads
		adapter.enableMemberAnalytics = opts.EnableLinkedInMemberAnalytics
		return adapter, nil
	},
	providerThreads: func(app AppConfig, _ RegistryOptions) (Adapter, error) {
		if strings.TrimSpace(app.ClientID) == "" {
			return nil, fmt.Errorf("threads provider app requires client_id")
		}
		return NewThreadsAdapter(app.ClientID, app.ClientSecret, app.RedirectURI), nil
	},
	providerTikTok: func(app AppConfig, opts RegistryOptions) (Adapter, error) {
		if strings.TrimSpace(app.ClientID) == "" {
			return nil, fmt.Errorf("tiktok provider app requires client_id")
		}
		capabilities := TikTokDefaultScopeCapabilities()
		if opts.DisableTikTokDisplayAPI {
			capabilities = capabilities.WithoutDisplayAPI()
		}
		if opts.DisableTikTokDirectPost && opts.DisableTikTokInboxUpload {
			return nil, fmt.Errorf("tiktok provider app needs Direct Post or inbox upload enabled")
		}
		capabilities.DirectPost = !opts.DisableTikTokDirectPost
		capabilities.InboxUpload = !opts.DisableTikTokInboxUpload
		return NewTikTokAdapterWithCapabilities(app.ClientID, app.ClientSecret, app.RedirectURI, capabilities), nil
	},
	providerYouTube: func(app AppConfig, _ RegistryOptions) (Adapter, error) {
		if strings.TrimSpace(app.ClientID) == "" {
			return nil, fmt.Errorf("youtube provider app requires client_id")
		}
		return NewYouTubeAdapter(app.ClientID, app.ClientSecret, app.RedirectURI), nil
	},
}

// NewInstanceAdapter builds a stateless instance-bound adapter for
// credential-connected providers. OAuth providers need stored client
// material and cannot use this path.
func NewInstanceAdapter(provider, instanceURL string) (Adapter, bool) {
	instanceURL = strings.TrimRight(strings.TrimSpace(instanceURL), "/")
	if instanceURL == "" {
		return nil, false
	}
	switch strings.ToLower(strings.TrimSpace(provider)) {
	case providerPeerTube:
		return NewPeerTubeAdapter(instanceURL), true
	case providerLemmy:
		return NewLemmyAdapter(instanceURL), true
	case providerPieFed:
		return NewPieFedAdapter(instanceURL), true
	default:
		return nil, false
	}
}

func BuildAdapterRegistry(apps []AppConfig, opts RegistryOptions) (map[string]Adapter, []RegistryEntry, error) {
	adapters := make(map[string]Adapter)
	entries := make([]RegistryEntry, 0, len(apps))

	for _, app := range apps {
		app = NormalizeAppConfig(app)
		if err := ValidateAppConfig(app); err != nil {
			return nil, nil, err
		}
		contract, _ := ApplicationContract(app.Provider, app.ConnectionMode)
		if !contract.AdapterBacked {
			continue
		}
		builder, ok := appBuilders[app.Provider]
		if !ok {
			return nil, nil, fmt.Errorf("provider adapter is not registered: %s (%s)", app.Provider, app.ConnectionMode)
		}

		adapter, err := builder(app, opts)
		if err != nil {
			return nil, nil, err
		}

		for _, key := range adapterKeys(app) {
			adapters[key] = adapter
			entries = append(entries, RegistryEntry{
				Key:            key,
				Provider:       app.Provider,
				ConnectionMode: app.ConnectionMode,
				Name:           app.Name,
				InstanceURL:    app.InstanceURL,
				Adapter:        adapter,
			})
		}
	}

	return adapters, entries, nil
}

func MergeAppConfigs(base []AppConfig, overrides ...AppConfig) []AppConfig {
	merged := make([]AppConfig, 0, len(base)+len(overrides))
	indexByKey := make(map[string]int, len(base)+len(overrides))

	for _, app := range base {
		app = NormalizeAppConfig(app)
		key := AppConfigMergeKey(app)
		indexByKey[key] = len(merged)
		merged = append(merged, app)
	}
	for _, app := range overrides {
		app = NormalizeAppConfig(app)
		key := AppConfigMergeKey(app)
		if i, ok := indexByKey[key]; ok {
			merged[i] = app
			continue
		}
		indexByKey[key] = len(merged)
		merged = append(merged, app)
	}
	return merged
}

func AppConfigMergeKey(app AppConfig) string {
	app = NormalizeAppConfig(app)
	if app.Provider == providerInstagram && app.ConnectionMode == ConnectionModeInstagramLogin {
		return app.Provider + ":" + app.ConnectionMode
	}
	if app.Provider == providerMastodon || app.Provider == providerPixelfed {
		return app.Provider + ":" + CanonicalServerURL(app.InstanceURL)
	}
	if app.Provider == providerDiscord && app.ConnectionMode == ConnectionModeBot {
		return app.Provider + ":" + app.ConnectionMode
	}
	return app.Provider
}

// AccountProviderKey selects a mode-specific adapter without exposing
// credentials. Discord accounts created before connection_type was introduced
// continue to resolve to the canonical incoming-webhook adapter.
func AccountProviderKey(provider, instanceURL, capabilityStateJSON string) string {
	provider = strings.ToLower(strings.TrimSpace(provider))
	if provider == providerInstagram {
		state := settingx.ReadPersistedStrings(capabilityStateJSON, provider+" account capability state")
		if state["connection_type"] == ConnectionModeInstagramLogin {
			return provider + ":" + ConnectionModeInstagramLogin
		}
	}
	if provider == providerMastodon || provider == providerPixelfed {
		return provider + ":" + CanonicalServerURL(instanceURL)
	}
	if provider == providerPeerTube || provider == providerLemmy || provider == providerPieFed {
		if instance := CanonicalServerURL(instanceURL); instance != "" {
			return provider + ":" + instance
		}
		return provider
	}
	if provider == providerBluesky {
		if instance := CanonicalBlueskyPDSURL(instanceURL); instance != "" && instance != BlueskyDefaultPDSURL {
			return providerBluesky + ":" + instance
		}
		return providerBluesky
	}
	if provider == providerDiscord {
		state := settingx.ReadPersistedStrings(capabilityStateJSON, provider+" account capability state")
		if state["connection_type"] == ConnectionModeBot {
			return providerDiscord + ":" + ConnectionModeBot
		}
		if state["connection_type"] == ConnectionModeWebhook {
			return providerDiscord + ":" + ConnectionModeWebhook
		}
	}
	return provider
}

func NormalizeAppConfig(app AppConfig) AppConfig {
	app.Provider = strings.ToLower(strings.TrimSpace(app.Provider))
	app.ConnectionMode = normalizeConnectionMode(app.Provider, app.ConnectionMode, app)
	app.Name = strings.TrimSpace(app.Name)
	app.ClientID = strings.TrimSpace(app.ClientID)
	app.ClientSecret = strings.TrimSpace(app.ClientSecret)
	app.RedirectURI = strings.TrimSpace(app.RedirectURI)
	app.ConfigID = strings.TrimSpace(app.ConfigID)
	app.InstanceURL = strings.TrimRight(strings.TrimSpace(app.InstanceURL), "/")
	app.BotToken = strings.TrimSpace(app.BotToken)
	app.BotUsername = strings.TrimPrefix(strings.TrimSpace(app.BotUsername), "@")
	app.WebhookSecret = strings.TrimSpace(app.WebhookSecret)
	app.OAuth2ClientID = strings.TrimSpace(app.OAuth2ClientID)
	app.OAuth2ClientSecret = strings.TrimSpace(app.OAuth2ClientSecret)
	return app
}

func adapterKeys(app AppConfig) []string {
	if app.Provider == providerInstagram && app.ConnectionMode == ConnectionModeInstagramLogin {
		return []string{AppConfigMergeKey(app)}
	}
	if app.Provider == providerDiscord {
		if app.ConnectionMode == ConnectionModeBot {
			return []string{providerDiscord + ":" + ConnectionModeBot}
		}
		return []string{providerDiscord, providerDiscord + ":" + ConnectionModeWebhook}
	}
	if app.Provider != providerMastodon && app.Provider != providerPixelfed {
		return []string{app.Provider}
	}

	keys := []string{}
	if app.InstanceURL != "" {
		keys = append(keys, AccountProviderKey(app.Provider, app.InstanceURL, ""))
	}
	if app.Name != "" {
		keys = append(keys, AccountProviderKey(app.Provider, app.Name, ""))
	}
	return keys
}
