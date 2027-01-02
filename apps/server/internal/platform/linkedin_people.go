package platform

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"
)

const (
	linkedInPersonURN       = "urn:li:person:"
	linkedInOrganizationURN = "urn:li:organization:"
	// linkedInPeoplePerRequest keeps the address of one batch well below the
	// length servers accept.
	linkedInPeoplePerRequest = 50

	linkedInPersonFields       = "(results*(id,localizedFirstName,localizedLastName,vanityName,profilePicture(displayImage~:playableStreams)))"
	linkedInOrganizationFields = "(results*(id,localizedName,vanityName,logoV2(original~:playableStreams)))"
)

// ReadPeople asks who wrote, in one request for members and one for Pages. It
// returns the names it got together with the error of a part that failed.
// LinkedIn takes these fields on its unversioned addresses only.
func (l *LinkedInAdapter) ReadPeople(ctx context.Context, accessToken string, ids []string) (map[string]PersonProfile, error) {
	var members, pages []string
	for _, urn := range ids {
		if id, ok := strings.CutPrefix(urn, linkedInPersonURN); ok && linkedInPlainID(id) {
			members = append(members, id)
		} else if id, ok := strings.CutPrefix(urn, linkedInOrganizationURN); ok && linkedInPlainID(id) {
			pages = append(pages, id)
		}
	}
	people := make(map[string]PersonProfile, len(ids))
	var failed error
	for batch := range slices.Chunk(members, linkedInPeoplePerRequest) {
		failed = errors.Join(failed, readLinkedInPeople(ctx, accessToken, "people?ids=List((id:"+strings.Join(batch, "),(id:")+"))", linkedInPersonFields,
			func(key string, found linkedInProfile) {
				people[linkedInPersonURN+strings.TrimSuffix(strings.TrimPrefix(key, "(id:"), ")")] = found.profile()
			}))
	}
	for batch := range slices.Chunk(pages, linkedInPeoplePerRequest) {
		failed = errors.Join(failed, readLinkedInPeople(ctx, accessToken, "organizationsLookup?ids=List("+strings.Join(batch, ",")+")", linkedInOrganizationFields,
			func(key string, found linkedInProfile) { people[linkedInOrganizationURN+key] = found.profile() }))
	}
	return people, failed
}

// linkedInProfile is a member or a Page. Each fills its own fields.
type linkedInProfile struct {
	FirstName      string                   `json:"localizedFirstName"`
	LastName       string                   `json:"localizedLastName"`
	Name           string                   `json:"localizedName"`
	VanityName     string                   `json:"vanityName"`
	Logo           linkedInOrganizationLogo `json:"logoV2"`
	ProfilePicture struct {
		DisplayImage linkedInPlayableStreams `json:"displayImage~"`
	} `json:"profilePicture"`
}

func (p linkedInProfile) profile() PersonProfile {
	found := PersonProfile{Name: strings.TrimSpace(p.FirstName + " " + p.LastName), AvatarURL: p.Logo.avatarURL()}
	if found.Name == "" {
		found.Name = strings.TrimSpace(p.Name)
	}
	if found.AvatarURL == "" {
		found.AvatarURL = (linkedInOrganizationLogo{OriginalStreams: p.ProfilePicture.DisplayImage}).avatarURL()
	}
	if p.VanityName != "" {
		found.Handle = prefixHandle(p.VanityName)
	}
	return found
}

func readLinkedInPeople(ctx context.Context, accessToken, resource, fields string, found func(string, linkedInProfile)) error {
	body, err := DoRequest(ctx, http.MethodGet, "https://api.linkedin.com/v2/"+resource+"&projection="+url.QueryEscape(fields), nil, map[string]string{
		headerAuthorization:         bearerPrefix + accessToken,
		"X-Restli-Protocol-Version": "2.0.0",
	})
	if err != nil {
		return fmt.Errorf("reading linkedin profiles: %w", err)
	}
	var response struct {
		Results map[string]linkedInProfile `json:"results"`
	}
	if err := json.Unmarshal(body, &response); err != nil {
		return fmt.Errorf("decoding linkedin profiles: %w", err)
	}
	for key, profile := range response.Results {
		found(key, profile)
	}
	return nil
}

// linkedInPlainID keeps anything that could end the list out of the address,
// where LinkedIn reads ids unescaped.
func linkedInPlainID(id string) bool {
	return id != "" && strings.Trim(id, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-") == ""
}
