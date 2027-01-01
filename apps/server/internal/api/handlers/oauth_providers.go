package handlers

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"strings"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/config"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/publishingconnections"
	"github.com/openpost/backend/internal/services/workspaceaccess"
)

func (h *OAuthHandler) getProvider(provider, serverName string) (platform.Adapter, error) {
	if isCompatOAuthProvider(provider) {
		if serverName == "" {
			return nil, fmt.Errorf("server_name required for %s", provider)
		}
		// A server is named by its configured name or its address.
		adapter, ok := h.provider(platform.AccountProviderKey(provider, serverName, ""))
		if !ok && !strings.Contains(serverName, "://") {
			adapter, ok = h.provider(platform.AccountProviderKey(provider, "https://"+serverName, ""))
		}
		if !ok {
			return nil, fmt.Errorf("unknown %s server: %s", provider, serverName)
		}
		return adapter, nil
	}

	key := provider
	if provider == "instagram" && serverName == "instagram_login" {
		key = "instagram:instagram_login"
	}
	if provider == "discord" {
		key = "discord:bot"
	}
	adapter, ok := h.provider(key)
	if !ok {
		return nil, fmt.Errorf("unsupported platform: %s", provider)
	}
	return adapter, nil
}

func (h *OAuthHandler) getCompatProvider(ctx context.Context, provider, serverName, instanceURL string) (platform.Adapter, string, error) {
	raw := strings.TrimSpace(instanceURL)
	if raw == "" {
		raw = serverName
	}
	// Operator names are login aliases only. Once resolved, use the same
	// server and block check as a worker handling this account.
	configured, err := h.getProvider(provider, raw)
	if err == nil {
		server := mastodonInstanceURL(configured)
		if !h.providers.DynamicRegistration() {
			return configured, server, nil
		}
		if adapter := h.providers.ForAccount(ctx, h.db, models.SocialAccount{Platform: provider, InstanceURL: server}); adapter != nil {
			return adapter, server, nil
		}
		return nil, "", fmt.Errorf("%s instance app is unavailable", provider)
	}
	if instanceURL == "" && !strings.Contains(serverName, "://") {
		// Earlier versions listed registered servers by hostname.
		server := providerreadiness.CanonicalInstanceURL(provider, serverName)
		if adapter := h.providers.ForAccount(ctx, h.db, models.SocialAccount{Platform: provider, InstanceURL: server}); adapter != nil {
			return adapter, server, nil
		}
		return nil, "", err
	}
	return h.providers.ConnectInstance(ctx, provider, raw)
}

// fediverseCapabilityState records the detected server software alongside a
// connected Fediverse account so the account picker can name the software
// the user actually uses. Detection is connect-time only and never gates
// publishing, which always validates against advertised configuration.
func (h *OAuthHandler) fediverseCapabilityState(ctx context.Context, platformName, instanceURL string, profile *platform.UserProfile) map[string]string {
	state := map[string]string{}
	if profile != nil {
		for key, value := range profile.CapabilityState {
			state[key] = value
		}
	}
	if platformName != mastodonProvider && platformName != pixelfedProvider {
		return state
	}
	if strings.TrimSpace(state["fediverse_software"]) != "" || strings.TrimSpace(instanceURL) == "" {
		return state
	}
	if software := platform.DetectFediverseSoftware(ctx, instanceURL); software != platform.FediverseSoftwareUnknown {
		state["fediverse_software"] = string(software)
	}
	return state
}

func (h *OAuthHandler) RegisterPublishingConnections(api huma.API, key config.ZernioKey) {
	h.zernio = key
	h.RegisterZernio(api)
	h.RegisterSlack(api)
}

func (h *OAuthHandler) ListProviders(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "list-account-providers",
		Method:      http.MethodGet,
		Path:        "/accounts/providers",
		Summary:     "List configured account providers",
		Tags:        []string{tagAccounts},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
	}, func(ctx context.Context, input *ListProvidersInput) (*ListProvidersOutput, error) {
		readiness := h.readiness.RequestScoped()
		infos := applyProviderAvailabilityReadiness(
			ctx,
			readiness,
			providerAvailability(h.providers.Catalog(), h.providers.DynamicRegistration()),
		)
		if input.WorkspaceID != "" {
			if err := requireWorkspaceLevel(ctx, h.db, input.WorkspaceID, middleware.GetUserID(ctx), workspaceaccess.LevelRead); err != nil {
				return nil, err
			}
			var err error
			infos, err = h.withPublishingConnections(ctx, readiness, input.WorkspaceID, infos)
			if err != nil {
				return nil, huma.Error500InternalServerError("failed to read publishing connections")
			}
			infos = append(infos, h.connectorProviderAvailability(input.WorkspaceID)...)
		}
		return &ListProvidersOutput{Body: infos}, nil
	})
}

