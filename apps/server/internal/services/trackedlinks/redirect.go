package trackedlinks

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math/rand/v2"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"sync/atomic"
	"time"

	"github.com/labstack/echo/v4"
	"github.com/mileusna/useragent"
	"github.com/openpost/backend/internal/models"
	"github.com/oschwald/maxminddb-golang/v2"
	"github.com/uptrace/bun"
	"golang.org/x/net/publicsuffix"
)

type resolver struct {
	db           *bun.DB
	cfg          Config
	apps         map[string]bool
	geo          *maxminddb.Reader
	certificates *Service
	writers      chan struct{}
	missed       atomic.Int64
}

// RegisterRedirects separates short hosts from the app before sessions, request
// logging, SPA fallback or API middleware run. Trust proxy IPs only via Echo.
func RegisterRedirects(e *echo.Echo, db *bun.DB, cfg Config, countryDB string, appURLs ...string) (func(), error) {
	if cfg.SharedHost == "" && cfg.CNAME == "" {
		return func() {}, nil
	}
	r := &resolver{db: db, cfg: cfg, apps: map[string]bool{"localhost": true, "127.0.0.1": true, "::1": true}, writers: make(chan struct{}, 8)}
	for _, raw := range appURLs {
		if u, err := url.Parse(raw); err == nil && u.Hostname() != "" {
			r.apps[strings.ToLower(u.Hostname())] = true
		}
	}
	for _, host := range []string{cfg.SharedHost, cfg.CNAME} {
		if host == "" {
			continue
		}
		name, err := normalizeHost(host)
		if err != nil || name != host || !publicHostname(name) || r.apps[name] {
			return nil, fmt.Errorf("short link host %q must be a dedicated public hostname", host)
		}
	}
	if countryDB != "" {
		geo, err := maxminddb.Open(countryDB)
		if err != nil {
			return nil, fmt.Errorf("open short link country database: %w", err)
		}
		r.geo = geo
	}
	if cfg.CNAME != "" {
		r.certificates = NewService(db, cfg)
	}
	e.Pre(r.serve)
	return r.close, nil
}

func (r *resolver) close() {
	if r.geo != nil {
		_ = r.geo.Close()
	}
}

func (r *resolver) serve(next echo.HandlerFunc) echo.HandlerFunc {
	return func(c echo.Context) error {
		req := c.Request()
		host := req.Host
		if h, _, err := net.SplitHostPort(host); err == nil {
			host = h
		}
		host = strings.TrimSuffix(strings.ToLower(host), ".")
		if host == "127.0.0.1" && req.URL.Path == "/api/v1/internal/link-certificate" && r.certificates != nil {
			return r.certificates.certificatePermission(c)
		}
		if r.apps[host] {
			return next(c)
		}
		return r.redirect(c, host)
	}
}

func (r *resolver) redirect(c echo.Context, host string) error {
	req := c.Request()
	headers := c.Response().Header()
	headers.Set("Cache-Control", "private, no-store")
	headers.Set("Referrer-Policy", "no-referrer")
	headers.Set("X-Robots-Tag", "noindex")
	if req.Method != http.MethodGet && req.Method != http.MethodHead {
		headers.Set("Allow", "GET, HEAD")
		return c.NoContent(http.StatusMethodNotAllowed)
	}
	if r.cfg.CNAME != "" && strings.HasPrefix(req.URL.Path, ProbePathPrefix) {
		ctx, cancel := context.WithTimeout(req.Context(), time.Second)
		defer cancel()
		body, ok, err := ProbeResponse(ctx, r.db, host, req.URL.Path)
		if err != nil {
			return c.NoContent(http.StatusServiceUnavailable)
		}
		if !ok {
			return c.NoContent(http.StatusNotFound)
		}
		return c.String(http.StatusOK, body)
	}
	slug := strings.TrimPrefix(req.URL.Path, "/")
	shared := host == r.cfg.SharedHost && host != ""
	if (!shared && r.cfg.CNAME == "") || slug == "" || len(slug) > 128 || strings.Contains(slug, "/") || req.URL.RawPath != "" {
		return c.NoContent(http.StatusNotFound)
	}
	return r.resolve(c, host, slug, shared)
}
func (r *resolver) resolve(c echo.Context, host, slug string, shared bool) error {
	req := c.Request()
	var row models.TrackedLink
	ctx, cancel := context.WithTimeout(req.Context(), time.Second)
	defer cancel()
	q := r.db.NewSelect().Model(&row).Column("id", "status", "destination", "expires_at", "switch_at", "next_destination", "targets", "revision", "campaign").
		Where("link.domain=? AND link.slug=?", host, slug)
	if !shared {
		q = q.Where("EXISTS (SELECT 1 FROM tracked_link_domains d WHERE d.hostname=link.domain AND d.workspace_id=link.workspace_id AND d.status='active')")
	}
	err := q.Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return c.NoContent(http.StatusNotFound)
	}
	if err != nil {
		return c.NoContent(http.StatusServiceUnavailable)
	}
	now := time.Now()
	if row.Status == models.TrackedLinkPaused || (row.ExpiresAt != nil && !now.Before(*row.ExpiresAt)) {
		return c.NoContent(http.StatusGone)
	}
	dest, target := selectTarget(row, now)
	if req.Method == http.MethodGet {
		if dims := clickDimensions(req); dims != nil {
			dims["country"] = r.country(c.RealIP())
			if row.Campaign != "" {
				dims["campaign"] = row.Campaign
			}
			dims["target"] = fmt.Sprintf("v%d · %s", row.Revision, target)
			r.record(req.Context(), row.ID, dims)
		}
	}
	c.Response().Header().Set("Location", dest)
	return c.NoContent(http.StatusFound)
}

