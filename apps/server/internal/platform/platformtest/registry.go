// Package platformtest builds isolated adapter registries for service fixtures.
package platformtest

import "github.com/openpost/backend/internal/platform"

// Add replaces the fixture's registry so a change cannot affect another service.
func Add(registry **platform.Registry, key string, adapter platform.Adapter) {
	configured := (*registry).Catalog()
	if configured == nil {
		configured = make(map[string]platform.Adapter)
	}
	configured[key] = adapter
	*registry = platform.NewRegistry(configured, nil)
}