func applyProviderAvailabilityReadiness(
	ctx context.Context,
	readiness *providerreadiness.Service,
	infos []ProviderInfo,
) []ProviderInfo {
	if readiness == nil {
		for index := range infos {
			infos[index].Readiness = providerreadiness.UnavailableDecision(providerreadiness.OperationConnect)
			infos[index].Configured = false
			if infos[index].Platform == "discord" {
				infos[index].ConnectionReadiness = map[string]providerreadiness.Decision{
					platform.ConnectionModeWebhook: providerreadiness.UnavailableDecision(providerreadiness.OperationConnect),
					platform.ConnectionModeBot:     providerreadiness.UnavailableDecision(providerreadiness.OperationConnect),
				}
			}
			if infos[index].Status != providerStatusPlanned {
				infos[index].Status = string(providerreadiness.EffectiveStateDegraded)
			}
		}
		return infos
	}
	for index := range infos {
		if infos[index].Status == providerStatusPlanned {
			infos[index].Readiness = providerreadiness.UnavailableDecision(providerreadiness.OperationConnect)
			infos[index].Configured = false
			continue
		}
		decision := readiness.DecideConnection(
			ctx,
			infos[index].Platform,
			infos[index].InstanceURL,
			providerreadiness.ExecutionIntentProduction,
		)
		if infos[index].Platform == "discord" {
			webhookDecision := decision
			botDecision := readiness.DecideConnection(ctx, "discord", platform.ConnectionModeBot, providerreadiness.ExecutionIntentProduction)
			infos[index].ConnectionReadiness = map[string]providerreadiness.Decision{
				platform.ConnectionModeWebhook: webhookDecision,
				platform.ConnectionModeBot:     botDecision,
			}
			infos[index].ConfiguredConnectionModes = nil
			if webhookDecision.Connectable {
				infos[index].ConfiguredConnectionModes = append(infos[index].ConfiguredConnectionModes, platform.ConnectionModeWebhook)
			}
			if botDecision.Connectable {
				infos[index].ConfiguredConnectionModes = append(infos[index].ConfiguredConnectionModes, platform.ConnectionModeBot)
			}
		}
		if infos[index].Platform == "instagram" {
			direct := readiness.DecideConnection(ctx, "instagram", platform.ConnectionModeInstagramLogin, providerreadiness.ExecutionIntentProduction)
			infos[index].ConnectionReadiness = map[string]providerreadiness.Decision{
				platform.ConnectionModeOAuth: decision, platform.ConnectionModeInstagramLogin: direct,
			}
			infos[index].ConfiguredConnectionModes = nil
			if decision.Connectable {
				infos[index].ConfiguredConnectionModes = append(infos[index].ConfiguredConnectionModes, platform.ConnectionModeOAuth)
			}
			if direct.Connectable {
				infos[index].ConfiguredConnectionModes = append(infos[index].ConfiguredConnectionModes, platform.ConnectionModeInstagramLogin)
				if !decision.Connectable {
					decision = direct
				}
			}
		}
		infos[index].Readiness = decision
		infos[index].Configured = decision.Connectable
		infos[index].Status = string(decision.State)
		if decision.Connectable {
			infos[index].Status = providerStatusAvailable
		}
	}
	return infos
}

func providerAvailability(providers map[string]platform.Adapter, dynamicMastodonConfigured bool) []ProviderInfo {
	infos := make([]ProviderInfo, 0, len(providerCatalog))
	for _, item := range providerCatalog {
		if item.Platform == capabilities.ProviderSnapchat && providers[item.Platform] == nil {
			continue
		}
		if isCompatOAuthProvider(item.Platform) {
			compatProviders := compatProviderAvailability(providers, item.Platform, dynamicMastodonConfigured)
			infos = append(infos, compatProviders...)
			continue
		}
		item = providerInfoWithStatus(providers, item)
		infos = append(infos, item)
	}
	return infos
}

