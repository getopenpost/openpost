package zernio

import (
	"context"
	"net/url"
	"regexp"
	"slices"

	"github.com/openpost/backend/internal/capabilities"
)

type Identity struct {
	UserID, WorkspaceID string
}

type Destination struct {
	ID, ProfileID, PlatformUserID, Username, AvatarURL, Platform string
}

type access struct {
	ReadOnly                                       *bool
	DisabledResourceGroups, ReadOnlyResourceGroups []string
}

func (a access) allowsPublishing() bool {
	return a.ReadOnly != nil && !*a.ReadOnly && a.DisabledResourceGroups != nil && a.ReadOnlyResourceGroups != nil &&
		!slices.Contains(a.DisabledResourceGroups, "accounts") &&
		!slices.Contains(a.DisabledResourceGroups, "publishing") &&
		!slices.Contains(a.ReadOnlyResourceGroups, "publishing")
}

func (c *Client) verify(ctx context.Context, key string) (Identity, error) {
	var auth struct {
		APIKeyID        string
		Key             *struct{ ID, Permission string }
		OAuthToken      *struct{}
		User, Workspace struct{ ID string }
		Access          access
	}
	if err := c.get(ctx, key, "/auth/verify", &auth); err != nil {
		return Identity{}, err
	}
	if auth.Key == nil || auth.OAuthToken != nil || auth.APIKeyID == "" || auth.Key.ID != auth.APIKeyID {
		return Identity{}, ErrUnauthorized
	}
	if auth.Key.Permission != "read-write" || !auth.Access.allowsPublishing() {
		return Identity{}, ErrForbidden
	}
	// A user may not have a Zernio workspace yet.
	if !identifier.MatchString(auth.User.ID) || (auth.Workspace.ID != "" && !identifier.MatchString(auth.Workspace.ID)) {
		return Identity{}, errResponse
	}
	return Identity{UserID: auth.User.ID, WorkspaceID: auth.Workspace.ID}, nil
}

// These are opaque social identifiers (including Bluesky DIDs and LinkedIn
// URNs), never API path segments. Zernio resource IDs use identifier instead.
var socialIdentifier = regexp.MustCompile(`^[a-zA-Z0-9_:./@+=~-]{1,512}$`)

func remoteNetwork(provider string) string {
	if provider == capabilities.ProviderX {
		return "twitter"
	}
	return provider
}

func localNetwork(remote string) string {
	if remote == "twitter" {
		return capabilities.ProviderX
	}
	if remote == capabilities.ProviderX || !capabilities.SupportsZernio(remote) {
		return ""
	}
	return remote
}

type account struct {
	ID, ProfileID, PlatformUserID, Username, DisplayName, ProfilePicture string
	Platform, Status, PlatformStatus                                     string
	IsActive, IsEnabled, NeedsReconnection                               bool
}

func (a account) connected() bool {
	return localNetwork(a.Platform) != "" && a.Status == "connected" && a.PlatformStatus == "active" &&
		a.IsActive && a.IsEnabled && !a.NeedsReconnection && identifier.MatchString(a.ID) &&
		identifier.MatchString(a.ProfileID) && socialIdentifier.MatchString(a.PlatformUserID) && (a.Username != "" || a.DisplayName != "")
}

func (c *Client) eligible(ctx context.Context, key string, a account) (bool, error) {
	if !a.connected() {
		return false, nil
	}
	var health struct {
		ID, Platform, ProfileID, Status     string
		CanPost, NeedsReconnect, TokenValid bool
		PublishingRestriction               *struct{ BlocksPublishNow bool }
	}
	if err := c.get(ctx, key, "/accounts/"+a.ID+"/health", &health); err != nil {
		return false, err
	}
	return health.ID == a.ID && health.Platform == a.Platform && health.ProfileID == a.ProfileID &&
		(health.Status == "healthy" || health.Status == "warning") &&
		health.CanPost && health.TokenValid && !health.NeedsReconnect &&
		(health.PublishingRestriction == nil || !health.PublishingRestriction.BlocksPublishNow), nil
}

func (c *Client) Discover(ctx context.Context, key string) (Identity, []Destination, error) {
	identity, err := c.verify(ctx, key)
	if err != nil {
		return Identity{}, nil, err
	}
	query := url.Values{"limit": {"100"}}
	seen := make(map[string]bool)
	var destinations []Destination
	for range 100 {
		var page struct {
			Data       []account
			Pagination *struct {
				NextCursor string
				HasMore    bool
			}
		}
		if err := c.get(ctx, key, "/accounts?"+query.Encode(), &page); err != nil {
			return Identity{}, nil, err
		}
		if page.Data == nil || page.Pagination == nil {
			return Identity{}, nil, errResponse
		}
		for _, a := range page.Data {
			ok, err := c.eligible(ctx, key, a)
			if err != nil {
				return Identity{}, nil, err
			}
			if !ok {
				continue
			}
			if a.Username == "" {
				a.Username = a.DisplayName
			}
			if !c.publicURL(ctx, a.ProfilePicture) {
				a.ProfilePicture = ""
			}
			destinations = append(destinations, Destination{
				ID: a.ID, Platform: localNetwork(a.Platform), ProfileID: a.ProfileID, PlatformUserID: a.PlatformUserID,
				Username: a.Username, AvatarURL: a.ProfilePicture,
			})
		}
		cursor := page.Pagination.NextCursor
		if page.Pagination.HasMore != (cursor != "") || seen[cursor] || len(cursor) > 4096 {
			return Identity{}, nil, errResponse
		}
		if cursor == "" {
			return identity, destinations, nil
		}
		seen[cursor] = true
		query.Set("cursor", cursor)
	}
	return Identity{}, nil, errResponse
}
