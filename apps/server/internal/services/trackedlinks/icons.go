package trackedlinks

import (
	"cmp"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/openpost/backend/internal/imageprepare"
	"github.com/openpost/backend/internal/services/sourcecontext"
	"github.com/openpost/backend/internal/webhtml"
	"github.com/uptrace/bun"
)

const (
	iconSide          = 64
	minIconSide       = 16
	maxIconPixels     = 1024 * 1024
	maxIconBytes      = 512 << 10
	maxIconPageBytes  = 2 << 20
	maxIconCandidates = 3
	iconBatch         = 8
	iconTimeout       = 8 * time.Second
	iconLifetime      = 30 * 24 * time.Hour
	iconMissLifetime  = 3 * 24 * time.Hour
	iconClaim         = time.Hour
)

var errNoSiteIcon = errors.New("site has no usable icon")

// siteFetcher loads one public resource within address, size and time limits.
type siteFetcher interface {
	Fetch(ctx context.Context, rawURL string, options sourcecontext.FetchOptions) (sourcecontext.Resource, error)
}

// SiteIcon is the PNG shown for a destination host.
type SiteIcon struct {
	PNG    []byte
	Digest string
}

// SiteIcon returns the stored icon of a host this Workspace links to. Other
// hosts read as missing, so nobody can probe what another Workspace links to.
func (s *Service) SiteIcon(ctx context.Context, workspaceID, host string) (SiteIcon, error) {
	var icon SiteIcon
	err := s.db.NewRaw(`SELECT image, digest FROM link_site_icons WHERE host = ? AND image IS NOT NULL
  AND EXISTS (SELECT FROM tracked_links WHERE destination_host = ? AND workspace_id = ?)`,
		host, host, workspaceID).Scan(ctx, &icon.PNG, &icon.Digest)
	if errors.Is(err, sql.ErrNoRows) {
		return SiteIcon{}, requestError{ErrNotFound, "No icon for this site"}
	}
	return icon, err
}

// queueSiteIcons asks for the icons of hosts nobody linked to before. One
// ordered statement keeps concurrent batches from waiting on each other in a loop.
func queueSiteIcons(ctx context.Context, db bun.IDB, linkIDs []string) error {
	_, err := db.NewRaw(`INSERT INTO link_site_icons (host)
  SELECT DISTINCT destination_host FROM tracked_links WHERE id IN ? AND destination_host <> '' ORDER BY 1
  ON CONFLICT (host) DO NOTHING`, bun.Tuple(linkIDs)).Exec(ctx)
	if err != nil {
		return fmt.Errorf("queue site icons: %w", err)
	}
	return nil
}

// refreshSiteIcons looks at a bounded batch of due hosts. A failed look is
// remembered and keeps the icon that was there before.
func (s *Service) refreshSiteIcons(ctx context.Context) error {
	if s.sites == nil {
		return nil
	}
	now := s.now().UTC()
	if _, err := s.db.ExecContext(ctx, `DELETE FROM link_site_icons AS icon WHERE check_after <= ?
  AND NOT EXISTS (SELECT FROM tracked_links WHERE destination_host = icon.host)`, now); err != nil {
		return fmt.Errorf("drop unused site icons: %w", err)
	}
	var hosts []string
	// Claim the sites before fetching, so one that stops the worker is not due
	// again at once. The result sets the real time; without one, the next look
	// comes after the claim.
	if err := s.db.NewRaw(`WITH due AS (
  SELECT host FROM link_site_icons
  WHERE check_after <= ?
  ORDER BY check_after, host
  LIMIT ?
  FOR UPDATE SKIP LOCKED
)
UPDATE link_site_icons AS icon
SET check_after = ?
FROM due
WHERE icon.host = due.host
RETURNING icon.host`, now, iconBatch, now.Add(iconClaim)).Scan(ctx, &hosts); err != nil {
		return fmt.Errorf("claim due site icons: %w", err)
	}
	var group sync.WaitGroup
	failures := make([]error, len(hosts))
	for i, host := range hosts {
		group.Go(func() { failures[i] = s.refreshSiteIcon(ctx, host, now) })
	}
	group.Wait()
	return errors.Join(failures...)
}

func (s *Service) refreshSiteIcon(ctx context.Context, host string, now time.Time) error {
	fetchCtx, cancel := context.WithTimeout(ctx, iconTimeout)
	defer cancel()
	content, err := readSiteIcon(fetchCtx, s.sites, host)
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err != nil {
		if imageprepare.IsTemporary(err) {
			return err
		}
		_, err = s.db.ExecContext(ctx, "UPDATE link_site_icons SET checked_at = ?, check_after = ? WHERE host = ?", now, now.Add(iconMissLifetime), host)
		return err
	}
	digest := sha256.Sum256(content)
	_, err = s.db.ExecContext(ctx, "UPDATE link_site_icons SET image = ?, digest = ?, checked_at = ?, check_after = ? WHERE host = ?",
		content, hex.EncodeToString(digest[:8]), now, now.Add(iconLifetime), host)
	return err
}