func providerInfoWithStatus(providers map[string]platform.Adapter, item ProviderInfo) ProviderInfo {
	if item.Status == providerStatusPlanned {
		item.Configured = false
		return item
	}
	item.Configured = providers[item.Platform] != nil
	if item.Platform == "instagram" {
		if item.Configured {
			item.ConfiguredConnectionModes = append(item.ConfiguredConnectionModes, platform.ConnectionModeOAuth)
		}
		if providers["instagram:"+platform.ConnectionModeInstagramLogin] != nil {
			item.Configured = true
			item.ConfiguredConnectionModes = append(item.ConfiguredConnectionModes, platform.ConnectionModeInstagramLogin)
		}
	}
	if item.Platform == "discord" {
		if providers["discord:"+platform.ConnectionModeWebhook] != nil || providers["discord"] != nil {
			item.ConfiguredConnectionModes = append(item.ConfiguredConnectionModes, platform.ConnectionModeWebhook)
		}
		if providers["discord:"+platform.ConnectionModeBot] != nil {
			item.ConfiguredConnectionModes = append(item.ConfiguredConnectionModes, platform.ConnectionModeBot)
		}
	}
	if item.Configured {
		item.Status = providerStatusAvailable
	} else {
		item.Status = providerStatusNeedsConfiguration
	}
	return item
}

func compatProviderDisplayName(provider string) string {
	if provider == pixelfedProvider {
		return capabilities.ProviderDisplayName(pixelfedProvider)
	}
	return capabilities.ProviderDisplayName(capabilities.ProviderMastodon)
}

func compatProviderAvailability(providers map[string]platform.Adapter, provider string, dynamicMastodonConfigured bool) []ProviderInfo {
	displayName := compatProviderDisplayName(provider)
	servers := configuredCompatServers(providers, provider)
	if len(servers) == 0 {
		if dynamicMastodonConfigured {
			return []ProviderInfo{dynamicCompatInfo(provider)}
		}
		return []ProviderInfo{{
			Platform:    provider,
			DisplayName: displayName,
			AuthMode:    "oauth_oob",
			Configured:  false,
			Status:      providerStatusNeedsConfiguration,
			Description: "Configure " + displayName + " servers or dynamic instance registration before connecting.",
		}}
	}

	infos := make([]ProviderInfo, 0, len(servers)+1)
	if dynamicMastodonConfigured {
		infos = append(infos, dynamicCompatInfo(provider))
	}
	for _, server := range servers {
		infos = append(infos, ProviderInfo{
			Platform:     provider,
			DisplayName:  displayName,
			AuthMode:     "oauth_oob",
			Configured:   true,
			Status:       providerStatusAvailable,
			Description:  "Connect this configured " + displayName + " instance.",
			Capabilities: coreProviderCapabilities,
			Name:         server.Name,
			InstanceURL:  server.InstanceURL,
		})
	}
	return infos
}

func dynamicCompatInfo(provider string) ProviderInfo {
	displayName := compatProviderDisplayName(provider)
	return ProviderInfo{
		Platform:     provider,
		DisplayName:  displayName,
		AuthMode:     "oauth_oob",
		Configured:   true,
		Status:       providerStatusAvailable,
		Description:  "Connect any public " + displayName + " instance.",
		Capabilities: coreProviderCapabilities,
		Name:         "Custom instance",
	}
}

func (h *OAuthHandler) configuredMastodonServers() []MastodonServerInfo {
	return configuredCompatServers(h.providers.Catalog(), mastodonProvider)
}

func configuredCompatServers(providers map[string]platform.Adapter, provider string) []MastodonServerInfo {
	var servers []MastodonServerInfo
	seen := make(map[string]struct{})
	for key, adapter := range providers {
		if !strings.HasPrefix(key, provider+":") {
			continue
		}
		instanceURL := mastodonInstanceURL(adapter)
		if instanceURL == "" {
			continue
		}
		name := strings.TrimPrefix(key, provider+":")
		if name == instanceURL {
			continue
		}
		if _, ok := seen[instanceURL]; ok {
			continue
		}
		seen[instanceURL] = struct{}{}
		servers = append(servers, MastodonServerInfo{
			Name:        name,
			InstanceURL: instanceURL,
		})
	}
	return servers
}

