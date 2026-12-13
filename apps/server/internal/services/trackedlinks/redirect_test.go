package trackedlinks

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

const mobileSafari = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1"

// Measure an uncached lookup and click write together against PostgreSQL.
// The request stays in process, so this excludes external network and TLS.
func BenchmarkTrackedRedirect(b *testing.B) {
	cfg := sharedConfig()
	svc, db, _ := newTestService(b, cfg)
	links, err := svc.Create(b.Context(), "ws-1", "user-1", "bench", []TrackedLinkInput{{Destination: "https://example.com/product"}})
	require.NoError(b, err)
	e := echo.New()
	closeResolver, err := RegisterRedirects(e, db, cfg, "")
	require.NoError(b, err)
	defer closeResolver()
	req := httptest.NewRequestWithContext(b.Context(), http.MethodGet, links[0].ShortURL, nil)
	req.Header.Set("User-Agent", mobileSafari)
	req.Header.Set("Referer", "https://news.example.org/post")
	b.ReportAllocs()
	for b.Loop() {
		res := httptest.NewRecorder()
		e.ServeHTTP(res, req)
		if res.Code != http.StatusFound {
			b.Fatalf("redirect returned %d", res.Code)
		}
	}
	n, err := db.NewSelect().Table("tracked_link_events").Count(b.Context())
	require.NoError(b, err)
	b.ReportMetric(float64(int64(b.N)-n), "missed_clicks")
}

func TestRedirectAndReport(t *testing.T) {
	t.Parallel()
	cfg := sharedConfig()
	svc, db, _ := newTestService(t, cfg)
	ctx := t.Context()
	const dest = "https://store.example.com/product?utm_source=launch#blue"
	links, err := svc.Create(ctx, "ws-1", "user-1", "request", []TrackedLinkInput{{Destination: dest, Campaign: "Launch"}})
	require.NoError(t, err)
	link := links[0]
	e := echo.New()
	closeResolver, err := RegisterRedirects(e, db, cfg, "", "https://app.example.org")
	require.NoError(t, err)
	defer closeResolver()
	e.Any("/*", func(c echo.Context) error { return c.String(http.StatusOK, "app") })
	hit := func(method, url, agent string) *httptest.ResponseRecorder {
		req := httptest.NewRequestWithContext(ctx, method, url, nil)
		req.Header.Set("User-Agent", agent)
		req.Header.Set("Referer", "https://m.news.example.co.uk/private?secret=1")
		req.Header.Set("CF-IPCountry", "GB")
		response := httptest.NewRecorder()
		e.ServeHTTP(response, req)
		return response
	}
	require.Equal(t, 200, hit("GET", "https://app.example.org/api", "").Code)
	require.Equal(t, 404, hit("GET", "https://unknown.example.org/"+link.Slug, "").Code)
	require.Equal(t, 404, hit("GET", "https://"+cfg.SharedHost+"/api/v1", "").Code)
	require.Equal(t, 405, hit("POST", link.ShortURL, "").Code)
	require.Equal(t, 302, hit("HEAD", link.ShortURL, mobileSafari).Code)
	require.Equal(t, 302, hit("GET", link.ShortURL, "Twitterbot/1.0").Code)
	res := hit("GET", link.ShortURL+"?next=ignored", mobileSafari)
	require.Equal(t, 302, res.Code)
	require.Equal(t, dest, res.Header().Get("Location"))
	require.Contains(t, res.Header().Get("Cache-Control"), "no-store")
	var stored string
	require.NoError(t, db.NewRaw("SELECT dimensions::text FROM tracked_link_events").Scan(ctx, &stored))
	require.NotContains(t, stored, "private")
	require.NotContains(t, stored, "Mozilla")
	require.NotContains(t, stored, "GB")
	f := ReportFilter{WorkspaceID: "ws-1", LinkID: link.ID, Days: 7}
	pending, err := Report(ctx, db, f)
	require.NoError(t, err)
	require.True(t, pending.Partial)
	// Editing the campaign before aggregation cannot reassign earlier clicks.
	_, err = db.ExecContext(ctx, "UPDATE tracked_links SET campaign='Follow-up'")
	require.NoError(t, err)
	require.NoError(t, Rollup(ctx, db))
	require.NoError(t, Rollup(ctx, db))
	out, err := Report(ctx, db, f)
	require.NoError(t, err)
	require.False(t, out.Partial)
	require.EqualValues(t, 1, out.Clicks)
	require.Len(t, out.Daily, 7)
	require.Len(t, out.Links, 1)
	require.EqualValues(t, 1, out.Links[0].Clicks)
	require.Contains(t, out.Breakdowns, LinkBreakdown{"campaign", "Launch", 1})
	for dim, value := range map[string]string{"referrer": "example.co.uk", "device": "Mobile", "browser": "Safari", "os": "iOS", "country": "Unknown"} {
		require.Contains(t, out.Breakdowns, LinkBreakdown{dim, value, 1})
	}
	// A broken event sink must not stop navigation. Once writes recover,
	// acknowledge the gap in the report instead of claiming a complete count.
	_, err = db.ExecContext(ctx, "ALTER TABLE tracked_link_events ADD CONSTRAINT reject_events CHECK (false)")
	require.NoError(t, err)
	res = hit("GET", link.ShortURL, mobileSafari)
	require.Equal(t, http.StatusFound, res.Code)
	require.Equal(t, dest, res.Header().Get("Location"))
	_, err = db.ExecContext(ctx, "ALTER TABLE tracked_link_events DROP CONSTRAINT reject_events")
	require.NoError(t, err)
	require.Equal(t, http.StatusFound, hit("GET", link.ShortURL, mobileSafari).Code)
	require.NoError(t, Rollup(ctx, db))
	recovered, err := Report(ctx, db, f)
	require.NoError(t, err)
	require.True(t, recovered.Partial)
	require.EqualValues(t, 2, recovered.Clicks)
	f.WorkspaceID = "ws-2"
	_, err = Report(ctx, db, f)
	require.ErrorIs(t, err, ErrNotFound)
	for status, code := range map[string]int{"paused": 410, "archived": 302} {
		_, err = db.ExecContext(ctx, "UPDATE tracked_links SET status=?", status)
		require.NoError(t, err)
		require.Equal(t, code, hit("HEAD", link.ShortURL, mobileSafari).Code)
	}
	_, err = db.ExecContext(ctx, "UPDATE tracked_links SET expires_at=now()")
	require.NoError(t, err)
	require.Equal(t, 410, hit("GET", link.ShortURL, mobileSafari).Code)
}

