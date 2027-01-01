package platform

import "slices"

// PublisherRegistrationsForTest lists every connection OpenPost can publish
// through, as "provider:mode". It is read from the registry, so a new network
// shows up here without anyone remembering to add it.
func PublisherRegistrationsForTest() []string {
	registered := make([]string, 0, len(providerAppContracts))
	contracted := map[string]bool{}
	for key, contract := range providerAppContracts {
		registered = append(registered, key)
		contracted[contract.Provider] = true
	}
	// A builder without a contract can still publish.
	for provider := range appBuilders {
		if !contracted[provider] {
			registered = append(registered, provider+":")
		}
	}
	slices.Sort(registered)
	return registered
}