func selectTarget(row models.TrackedLink, now time.Time) (string, string) {
	if row.SwitchAt != nil && !now.Before(*row.SwitchAt) {
		return row.NextDestination, "Scheduled"
	}
	total := 0
	for _, t := range row.Targets {
		total += t.Weight
	}
	if total > 0 {
		choice := rand.IntN(total) //nolint:gosec // It only shares visitors between addresses.
		for i, t := range row.Targets {
			choice -= t.Weight
			if choice < 0 {
				return t.URL, fmt.Sprintf("Target %d", i+1)
			}
		}
	}
	return row.Destination, "Original"
}

// Never let a slow analytics insert starve the redirect lookup. A failure is
// reported once per minute and marks recent results as potentially incomplete.
func (r *resolver) record(parent context.Context, id string, dims map[string]string) {
	now := time.Now().Unix()
	last := r.missed.Load()
	select {
	case r.writers <- struct{}{}:
		defer func() { <-r.writers }()
		data, _ := json.Marshal(dims)
		ctx, cancel := context.WithTimeout(parent, 40*time.Millisecond)
		defer cancel()
		if _, err := r.db.ExecContext(ctx, "INSERT INTO tracked_link_events(link_id,dimensions,partial) VALUES (?,?::jsonb,?)", id, string(data), last > now-60); err == nil {
			return
		}
	default:
	}
	if last < now-60 && r.missed.CompareAndSwap(last, now) {
		slog.Warn("Short link analytics writes dropped")
	}
}

func (r *resolver) country(ip string) string {
	if r.geo != nil {
		if address, err := netip.ParseAddr(ip); err == nil {
			var result struct {
				Country struct {
					Code string `maxminddb:"iso_code"`
				} `maxminddb:"country"`
			}
			if r.geo.Lookup(address.Unmap()).Decode(&result) == nil && len(result.Country.Code) == 2 {
				return result.Country.Code
			}
		}
	}
	return "Unknown"
}

func clickDimensions(req *http.Request) map[string]string {
	raw := req.UserAgent()
	if len(raw) > 1024 {
		raw = raw[:1024]
	}
	hint := strings.ToLower(raw + " " + req.Header.Get("Sec-Purpose") + " " + req.Header.Get("Purpose") + " " + req.Header.Get("X-Moz"))
	for _, term := range []string{"bot", "spider", "crawler", "prefetch", "prerender", "preview", "facebookexternalhit", "facebot", "whatsapp/", "slack-imgproxy", "headlesschrome", "linkedinbot", "meta-externalagent", "google-inspectiontool"} {
		if strings.Contains(hint, term) {
			return nil
		}
	}
	ua := useragent.Parse(raw)
	if ua.Bot {
		return nil
	}
	// Some parsers fall back to the original agent for unknown clients.
	browser := "Unknown"
	switch ua.Name {
	case "Chrome", "Safari", "Firefox", "Edge", "Opera", "Opera Mini", "Opera Touch", "Samsung Browser", "Samsung Internet", "Internet Explorer", "Android browser", "Facebook", "Instagram", "TikTok", "Yandex Browser", "Vivaldi", "DuckDuckGo", "Brave", "Chromium", "Huawei Browser", "Miui Browser":
		browser = ua.Name
	}
	os := "Unknown"
	switch ua.OS {
	case "Windows", "macOS", "Mac OS X", "iOS", "iPadOS", "Android", "Linux", "Chrome OS", "ChromeOS", "Windows Phone", "BlackBerry":
		os = ua.OS
	}
	device := "Unknown"
	switch {
	case ua.Tablet:
		device = "Tablet"
	case ua.Mobile:
		device = "Mobile"
	case ua.Desktop:
		device = "Desktop"
	}
	return map[string]string{"referrer": referringDomain(req), "browser": browser, "os": os, "device": device}
}

func referringDomain(req *http.Request) string {
	ref := "Direct / unknown"
	if raw := req.Referer(); len(raw) > 0 && len(raw) <= 4096 {
		if u, err := url.Parse(raw); err == nil && (u.Scheme == "http" || u.Scheme == "https") {
			if host, err := normalizeHost(u.Hostname()); err == nil && publicHostname(host) {
				if domain, err := publicsuffix.EffectiveTLDPlusOne(host); err == nil {
					ref = domain
				}
			}
		}
	}
	return ref
}