// readSiteIcon asks the site's front page, never the linked address, because a
// destination can carry private parameters.
func readSiteIcon(ctx context.Context, sites siteFetcher, host string) ([]byte, error) {
	root := &url.URL{Scheme: "https", Host: host, Path: "/"}
	candidates := []string{}
	page, err := sites.Fetch(ctx, root.String(), sourcecontext.FetchOptions{Accept: "text/html", MediaTypes: []string{"text/html"}, MaxBytes: maxIconPageBytes})
	if err == nil {
		if links, parseErr := webhtml.LinkTags(ctx, page.Body); parseErr == nil {
			candidates = iconCandidates(links, page.URL)
		}
		root = page.URL
	}
	candidates = append(candidates, root.ResolveReference(&url.URL{Path: "/favicon.ico"}).String())
	for _, candidate := range candidates {
		resource, err := sites.Fetch(ctx, candidate, sourcecontext.FetchOptions{
			Accept: "image/png, image/webp, image/x-icon, image/*;q=0.8", MediaTypes: []string{"image/", "application/octet-stream"}, MaxBytes: maxIconBytes,
		})
		if err != nil {
			continue
		}
		content, err := encodeSiteIcon(ctx, resource.Body)
		if err == nil {
			return content, nil
		}
		if imageprepare.IsTemporary(err) {
			return nil, err
		}
	}
	return nil, errNoSiteIcon
}

type iconCandidate struct {
	source   string
	distance int
}

// iconCandidates lists the raster icons a page declares, closest to the size
// shown first. Drawings are left out: an SVG is a document, not a picture.
func iconCandidates(links []webhtml.LinkTag, pageURL *url.URL) []string {
	var found []iconCandidate
	for _, link := range links {
		if candidate, ok := iconCandidateForLink(link, pageURL); ok {
			found = append(found, candidate)
		}
	}
	slices.SortStableFunc(found, func(a, b iconCandidate) int { return cmp.Compare(a.distance, b.distance) })
	sources := make([]string, 0, maxIconCandidates)
	for _, item := range found[:min(len(found), maxIconCandidates)] {
		sources = append(sources, item.source)
	}
	return sources
}

func iconCandidateForLink(link webhtml.LinkTag, pageURL *url.URL) (iconCandidate, bool) {
	if link.Rel == "" || link.Href == "" {
		return iconCandidate{}, false
	}
	rel := strings.Fields(strings.ToLower(link.Rel))
	touch := slices.Contains(rel, "apple-touch-icon") || slices.Contains(rel, "apple-touch-icon-precomposed")
	if !touch && !slices.Contains(rel, "icon") {
		return iconCandidate{}, false
	}
	reference, err := url.Parse(strings.TrimSpace(link.Href))
	if err != nil {
		return iconCandidate{}, false
	}
	source := pageURL.ResolveReference(reference)
	if source.Scheme != "http" && source.Scheme != "https" || strings.Contains(link.Type, "svg") || strings.HasSuffix(strings.ToLower(source.Path), ".svg") {
		return iconCandidate{}, false
	}
	size := 32
	if touch {
		size = 180
	}
	if width, _, ok := strings.Cut(strings.ToLower(link.Sizes), "x"); ok {
		if declared, err := strconv.Atoi(width); err == nil {
			size = declared
		}
	}
	// Shrinking looks better than stretching.
	distance := size - iconSide
	if distance < 0 {
		distance *= -4
	}
	return iconCandidate{source.String(), distance}, true
}

// encodeSiteIcon decodes in the bounded worker before trusting pixels. Only
// re-encoded PNG bytes from the worker are stored.
func encodeSiteIcon(ctx context.Context, content []byte) ([]byte, error) {
	normalized, err := imageprepare.ToPNG(ctx, imageprepare.BackgroundCaller(), content, imageprepare.PNGOptions{
		AllowICO:  true,
		MinWidth:  minIconSide,
		MinHeight: minIconSide,
		MaxWidth:  maxIconPixels,
		MaxHeight: maxIconPixels,
		MaxPixels: maxIconPixels,
		FitWidth:  iconSide,
		FitHeight: iconSide,
	})
	if err != nil {
		if imageprepare.IsTemporary(err) {
			return nil, err
		}
		return nil, errNoSiteIcon
	}
	return normalized.PNG, nil
}