func TestPostResultsCountOncePerPostAndExcludeAddressesReusedAcrossPosts(t *testing.T) {
	t.Parallel()
	svc, db, _ := newTestService(t, sharedConfig())
	ctx := t.Context()
	links, err := svc.Create(ctx, "ws-1", "user-1", "post", []TrackedLinkInput{{Destination: "https://example.com/new"}})
	require.NoError(t, err)
	link := links[0]
	insert := func(row any) {
		t.Helper()
		_, err := db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}
	click := func() {
		_, err := db.ExecContext(ctx, "INSERT INTO tracked_link_events (link_id,dimensions) VALUES (?, '{}')", link.ID)
		require.NoError(t, err)
	}
	deliver := func(account string, pos int) {
		insert(&models.SocialAccount{ID: account, WorkspaceID: "ws-1", Slug: account, Platform: "x", AccountID: account, AccessTokenEnc: []byte("token"), IsActive: true})
		insert(&models.Rendition{ID: "r" + account, PublicationID: "post", SocialAccountID: account, TargetKey: account, Platform: "x", Profile: "short_text", Body: link.ShortURL, SettingsJSON: "{}", Status: "published", Position: pos})
	}
	insert(&models.Publication{ID: "post", WorkspaceID: "ws-1", CreatedByID: "user-1", Title: "Product launch", Status: "published", MetadataJSON: "{}", ReleasePlanJSON: "{}"})
	insert(&models.PublicationSegment{ID: "segment", PublicationID: "post", SettingsJSON: fmt.Sprintf(`{"tracked_links":[{"account_id":"a","link_id":%q,"short_url":%q},{"account_id":"b","link_id":%q,"short_url":%q}]}`, link.ID, link.ShortURL, link.ID, link.ShortURL)})
	click()
	deliver("a", 0)
	click()
	require.NoError(t, Rollup(ctx, db))
	f := ReportFilter{WorkspaceID: "ws-1", PublicationID: "post", Days: 30}
	report, err := Report(ctx, db, f)
	require.NoError(t, err)
	require.EqualValues(t, 1, report.Clicks)
	require.True(t, report.HasAttributableLinks)
	require.Len(t, report.Placements, 1)
	require.False(t, report.Placements[0].Shared)
	require.EqualValues(t, 2, report.Links[0].Clicks)
	require.Len(t, report.Network, 1)
	require.Nil(t, report.Network[0].Clicks)
	// A second account on the same post still counts each published click once.
	deliver("b", 1)
	click()
	require.NoError(t, Rollup(ctx, db))
	report, err = Report(ctx, db, f)
	require.NoError(t, err)
	require.EqualValues(t, 2, report.Clicks)
	require.True(t, report.HasAttributableLinks)
	require.Len(t, report.Placements, 2)
	for _, p := range report.Placements {
		require.True(t, p.Shared)
		require.Zero(t, p.Clicks, "no per-account credit")
	}
	var dayTotal, linkTotal int64
	for _, d := range report.Daily {
		dayTotal += d.Clicks
	}
	for _, b := range report.Breakdowns {
		if b.Dimension == "link" {
			linkTotal += b.Clicks
		}
	}
	require.EqualValues(t, 2, dayTotal)
	require.EqualValues(t, 2, linkTotal)

	// Removing a published post cannot make its address exclusive again.
	_, err = db.ExecContext(ctx, "DELETE FROM publications WHERE id='post'")
	require.NoError(t, err)
	insert(&models.Publication{ID: "later", WorkspaceID: "ws-1", CreatedByID: "user-1", Status: "published", MetadataJSON: "{}", ReleasePlanJSON: "{}"})
	insert(&models.PublicationSegment{ID: "later-segment", PublicationID: "later", SettingsJSON: fmt.Sprintf(`{"tracked_links":[{"account_id":"a","link_id":%q,"short_url":%q}]}`, link.ID, link.ShortURL)})
	insert(&models.Rendition{ID: "later-a", PublicationID: "later", SocialAccountID: "a", TargetKey: "a", Platform: "x", Profile: "short_text", Body: link.ShortURL, SettingsJSON: "{}", Status: "published"})
	f.PublicationID = "later"
	report, err = Report(ctx, db, f)
	require.NoError(t, err)
	require.Len(t, report.Placements, 1)
	require.True(t, report.Placements[0].Shared)
	require.Zero(t, report.Placements[0].Clicks)
	require.Zero(t, report.Clicks)
	require.False(t, report.HasAttributableLinks)
	require.Empty(t, report.Breakdowns)
}

