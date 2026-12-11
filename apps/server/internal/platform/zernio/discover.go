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
	TemporarilyBlocked                                           bool
	ID, ProfileID, PlatformUserID, Username, AvatarURL, Platform string
	Features                                                     FeatureAccess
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

func (c *Client) verify(ctx context.Context, key string) (Identity, access, error) {
	var auth struct {
		APIKeyID        string
		Key             *struct{ ID, Permission string }
		OAuthToken      *struct{}
		User, Workspace struct{ ID string }
		Access          access
	}
	if err := c.get(ctx, key, "/auth/verify", &auth); err != nil {
		return Identity{}, access{}, err
	}
	if auth.Key == nil || auth.OAuthToken != nil || auth.APIKeyID == "" || auth.Key.ID != auth.APIKeyID {
		return Identity{}, access{}, ErrUnauthorized
	}
	if auth.Key.Permission != "read-write" || !auth.Access.allowsPublishing() {
		return Identity{}, access{}, ErrForbidden
	}
	// A user may not have a Zernio workspace yet.
	if !identifier.MatchString(auth.User.ID) || (auth.Workspace.ID != "" && !identifier.MatchString(auth.Workspace.ID)) {
		return Identity{}, access{}, errResponse
	}
	return Identity{UserID: auth.User.ID, WorkspaceID: auth.Workspace.ID}, auth.Access, nil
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

func (c *Client) eligible(ctx context.Context, key string, a account, access access) (Destination, bool, error) {
	if !a.connected() {
		return Destination{}, false, nil
	}
	var health accountHealth
	if err := c.get(ctx, key, "/accounts/"+a.ID+"/health", &health); err != nil {
		return Destination{}, false, err
	}
	if !health.matches(a) {
		return Destination{}, false, nil
	}
	// A rate or posting restriction isn't loss of access. Keep the identity
	// for rotation checks, but don't offer it for import or mark it ready.
	blocked := health.PublishingRestriction != nil && health.PublishingRestriction.BlocksPublishNow
	features := access.features(health.ScopeAreas, health.CanFetchAnalytics && health.AnalyticsSupported, health.MessagingRestriction == nil)
	if !blocked && !health.eligible(features) {
		return Destination{}, false, nil
	}
	d := Destination{ID: a.ID, Platform: localNetwork(a.Platform), ProfileID: a.ProfileID, PlatformUserID: a.PlatformUserID,
		Username: a.Username, AvatarURL: a.ProfilePicture, TemporarilyBlocked: blocked,
		Features: features}
	if d.Username == "" {
		d.Username = a.DisplayName
	}
	if !c.publicURL(ctx, d.AvatarURL) {
		d.AvatarURL = ""
	}
	return d, true, nil
}

func (c *Client) Discover(ctx context.Context, key string) (Identity, []Destination, error) {
	identity, permissions, err := c.verify(ctx, key)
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
			destination, ok, err := c.eligible(ctx, key, a, permissions)
			if err != nil {
				return Identity{}, nil, err
			}
			if ok {
				destinations = append(destinations, destination)
			}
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

type accountHealth struct {
	ID, Platform, ProfileID, Status       string
	CanPost, NeedsReconnect, TokenValid   bool
	CanFetchAnalytics, AnalyticsSupported bool
	ScopeAreas                            map[string]string
	MessagingRestriction                  *struct{}
	PublishingRestriction                 *struct{ BlocksPublishNow bool }
}

func (h accountHealth) matches(a account) bool {
	return h.ID == a.ID && h.Platform == a.Platform && h.ProfileID == a.ProfileID && h.TokenValid && !h.NeedsReconnect
}

func (h accountHealth) eligible(features FeatureAccess) bool {
	if h.Status != "healthy" && h.Status != "warning" {
		return false
	}
	if h.Platform == "whatsapp" {
		return features.Messages != ""
	}
	return h.CanPost
}
