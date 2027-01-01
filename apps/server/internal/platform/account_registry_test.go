package platform

import (
	"fmt"
	"sync"
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

func TestAccountRegistryOnlyBuildsEnabledServers(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	for _, network := range []string{"lemmy", "piefed", "peertube", "bluesky"} {
		account := models.SocialAccount{Platform: network, InstanceURL: "https://Social.example:443/"}
		require.Nil(t, NewRegistry(nil, nil).ForAccount(ctx, nil, account))
		configured, _, err := BuildAdapterRegistry([]AppConfig{{Provider: network}}, RegistryOptions{})
		require.NoError(t, err)
		registry := NewRegistry(configured, nil)
		if network != "bluesky" {
			require.Nil(t, registry.ForAccount(ctx, nil, models.SocialAccount{Platform: network}))
		}
		first := registry.ForAccount(ctx, nil, account)
		require.NotNil(t, first)
		if network == "bluesky" {
			pds := first.(*BlueskyAdapter)
			require.Equal(t, "https://social.example", pds.PDSURL())
			require.NotNil(t, pds.pdsPolicy)
		} else {
			require.Equal(t, "https://social.example", first.(interface{ InstanceURL() string }).InstanceURL())
		}
		account.InstanceURL = "https://social.example"
		require.Same(t, first, registry.ForAccount(ctx, nil, account))
		account.InstanceURL = "https://other.example"
		require.NotSame(t, first, registry.ForAccount(ctx, nil, account))
		account.PublishingConnectionID = "other-backend"
		require.Nil(t, registry.ForAccount(ctx, nil, account))
	}
}

func TestAccountRegistryNeverUsesLoginAliasAsDestination(t *testing.T) {
	t.Parallel()
	configured, _, err := BuildAdapterRegistry([]AppConfig{{
		Provider: "mastodon", Name: "https://alias.example", InstanceURL: "https://original.example",
		ClientID: "id", ClientSecret: "secret", RedirectURI: "https://app.example/callback",
	}}, RegistryOptions{})
	require.NoError(t, err)
	registry := NewRegistry(configured, nil)
	_, ok := registry.Configured("mastodon:https://alias.example")
	require.True(t, ok)
	account := models.SocialAccount{Platform: "mastodon", InstanceURL: "https://alias.example"}
	require.Nil(t, registry.ForAccount(t.Context(), nil, account))
	account.InstanceURL = "https://original.example"
	require.NotNil(t, registry.ForAccount(t.Context(), nil, account))
}

func TestAccountRegistryBoundsConcurrentLookups(t *testing.T) {
	t.Parallel()
	registry := NewRegistry(map[string]Adapter{"lemmy": NewLemmyAdapter("")}, nil)
	account := models.SocialAccount{Platform: "lemmy", InstanceURL: "https://first.example"}
	var group sync.WaitGroup
	results := make([]Adapter, 16)
	for i := range results {
		group.Go(func() { results[i] = registry.ForAccount(t.Context(), nil, account) })
	}
	group.Wait()
	require.NotNil(t, results[0])
	for _, adapter := range results[1:] {
		require.Same(t, results[0], adapter)
	}
	for i := range maxInstanceAdapters {
		next := models.SocialAccount{Platform: "lemmy", InstanceURL: fmt.Sprintf("https://server%d.example", i)}
		require.NotNil(t, registry.ForAccount(t.Context(), nil, next))
	}
	rebuilt := registry.ForAccount(t.Context(), nil, account)
	require.NotSame(t, results[0], rebuilt)
	require.Equal(t, account.InstanceURL, rebuilt.(*LemmyAdapter).InstanceURL())
}
