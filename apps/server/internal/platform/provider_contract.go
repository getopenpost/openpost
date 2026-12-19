package platform

import (
	"fmt"
	"slices"
	"strings"
)

const (
	ConnectionModeAppPassword    = "app_password"
	ConnectionModeSSHSignature   = "ssh_signature"
	ConnectionModeBot            = "bot"
	ConnectionModeOAuth          = "oauth"
	ConnectionModeInstagramLogin = "instagram_login"
	ConnectionModeOAuthOOB       = "oauth_oob"
	ConnectionModeWebhook        = "webhook"
)

// ProviderAppContract defines the instance-owned application fields required
// before a provider configuration may enter the runtime registry. Secret
// values are validated here but must never be copied into workspace grants or
// API responses.
type ProviderAppContract struct {
	Provider       string
	ConnectionMode string
	// RequiredFields lists fields that must be set. "a|b" is satisfied by
	// either field.
	RequiredFields []string
	AdapterBacked  bool
	BuiltIn        bool
}

var providerAppContracts = map[string]ProviderAppContract{
	providerSlack + ":" + ConnectionModeBot:                {Provider: providerSlack, ConnectionMode: ConnectionModeBot, AdapterBacked: true, BuiltIn: true},
	providerBluesky + ":" + ConnectionModeAppPassword:      {Provider: providerBluesky, ConnectionMode: ConnectionModeAppPassword, AdapterBacked: true, BuiltIn: true},
	providerDevNull + ":" + ConnectionModeSSHSignature:     {Provider: providerDevNull, ConnectionMode: ConnectionModeSSHSignature, AdapterBacked: true, BuiltIn: true},
	providerDiscord + ":" + ConnectionModeWebhook:          {Provider: providerDiscord, ConnectionMode: ConnectionModeWebhook, AdapterBacked: true, BuiltIn: true},
	providerDiscord + ":" + ConnectionModeBot:              {Provider: providerDiscord, ConnectionMode: ConnectionModeBot, RequiredFields: []string{"client_id", "client_secret", "bot_token", "redirect_uri"}, AdapterBacked: true},
	providerSnapchat + ":" + ConnectionModeOAuth:           {Provider: providerSnapchat, ConnectionMode: ConnectionModeOAuth, RequiredFields: []string{"client_id", "client_secret", "redirect_uri"}, AdapterBacked: true},
	providerPinterest + ":" + ConnectionModeOAuth:          {Provider: providerPinterest, ConnectionMode: ConnectionModeOAuth, RequiredFields: []string{"client_id", "client_secret", "redirect_uri"}, AdapterBacked: true},
	providerTelegram + ":" + ConnectionModeBot:             {Provider: providerTelegram, ConnectionMode: ConnectionModeBot, RequiredFields: []string{"bot_token", "bot_username", "webhook_secret"}},
	providerX + ":" + ConnectionModeOAuth:                  {Provider: providerX, ConnectionMode: ConnectionModeOAuth, RequiredFields: []string{"client_id|oauth2_client_id"}, AdapterBacked: true},
	providerMastodon + ":" + ConnectionModeOAuthOOB:        {Provider: providerMastodon, ConnectionMode: ConnectionModeOAuthOOB, RequiredFields: []string{"client_id", "client_secret", "instance_url"}, AdapterBacked: true},
	providerPixelfed + ":" + ConnectionModeOAuthOOB:        {Provider: providerPixelfed, ConnectionMode: ConnectionModeOAuthOOB, RequiredFields: []string{"client_id", "client_secret", "instance_url"}, AdapterBacked: true},
	providerPeerTube + ":" + ConnectionModeAppPassword:     {Provider: providerPeerTube, ConnectionMode: ConnectionModeAppPassword, AdapterBacked: true, BuiltIn: true},
	providerLemmy + ":" + ConnectionModeAppPassword:        {Provider: providerLemmy, ConnectionMode: ConnectionModeAppPassword, AdapterBacked: true, BuiltIn: true},
	providerPieFed + ":" + ConnectionModeAppPassword:       {Provider: providerPieFed, ConnectionMode: ConnectionModeAppPassword, AdapterBacked: true, BuiltIn: true},
	providerFacebook + ":" + ConnectionModeOAuth:           {Provider: providerFacebook, ConnectionMode: ConnectionModeOAuth, RequiredFields: []string{"client_id"}, AdapterBacked: true},
	providerGoogleBusiness + ":" + ConnectionModeOAuth:     {Provider: providerGoogleBusiness, ConnectionMode: ConnectionModeOAuth, RequiredFields: []string{"client_id"}, AdapterBacked: true},
	providerInstagram + ":" + ConnectionModeOAuth:          {Provider: providerInstagram, ConnectionMode: ConnectionModeOAuth, RequiredFields: []string{"client_id"}, AdapterBacked: true},
	providerInstagram + ":" + ConnectionModeInstagramLogin: {Provider: providerInstagram, ConnectionMode: ConnectionModeInstagramLogin, RequiredFields: []string{"client_id", "client_secret", "redirect_uri"}, AdapterBacked: true},
	providerLinkedIn + ":" + ConnectionModeOAuth:           {Provider: providerLinkedIn, ConnectionMode: ConnectionModeOAuth, RequiredFields: []string{"client_id"}, AdapterBacked: true},
	providerThreads + ":" + ConnectionModeOAuth:            {Provider: providerThreads, ConnectionMode: ConnectionModeOAuth, RequiredFields: []string{"client_id"}, AdapterBacked: true},
	providerTikTok + ":" + ConnectionModeOAuth:             {Provider: providerTikTok, ConnectionMode: ConnectionModeOAuth, RequiredFields: []string{"client_id"}, AdapterBacked: true},
	providerYouTube + ":" + ConnectionModeOAuth:            {Provider: providerYouTube, ConnectionMode: ConnectionModeOAuth, RequiredFields: []string{"client_id"}, AdapterBacked: true},
}