func (h *OAuthHandler) ListMastodonServers(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "list-mastodon-servers",
		Method:      http.MethodGet,
		Path:        "/accounts/mastodon/servers",
		Summary:     "List configured Mastodon servers",
		Tags:        []string{tagAccounts},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
	}, func(_ context.Context, _ *struct{}) (*ListMastodonServersOutput, error) {
		return &ListMastodonServersOutput{Body: h.configuredMastodonServers()}, nil
	})
}

func (h *OAuthHandler) ListPixelfedServers(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "list-pixelfed-servers",
		Method:      http.MethodGet,
		Path:        "/accounts/pixelfed/servers",
		Summary:     "List configured Pixelfed servers",
		Tags:        []string{tagAccounts},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
	}, func(_ context.Context, _ *struct{}) (*ListPixelfedServersOutput, error) {
		return &ListPixelfedServersOutput{Body: configuredCompatServers(h.providers.Catalog(), pixelfedProvider)}, nil
	})
}

type ListPixelfedServersOutput struct {
	Body []MastodonServerInfo
}

func (h *OAuthHandler) withPublishingConnections(ctx context.Context, readiness *providerreadiness.Service, workspace string, infos []ProviderInfo) ([]ProviderInfo, error) {
	actor := workspaceActor(ctx, middleware.GetUserID(ctx))
	service := publishingconnections.Service{DB: h.db, ServerKey: h.zernio}
	enabled, err := service.ConnectionOptions(ctx, actor, workspace)
	if err != nil {
		return nil, err
	}
	manage := publishingconnections.AuthorizeManagement(ctx, h.db, actor, workspace) == nil
	var configured bool
	if manage {
		if _, ok := h.provider("slack"); ok {
			slack := ProviderInfo{Platform: "slack", DisplayName: "Slack", AuthMode: "bot", Description: "Connect a channel with a Slack bot token.", Capabilities: []string{"Channel messages", "Scheduling"}}
			infos = append(infos, applyProviderAvailabilityReadiness(ctx, readiness, []ProviderInfo{slack})...)
		}
		configured, err = publishingconnections.Configured(ctx, h.db, workspace)
		if err != nil {
			return nil, err
		}
	}
	// Do not prompt new workspace admins to supply credentials for an
	// instance that manages sign-in. Existing workspace keys stay editable,
	// except on Hosted, where the operator owns the only Zernio setup.
	manage = manage && !h.zernio.Hosted && (len(h.zernio.InstancePlatforms) == 0 || configured || h.zernio.ForWorkspace(workspace) != "")
	return h.applyConnectionOptions(workspace, infos, enabled, manage, configured), nil
}

func (h *OAuthHandler) applyConnectionOptions(workspace string, infos []ProviderInfo, enabled []string, manage, configured bool) []ProviderInfo {
	for _, network := range enabled {
		if !slices.ContainsFunc(infos, func(i ProviderInfo) bool { return i.Platform == network && i.InstallationID == "" }) {
			infos = append(infos, connectionProvider(network, capabilities.ProviderDisplayName(network)))
		}
	}
	for i := range infos {
		info := &infos[i]
		if info.InstallationID != "" || !capabilities.SupportsZernio(info.Platform) {
			continue
		}
		info.ZernioAvailable = slices.Contains(enabled, info.Platform)
		if info.ZernioAvailable && h.zernio.InstanceEnabled(info.Platform) {
			// Native app configuration and approvals do not describe the managed route.
			*info = connectionProvider(info.Platform, info.DisplayName)
			info.ZernioManaged = true
			continue
		}
		info.ZernioManage = manage
		info.ZernioServerKey = manage && h.zernio.ForWorkspace(workspace) != ""
		info.ZernioConfigured = manage && configured
	}
	return infos
}

func connectionProvider(network, name string) ProviderInfo {
	return ProviderInfo{
		Platform: network, DisplayName: name, AuthMode: "zernio",
		Configured: true, Status: providerStatusAvailable, ZernioAvailable: true,
		Readiness: providerreadiness.Decision{State: providerreadiness.EffectiveStateHealthy, Connectable: true},
	}
}
