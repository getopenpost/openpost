package handlers

import (
	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/weblink"
)

// browserTarget checks an address another service chose before a response asks
// the browser to open it.
func browserTarget(address string) (weblink.Target, error) {
	target, err := weblink.ParseTarget(address)
	if err != nil {
		return weblink.Target{}, huma.Error502BadGateway("The other service returned an address OpenPost cannot open. Check its settings and try again.")
	}
	return target, nil
}
