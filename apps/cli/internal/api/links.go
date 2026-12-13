package api

import (
	"context"
	"net/http"
	"net/url"
	"strconv"
)

type LinkTarget struct {
	URL    string `json:"url"`
	Weight int    `json:"weight"`
}

// LinkInput describes one tracked link. The destination is kept exactly as given.
type LinkInput struct {
	Destination     string       `json:"destination"`
	Domain          string       `json:"domain,omitempty"`
	Slug            string       `json:"slug,omitempty"`
	Title           string       `json:"title,omitempty"`
	Campaign        string       `json:"campaign,omitempty"`
	Tags            []string     `json:"tags,omitempty"`
	ExpiresAt       string       `json:"expires_at,omitempty"`
	NextDestination string       `json:"next_destination,omitempty"`
	SwitchAt        string       `json:"switch_at,omitempty"`
	Targets         []LinkTarget `json:"targets,omitempty"`
}

// LinkUpdate replaces every editable field of a link.
type LinkUpdate struct {
	LinkInput
	Revision int    `json:"revision"`
	Status   string `json:"status"`
}

type Link struct {
	ID              string       `json:"id"`
	Domain          string       `json:"domain"`
	Slug            string       `json:"slug"`
	Destination     string       `json:"destination"`
	ShortURL        string       `json:"short_url"`
	Title           string       `json:"title"`
	Campaign        string       `json:"campaign"`
	Status          string       `json:"status"`
	CreatedAt       string       `json:"created_at"`
	Tags            []string     `json:"tags"`
	Revision        int          `json:"revision"`
	Clicks          int64        `json:"clicks"`
	Locked          bool         `json:"locked"`
	ExpiresAt       string       `json:"expires_at,omitempty"`
	NextDestination string       `json:"next_destination,omitempty"`
	SwitchAt        string       `json:"switch_at,omitempty"`
	Targets         []LinkTarget `json:"targets,omitempty"`
}

type LinkDomain struct {
	ID        string `json:"id"`
	Hostname  string `json:"hostname"`
	Status    string `json:"status"`
	Challenge string `json:"challenge,omitempty"`
	Shared    bool   `json:"shared"`
}

type LinkLibrary struct {
	Links         []Link       `json:"links"`
	Domains       []LinkDomain `json:"domains"`
	DefaultDomain string       `json:"default_domain"`
	DomainLimit   int          `json:"domain_limit"`
	CanAdminister bool         `json:"can_administer"`
	Total         int          `json:"total"`
	Used          int          `json:"used"`
	Limit         int          `json:"limit"`
	CNAME         string       `json:"cname"`
}

type LinkBreakdown struct {
	Dimension string `json:"dimension"`
	Label     string `json:"label"`
	Clicks    int64  `json:"clicks"`
}

func linksPath(workspaceID, suffix string) string {
	return "/api/v1/workspaces/" + url.PathEscape(workspaceID) + "/links" + suffix
}

func (c *Client) ListLinks(ctx context.Context, workspaceID, search string, limit, offset int) (*LinkLibrary, error) {
	return doJSON[LinkLibrary](ctx, c, http.MethodGet, linksPath(workspaceID, "?"+listQuery(limit, offset, map[string]string{"q": search}).Encode()), nil)
}

// CreateLinks creates every link or none. Repeating a request ID with the same
// links returns the first result.
func (c *Client) CreateLinks(ctx context.Context, workspaceID, requestID string, links []LinkInput) ([]Link, error) {
	out, err := doJSON[struct {
		Links []Link `json:"links"`
	}](ctx, c, http.MethodPost, linksPath(workspaceID, ""), map[string]any{"request_id": requestID, "links": links})
	if err != nil {
		return nil, err
	}
	return out.Links, nil
}

func (c *Client) UpdateLink(ctx context.Context, workspaceID, linkID string, update LinkUpdate) (*Link, error) {
	return doJSON[Link](ctx, c, http.MethodPatch, linksPath(workspaceID, "/"+url.PathEscape(linkID)), update)
}

func (c *Client) ManageLinkDomain(ctx context.Context, workspaceID, action, hostname string) (*LinkDomain, error) {
	return doJSON[LinkDomain](ctx, c, http.MethodPost, linksPath(workspaceID, "/domains"), map[string]string{"action": action, "hostname": hostname})
}

// LinkQR returns the QR code as a data URL.
func (c *Client) LinkQR(ctx context.Context, workspaceID, linkID, format string) (string, error) {
	out, err := doJSON[struct {
		DataURL string `json:"data_url"`
	}](ctx, c, http.MethodGet, linksPath(workspaceID, "/"+url.PathEscape(linkID)+"/qr?format="+url.QueryEscape(format)), nil)
	if err != nil {
		return "", err
	}
	return out.DataURL, nil
}

// LinkReport decodes the report into out, so JSON output can keep every field.
func (c *Client) LinkReport(ctx context.Context, workspaceID, linkID, postID string, days int, out any) error {
	query := listQuery(0, 0, map[string]string{"link_id": linkID, "publication_id": postID})
	query.Set("days", strconv.Itoa(days))
	return c.GetJSON(ctx, linksPath(workspaceID, "/report?"+query.Encode()), out)
}
