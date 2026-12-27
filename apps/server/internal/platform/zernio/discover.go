package zernio

import (
	"context"
	"encoding/json"
	"net/url"
	"regexp"
	"slices"
	"strings"

	"github.com/openpost/backend/internal/capabilities"
)

func reflectsKey(key string, values ...string) bool {
	for _, value := range values {
		if key != "" && strings.Contains(value, key) {
			return true
		}
	}
	return false
}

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
	profileIDs                                     []string
}

func (a access) allowsProfile(id string) bool {
	return a.profileIDs == nil || slices.Contains(a.profileIDs, id)
}

func (a access) allowsConnections() bool {
	return a.ReadOnly != nil && !*a.ReadOnly && a.DisabledResourceGroups != nil && a.ReadOnlyResourceGroups != nil &&
		!slices.Contains(a.DisabledResourceGroups, "accounts") &&
		!slices.Contains(a.DisabledResourceGroups, "publishing") &&
		!slices.Contains(a.ReadOnlyResourceGroups, "accounts") &&
		!slices.Contains(a.ReadOnlyResourceGroups, "publishing")
}

func (c *Client) verify(ctx context.Context, key string) (Identity, access, error) {
	var auth struct {
		APIKeyID string
		Key      *struct {
			ID, Permission, Scope string
			ProfileIDs            []string
		}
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
	if auth.Key.Permission != "read-write" || !auth.Access.allowsConnections() {
		return Identity{}, access{}, ErrForbidden
	}
	switch auth.Key.Scope {
	case "full":
	case "profiles":
		if len(auth.Key.ProfileIDs) == 0 {
			return Identity{}, access{}, ErrForbidden
		}
		auth.Access.profileIDs = auth.Key.ProfileIDs
	default:
		return Identity{}, access{}, errResponse
	}
	// A user may not have a Zernio workspace yet.
	if reflectsKey(key, auth.User.ID, auth.Workspace.ID, auth.APIKeyID) || !identifier.MatchString(auth.User.ID) || (auth.Workspace.ID != "" && !identifier.MatchString(auth.Workspace.ID)) {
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
	Metadata                                                             json.RawMessage
}

// LinkedIn can identify an organization by a URN or by its numeric ID. A bare
// number alone is not proof of account type. Keep the original account ID and
// carry only matching organization evidence from the connected account.
var linkedInOrganizationID = regexp.MustCompile(`^[0-9]{1,20}$`)

func (a account) verifiedLinkedInOrganization() string {
	if a.Platform != "linkedin" || !linkedInOrganizationID.MatchString(a.PlatformUserID) {
		return ""
	}
	var metadata struct {
		AccountType      string
		OrganizationInfo struct {
			ID  json.Number
			URN string
		}
	}
	if json.Unmarshal(a.Metadata, &metadata) != nil || (metadata.AccountType != "" && metadata.AccountType != "organization") {
		return ""
	}
	org := metadata.OrganizationInfo
	if (org.ID == "" && org.URN == "") || (org.ID != "" && org.ID.String() != a.PlatformUserID) ||
		(org.URN != "" && org.URN != "urn:li:organization:"+a.PlatformUserID) {
		return ""
	}
	return a.PlatformUserID
}

func (a account) matchesConnection(key, id string, connection Connection) bool {
	decoded, _ := url.PathUnescape(a.ProfilePicture)
	return a.ID == id && a.ProfileID == connection.ProfileID && a.Platform == remoteNetwork(connection.Platform) &&
		!reflectsKey(key, a.PlatformUserID, a.Username, a.DisplayName, a.ProfilePicture, decoded)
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
	if health.ID != a.ID || health.Platform != a.Platform || health.ProfileID != a.ProfileID {
		return Destination{}, false, errResponse
	}
	if !health.TokenValid || health.NeedsReconnect {
		return Destination{}, false, nil
	}
	// A rate or posting restriction isn't loss of access. Keep the identity
	// for rotation checks without marking it ready.
	blocked := health.PublishingRestriction != nil && health.PublishingRestriction.BlocksPublishNow
	features := access.features(health.ScopeAreas, health.CanFetchAnalytics && health.AnalyticsSupported, health.MessagingRestriction == nil)
	features.LinkedInOrganizationID = a.verifiedLinkedInOrganization()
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

// ConnectedAccounts reads only the IDs confirmed by GetConnection or already
// stored for key rotation. Never infer a selection from the profile's inventory.
func (c *Client) ConnectedAccounts(ctx context.Context, key string, connection Connection) (Identity, []Destination, error) {
	if connection.Status != "connected" || !capabilities.SupportsZernio(connection.Platform) ||
		!identifier.MatchString(connection.ProfileID) || reflectsKey(key, connection.ProfileID) ||
		!validAccountIDs(key, connection.AccountIDs) {
		return Identity{}, nil, errResponse
	}
	identity, permissions, err := c.verify(ctx, key)
	if err != nil {
		return Identity{}, nil, err
	}
	if !permissions.allowsProfile(connection.ProfileID) {
		return Identity{}, nil, ErrForbidden
	}
	destinations := make([]Destination, 0, len(connection.AccountIDs))
	for _, id := range connection.AccountIDs {
		var a account
		path := "/accounts/" + id
		if connection.Platform == "linkedin" {
			path += "?include=metadata"
		}
		if err := c.get(ctx, key, path, &a); err != nil {
			return Identity{}, nil, err
		}
		if !a.matchesConnection(key, id, connection) {
			return Identity{}, nil, errResponse
		}
		destination, ok, err := c.eligible(ctx, key, a, permissions)
		if err != nil {
			return Identity{}, nil, err
		}
		if ok {
			destinations = append(destinations, destination)
		}
	}
	return identity, destinations, nil
}

type accountHealth struct {
	ID, Platform, ProfileID, Status       string
	CanPost, NeedsReconnect, TokenValid   bool
	CanFetchAnalytics, AnalyticsSupported bool
	ScopeAreas                            map[string]string
	MessagingRestriction                  *struct{}
	PublishingRestriction                 *struct{ BlocksPublishNow bool }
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