func ApplicationContract(provider, connectionMode string) (ProviderAppContract, bool) {
	provider = strings.ToLower(strings.TrimSpace(provider))
	connectionMode = normalizeConnectionMode(provider, connectionMode, AppConfig{})
	contract, ok := providerAppContracts[provider+":"+connectionMode]
	return contract, ok
}

// IsManagedProviderApp reports whether (provider, connectionMode) may be stored
// as an instance-owned provider app row.
func IsManagedProviderApp(provider, connectionMode string) bool {
	contract, ok := ApplicationContract(provider, connectionMode)
	if !ok {
		return false
	}
	// Snapchat approval belongs to the operator's app configuration.
	if contract.Provider == providerSnapchat {
		return false
	}
	return !contract.BuiltIn || IsInstanceScopedProvider(contract.Provider)
}

func ValidateAppConfig(app AppConfig) error {
	app = NormalizeAppConfig(app)
	contract, ok := ApplicationContract(app.Provider, app.ConnectionMode)
	if !ok {
		return fmt.Errorf("unsupported provider app: %s (%s)", app.Provider, app.ConnectionMode)
	}
	if app.Provider == providerSnapchat && !app.SnapchatPublicProfileApproved {
		return fmt.Errorf("snapchat requires an allowlisted Public Profile API app")
	}
	values := map[string]string{
		"client_id":        app.ClientID,
		"client_secret":    app.ClientSecret,
		"redirect_uri":     app.RedirectURI,
		"instance_url":     app.InstanceURL,
		"bot_token":        app.BotToken,
		"bot_username":     app.BotUsername,
		"webhook_secret":   app.WebhookSecret,
		"oauth2_client_id": app.OAuth2ClientID,
	}
	missing := make([]string, 0, len(contract.RequiredFields))
	for _, required := range contract.RequiredFields {
		alternatives := strings.Split(required, "|")
		if !slices.ContainsFunc(alternatives, func(field string) bool { return strings.TrimSpace(values[field]) != "" }) {
			missing = append(missing, strings.Join(alternatives, " or "))
		}
	}
	if len(missing) > 0 {
		return fmt.Errorf("%s provider app requires %s", app.Provider, strings.Join(missing, ", "))
	}
	return nil
}

func IsBuiltInAppConfig(app AppConfig) bool {
	app = NormalizeAppConfig(app)
	contract, ok := ApplicationContract(app.Provider, app.ConnectionMode)
	return ok && contract.BuiltIn
}

func normalizeConnectionMode(provider, connectionMode string, app AppConfig) string {
	mode := strings.ToLower(strings.TrimSpace(connectionMode))
	if mode != "" {
		return mode
	}
	switch provider {
	case providerBluesky:
		return ConnectionModeAppPassword
	case providerDevNull:
		return ConnectionModeSSHSignature
	case providerDiscord:
		if strings.TrimSpace(app.ClientID) != "" || strings.TrimSpace(app.ClientSecret) != "" || strings.TrimSpace(app.BotToken) != "" {
			return ConnectionModeBot
		}
		return ConnectionModeWebhook
	case providerTelegram, providerSlack:
		return ConnectionModeBot
	case providerMastodon, providerPixelfed:
		return ConnectionModeOAuthOOB
	case providerPeerTube, providerLemmy, providerPieFed:
		return ConnectionModeAppPassword
	default:
		return ConnectionModeOAuth
	}
}
