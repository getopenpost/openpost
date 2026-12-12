package zernio

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
)

type Profile struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	ExternalID string `json:"-"`
}

// Keep the external workspace reference out of the public profile list.
type remoteProfile struct {
	ID, Name, ExternalID string
}

func (p remoteProfile) profile(key string) (Profile, error) {
	if !identifier.MatchString(p.ID) || strings.TrimSpace(p.Name) == "" || reflectsKey(key, p.ID, p.Name, p.ExternalID) {
		return Profile{}, errResponse
	}
	return Profile(p), nil
}

func (c *Client) Profiles(ctx context.Context, key string) (Identity, []Profile, error) {
	identity, permissions, err := c.verify(ctx, key)
	if err != nil {
		return Identity{}, nil, err
	}
	query := url.Values{"limit": {"100"}}
	profiles := []Profile{}
	seen := map[string]bool{}
	for range 100 {
		var page struct {
			Data       []remoteProfile
			Pagination *pagination
		}
		if err := c.get(ctx, key, "/profiles?"+query.Encode(), &page); err != nil {
			return Identity{}, nil, err
		}
		if page.Data == nil || page.Pagination == nil || !page.Pagination.valid(query.Get("cursor")) {
			return Identity{}, nil, errResponse
		}
		for _, remote := range page.Data {
			p, err := remote.profile(key)
			if err != nil || !permissions.allowsProfile(p.ID) {
				return Identity{}, nil, errResponse
			}
			profiles = append(profiles, p)
		}
		cursor := page.Pagination.NextCursor
		if cursor == "" {
			return identity, profiles, nil
		}
		if seen[cursor] || reflectsKey(key, cursor) {
			return Identity{}, nil, errResponse
		}
		seen[cursor] = true
		query.Set("cursor", cursor)
	}
	return Identity{}, nil, errResponse
}

func (c *Client) CreateProfile(ctx context.Context, key, name, externalID string) (Profile, error) {
	name = strings.TrimSpace(name)
	if name == "" || strings.TrimSpace(externalID) == "" || len(externalID) > 255 || reflectsKey(key, name, externalID) {
		return Profile{}, errRequest
	}
	// A lost response can be retried under the same workspace identity. Zernio
	// also enforces externalId uniqueness after its replay window closes.
	idempotency := fmt.Sprintf("openpost-profile-%x", sha256.Sum256([]byte(externalID)))
	body := map[string]string{"name": name, "externalId": externalID}
	var remote remoteProfile
	_, err := c.call(ctx, key, http.MethodPost, "/profiles", idempotency, body, &remote)
	if errors.Is(err, ErrForbidden) {
		return Profile{}, fmt.Errorf("creating a profile requires a full-scope key and available profile capacity: %w", err)
	}
	if err != nil {
		return Profile{}, err
	}
	if remote.ExternalID != externalID || remote.Name != name {
		return Profile{}, errResponse
	}
	return remote.profile(key)
}
