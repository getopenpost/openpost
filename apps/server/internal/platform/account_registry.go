package platform

import (
	"context"
	"fmt"
	"iter"
	"maps"
	"slices"
	"strings"
	"sync"

	"github.com/hashicorp/golang-lru/v2/simplelru"
	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

// InstanceApps owns stored registrations. Only a connect request may
// register an app. A missing row returns an empty config, a block returns an error.
type InstanceApps interface {
	Register(ctx context.Context, provider, rawInstanceURL string) (string, error)
	InstanceApp(ctx context.Context, db bun.IDB, server string) (AppConfig, error)
	ForListing(ctx context.Context, db bun.IDB, servers []string) InstanceApps
}

// Registry is shared by all consumers in one process. Configured adapters
// include the login templates. Customer-selected servers live only in the LRU.
type Registry struct {
	configured map[string]Adapter
	apps       InstanceApps
	// Telegram publishes with an installation credential and has no OAuth adapter.
	Telegram  Publisher
	instances *instanceCache
}

type instanceCache struct {
	mu sync.Mutex
	*simplelru.LRU[string, cachedInstance]
}

type cachedInstance struct {
	app     AppConfig
	adapter Adapter
}

const maxInstanceAdapters = 256

func NewRegistry(configured map[string]Adapter, apps InstanceApps) *Registry {
	instances, _ := simplelru.NewLRU[string, cachedInstance](maxInstanceAdapters, nil)
	return &Registry{configured: maps.Clone(configured), apps: apps, instances: &instanceCache{LRU: instances}}
}

// ForListing batches the registration checks for one read-only projection.
// Never retain the snapshot for a later operation or use it for delivery.
func (r *Registry) ForListing(ctx context.Context, db bun.IDB, accounts iter.Seq[models.SocialAccount]) *Registry {
	if !r.DynamicRegistration() {
		return r
	}
	servers := make(map[string]struct{})
	for account := range accounts {
		if account.PublishingConnectionID == "" && (account.Platform == providerMastodon || account.Platform == providerPixelfed) {
			servers[CanonicalServerURL(account.InstanceURL)] = struct{}{}
		}
	}
	if len(servers) == 0 {
		return r
	}
	listing := *r
	listing.apps = r.apps.ForListing(ctx, db, slices.Collect(maps.Keys(servers)))
	return &listing
}

// Catalog returns the operator's connection choices, independent of which
// accounts happened to be used in this process.
func (r *Registry) Catalog() map[string]Adapter {
	if r == nil {
		return nil
	}
	return maps.Clone(r.configured)
}

func (r *Registry) Configured(key string) (Adapter, bool) {
	if r == nil {
		return nil, false
	}
	adapter, ok := r.configured[key]
	return adapter, ok
}

func (r *Registry) DynamicRegistration() bool { return r != nil && r.apps != nil }

// ConnectInstance is the only registry operation allowed to register an app.
func (r *Registry) ConnectInstance(ctx context.Context, provider, rawURL string) (Adapter, string, error) {
	if !r.DynamicRegistration() {
		return nil, "", fmt.Errorf("dynamic %s instance registration is not configured", provider)
	}
	server, err := r.apps.Register(ctx, provider, rawURL)
	if err != nil {
		return nil, "", err
	}
	adapter := r.ForAccount(ctx, nil, models.SocialAccount{Platform: provider, InstanceURL: server})
	if adapter == nil {
		return nil, "", fmt.Errorf("%s instance app is unavailable", provider)
	}
	return adapter, server, nil
}

func (r *Registry) ForAccount(ctx context.Context, db bun.IDB, account models.SocialAccount) Adapter {
	adapter, _ := r.Publisher(ctx, db, account).(Adapter)
	return adapter
}

// Publisher resolves only native accounts. A failed lookup never substitutes
// another server, connection mode, or the provider's login template.
func (r *Registry) Publisher(ctx context.Context, db bun.IDB, account models.SocialAccount) Publisher {
	if r == nil || account.PublishingConnectionID != "" {
		return nil
	}
	provider := strings.ToLower(strings.TrimSpace(account.Platform))
	key := AccountProviderKey(provider, account.InstanceURL, account.CapabilityState)
	if provider == providerTelegram && r.Telegram != nil {
		return r.Telegram
	}
	configured := r.configured[key]
	server := CanonicalServerURL(account.InstanceURL)
	switch provider {
	case providerMastodon, providerPixelfed:
		return r.oauthInstance(ctx, db, provider, server, key)
	case providerBluesky, providerPeerTube, providerLemmy, providerPieFed:
		if server == "" && provider != providerBluesky {
			return nil
		}
		if configured != nil {
			return configured
		}
		if r.configured[provider] == nil {
			return nil
		}
		return r.instance(key, AppConfig{Provider: provider, InstanceURL: server})
	default:
		return configured
	}
}

func (r *Registry) oauthInstance(ctx context.Context, db bun.IDB, provider, server, key string) Adapter {
	configured := r.configured[key]
	// Configured names are login aliases, never account destinations.
	if bound, ok := configured.(interface{ InstanceURL() string }); ok && CanonicalServerURL(bound.InstanceURL()) != server {
		configured = nil
	}
	if r.apps == nil {
		return configured
	}
	if server == "" {
		return nil
	}
	// Check the row even on a hit. Another process can block the server or
	// renew its credentials without touching this process's cache.
	app, err := r.apps.InstanceApp(ctx, db, server)
	if err != nil {
		return nil
	}
	if configured != nil {
		return configured
	}
	if app.InstanceURL == "" || CanonicalServerURL(app.InstanceURL) != server {
		return nil
	}
	app.Provider = provider
	return r.instance(key, app)
}

func (r *Registry) instance(key string, app AppConfig) Adapter {
	r.instances.mu.Lock()
	defer r.instances.mu.Unlock()
	if cached, ok := r.instances.Get(key); ok && cached.app == app {
		return cached.adapter
	}
	var adapter Adapter
	switch app.Provider {
	case providerBluesky:
		adapter = NewResolvedBlueskyAdapter(app.InstanceURL)
	case providerPeerTube, providerLemmy, providerPieFed:
		adapter, _ = NewInstanceAdapter(app.Provider, app.InstanceURL)
	default:
		var err error
		adapter, err = appBuilders[app.Provider](app, RegistryOptions{})
		if err != nil {
			return nil
		}
	}
	r.instances.Add(key, cachedInstance{app, adapter})
	return adapter
}
