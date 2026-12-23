package trackedlinks

import (
	"errors"
	"net/url"
	"time"

	"github.com/openpost/backend/internal/models"
)

// Error kinds. Use errors.Is to classify an error from this package.
var (
	ErrInvalid  = errors.New("invalid tracked link request")
	ErrConflict = errors.New("tracked link conflict")
	ErrNotFound = errors.New("tracked link not found")
	ErrQuota    = errors.New("tracked link allowance reached")
)

// requestError carries a message that is safe to show beside its kind.
type requestError struct {
	kind    error
	message string
}

func (e requestError) Error() string { return e.message }
func (e requestError) Unwrap() error { return e.kind }

func invalid(message string) error  { return requestError{ErrInvalid, message} }
func conflict(message string) error { return requestError{ErrConflict, message} }

// TrackedLinkInput describes one link. Destination is used exactly as given;
// UTM parameters are added by the caller.
type TrackedLinkInput struct {
	Destination     string                     `json:"destination" doc:"Public HTTP or HTTPS URL, kept exactly as given"`
	Domain          string                     `json:"domain,omitempty" doc:"Active hostname. Defaults to the Workspace default when creating"`
	Slug            string                     `json:"slug,omitempty" doc:"Custom path on the Workspace's own domain. Generated when omitted"`
	Title           string                     `json:"title,omitempty"`
	Campaign        string                     `json:"campaign,omitempty"`
	Tags            []string                   `json:"tags,omitempty" nullable:"false"`
	ExpiresAt       string                     `json:"expires_at,omitempty" doc:"RFC 3339 time after which the link stops redirecting"`
	NextDestination string                     `json:"next_destination,omitempty" doc:"Destination used from switch_at"`
	SwitchAt        string                     `json:"switch_at,omitempty" doc:"RFC 3339 time when next_destination takes over"`
	Targets         []models.TrackedLinkTarget `json:"targets,omitempty" nullable:"false" doc:"Two or more weighted destinations. Omit for a single destination"`
	Origin          string                     `json:"origin,omitempty" enum:"standalone,post" doc:"Where the link is created. Defaults to standalone. Fixed after creation; omit it when updating"`
}

// TrackedLinkUpdate replaces every editable field of a link. A link keeps its
// domain and slug for life.
type TrackedLinkUpdate struct {
	TrackedLinkInput
	Revision int    `json:"revision" minimum:"1" doc:"Revision the edit was based on"`
	Status   string `json:"status" enum:"active,paused,archived"`
}

// TrackedLink is the API view of a link.
type TrackedLink struct {
	ID              string                     `json:"id"`
	Domain          string                     `json:"domain"`
	Slug            string                     `json:"slug"`
	Destination     string                     `json:"destination"`
	ShortURL        string                     `json:"short_url"`
	Title           string                     `json:"title"`
	Campaign        string                     `json:"campaign"`
	Status          string                     `json:"status" enum:"active,paused,archived"`
	CreatedAt       time.Time                  `json:"created_at"`
	Tags            []string                   `json:"tags" nullable:"false"`
	Revision        int                        `json:"revision"`
	Clicks          int64                      `json:"clicks" doc:"Stored clicks in the last 30 days"`
	Trend           []int64                    `json:"trend,omitempty" nullable:"false" doc:"Stored clicks per Workspace day for the last 30 days, oldest first. Only in the link list, and omitted without clicks"`
	Posts           int                        `json:"posts,omitempty" doc:"Published posts that carry this link. Only in the link list"`
	Platforms       []string                   `json:"platforms,omitempty" nullable:"false" doc:"Networks those posts went to. Only in the link list"`
	IconURL         string                     `json:"icon_url,omitempty" doc:"Path of the destination site's icon on this server, for signed-in members. Omitted until one is stored"`
	Locked          bool                       `json:"locked" doc:"A reviewed or published post uses this link, so its destinations are frozen"`
	Origin          string                     `json:"origin" enum:"standalone,post" doc:"Created in the link library, API or an import (standalone) or in the post composer (post)"`
	ExpiresAt       *time.Time                 `json:"expires_at,omitempty"`
	NextDestination string                     `json:"next_destination,omitempty"`
	SwitchAt        *time.Time                 `json:"switch_at,omitempty"`
	Targets         []models.TrackedLinkTarget `json:"targets,omitempty" nullable:"false"`
}

type LinkDomain struct {
	ID        string `json:"id"`
	Hostname  string `json:"hostname"`
	Status    string `json:"status" enum:"active,pending,disabled"`
	Challenge string `json:"challenge,omitempty" doc:"TXT value for _openpost.<hostname>. Admins only"`
	Shared    bool   `json:"shared" doc:"Run by this OpenPost installation for every Workspace"`
}

type TrackedLinkLibrary struct {
	Links         []TrackedLink `json:"links" nullable:"false"`
	Domains       []LinkDomain  `json:"domains" nullable:"false"`
	DefaultDomain string        `json:"default_domain" doc:"Hostname for new links. Empty when none is ready"`
	DomainLimit   int           `json:"domain_limit" doc:"Active and pending branded domains per Workspace. 0 means unlimited"`
	CanAdminister bool          `json:"can_administer"`
	Total         int           `json:"total" doc:"Links matching the search"`
	Used          int           `json:"used" doc:"Links created this UTC month"`
	Limit         int           `json:"limit" doc:"Links this Workspace can create per UTC month. 0 means unlimited"`
	CNAME         string        `json:"cname" doc:"CNAME target for a branded domain. Empty when the installation has none"`
}

// ViewLink converts a stored link to its API view.
func ViewLink(row models.TrackedLink) TrackedLink {
	iconURL := ""
	if row.IconDigest != "" {
		iconURL = "/api/v1/workspaces/" + url.PathEscape(row.WorkspaceID) + "/links/icons/" + url.PathEscape(row.DestinationHost) + "?v=" + row.IconDigest
	}
	tags := row.Tags
	if tags == nil {
		tags = []string{}
	}
	return TrackedLink{
		ID: row.ID, Domain: row.Domain, Slug: row.Slug, Destination: row.Destination,
		ShortURL: "https://" + row.Domain + "/" + row.Slug, Title: row.Title, Campaign: row.Campaign,
		Status: row.Status, CreatedAt: row.CreatedAt.UTC(), Tags: tags, Revision: row.Revision,
		Origin: row.Origin, Clicks: row.Clicks, IconURL: iconURL, Locked: row.Locked, ExpiresAt: utc(row.ExpiresAt),
		NextDestination: row.NextDestination, SwitchAt: utc(row.SwitchAt), Targets: row.Targets,
	}
}

func utc(value *time.Time) *time.Time {
	if value == nil {
		return nil
	}
	converted := value.UTC()
	return &converted
}