func TestTargetSelectionAtBoundary(t *testing.T) {
	now := time.Now()
	link := models.TrackedLink{Destination: "first", NextDestination: "next", SwitchAt: &now}
	url, _ := selectTarget(link, now.Add(-time.Second))
	require.Equal(t, "first", url)
	url, _ = selectTarget(link, now)
	require.Equal(t, "next", url)
}

func TestBrandedHostRechecksAndFailsClosed(t *testing.T) {
	t.Parallel()
	cfg := sharedConfig()
	svc, db, verifier := newTestService(t, cfg)
	ctx := t.Context()
	const host = "go.studio.example.com"
	activate(t, svc, verifier, "ws-1", host)
	links, err := svc.Create(ctx, "ws-1", "user-1", "launch", []TrackedLinkInput{{Domain: host, Slug: "launch", Destination: "https://studio.example.com"}})
	require.NoError(t, err)
	e := echo.New()
	closeResolver, err := RegisterRedirects(e, db, cfg, "", "https://app.example.org")
	require.NoError(t, err)
	defer closeResolver()
	check := func(expected int) {
		req := httptest.NewRequestWithContext(ctx, "HEAD", links[0].ShortURL, nil)
		res := httptest.NewRecorder()
		e.ServeHTTP(res, req)
		require.Equal(t, expected, res.Code)
	}
	check(302)
	verifier.https = false
	svc.now = func() time.Time { return testNow.Add(14 * time.Hour) }
	require.NoError(t, svc.Sweep(ctx))
	check(302)
	svc.now = func() time.Time { return testNow.Add(38 * time.Hour) }
	require.NoError(t, svc.Sweep(ctx))
	check(404)
}

func TestLinkHostDoesNotShadowLogin(t *testing.T) {
	_, err := RegisterRedirects(echo.New(), nil, Config{SharedHost: "app.example.org"}, "", "https://app.example.org")
	require.Error(t, err)
}

func TestCertificateRequiresBrandedClaimAndLiveDNS(t *testing.T) {
	t.Parallel()
	cfg := sharedConfig()
	svc, db, dns := newTestService(t, cfg)
	const host = "news.studio.example"
	claim, err := svc.ManageDomain(t.Context(), "ws-1", "user-1", "add", host)
	require.NoError(t, err)
	e := echo.New()
	middleware.UseTrustedProxies(e, []string{"10.88.0.0/16"})
	r := &resolver{db: db, cfg: cfg, certificates: svc, apps: map[string]bool{"127.0.0.1": true}}
	e.Pre(r.serve)
	ask := func(addr string, forwarded ...string) int {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "http://"+addr+"/api/v1/internal/link-certificate?domain="+host, nil)
		req.RemoteAddr = "10.88.0.1:49152"
		for _, header := range forwarded {
			req.Header.Set(header, "203.0.113.1")
		}
		res := httptest.NewRecorder()
		e.ServeHTTP(res, req)
		return res.Code
	}
	const local = "127.0.0.1:8090"
	require.Equal(t, http.StatusForbidden, ask(local))
	dns.txt["_openpost."+host+"."] = claim.Challenge
	require.Equal(t, http.StatusForbidden, ask(local))
	dns.cname[host+"."] = cfg.CNAME + "."
	require.Equal(t, http.StatusNoContent, ask(local))
	require.Equal(t, http.StatusForbidden, ask(local, "X-Forwarded-For"))
	require.Equal(t, http.StatusForbidden, ask(local, "Forwarded"))
	require.Equal(t, http.StatusNotFound, ask(host))
	_, err = svc.ManageDomain(t.Context(), "ws-1", "user-1", "disable", host)
	require.NoError(t, err)
	require.Equal(t, http.StatusForbidden, ask(local))
}
