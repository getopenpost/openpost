package trackedlinks

import (
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"image"
	_ "image/gif" // Site icons use every web image format.
	_ "image/jpeg"
	"image/png"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/PuerkitoBio/goquery"
	"github.com/disintegration/imaging"
	"github.com/openpost/backend/internal/mediacodec/ico"
	"github.com/openpost/backend/internal/services/sourcecontext"
	"github.com/uptrace/bun"
	_ "golang.org/x/image/webp" // registers WebP for image.Decode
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
	if err := s.db.NewRaw("SELECT host FROM link_site_icons WHERE check_after <= ? ORDER BY check_after, host LIMIT ?", now, iconBatch).Scan(ctx, &hosts); err != nil {
		return fmt.Errorf("read due site icons: %w", err)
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
		if document, parseErr := goquery.NewDocumentFromReader(bytes.NewReader(page.Body)); parseErr == nil {
			candidates = iconCandidates(document, page.URL)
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
		if content, err := encodeSiteIcon(resource.Body); err == nil {
			return content, nil
		}
	}
	return nil, errNoSiteIcon
}

// iconCandidates lists the raster icons a page declares, closest to the size
// shown first. Drawings are left out: an SVG is a document, not a picture.
func iconCandidates(document *goquery.Document, pageURL *url.URL) []string {
	type candidate struct {
		source   string
		distance int
	}
	var found []candidate
	document.Find("link[rel][href]").Each(func(_ int, selection *goquery.Selection) {
		rel := strings.Fields(strings.ToLower(selection.AttrOr("rel", "")))
		touch := slices.Contains(rel, "apple-touch-icon") || slices.Contains(rel, "apple-touch-icon-precomposed")
		if !touch && !slices.Contains(rel, "icon") {
			return
		}
		reference, err := url.Parse(strings.TrimSpace(selection.AttrOr("href", "")))
		if err != nil {
			return
		}
		source := pageURL.ResolveReference(reference)
		if source.Scheme != "http" && source.Scheme != "https" || strings.Contains(selection.AttrOr("type", ""), "svg") || strings.HasSuffix(strings.ToLower(source.Path), ".svg") {
			return
		}
		size := 32
		if touch {
			size = 180
		}
		if width, _, ok := strings.Cut(strings.ToLower(selection.AttrOr("sizes", "")), "x"); ok {
			if declared, err := strconv.Atoi(width); err == nil {
				size = declared
			}
		}
		// Shrinking looks better than stretching.
		distance := size - iconSide
		if distance < 0 {
			distance *= -4
		}
		found = append(found, candidate{source.String(), distance})
	})
	slices.SortStableFunc(found, func(a, b candidate) int { return cmp.Compare(a.distance, b.distance) })
	sources := make([]string, 0, maxIconCandidates)
	for _, item := range found[:min(len(found), maxIconCandidates)] {
		sources = append(sources, item.source)
	}
	return sources
}

// encodeSiteIcon decodes before it trusts. Only pixels drawn here are stored.
func encodeSiteIcon(content []byte) ([]byte, error) {
	isIcon := bytes.HasPrefix(content, []byte{0, 0, 1, 0})
	var config image.Config
	var err error
	if isIcon {
		config, err = ico.DecodeConfig(content)
	} else {
		config, _, err = image.DecodeConfig(bytes.NewReader(content))
	}
	if err != nil || min(config.Width, config.Height) < minIconSide || max(config.Width, config.Height) > maxIconPixels || config.Width*config.Height > maxIconPixels {
		return nil, errNoSiteIcon
	}
	var decoded image.Image
	if isIcon {
		decoded, err = ico.Decode(content)
	} else {
		decoded, _, err = image.Decode(bytes.NewReader(content))
	}
	if err != nil {
		return nil, errNoSiteIcon
	}
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, imaging.Fit(decoded, iconSide, iconSide, imaging.Lanczos)); err != nil {
		return nil, err
	}
	return encoded.Bytes(), nil
}
