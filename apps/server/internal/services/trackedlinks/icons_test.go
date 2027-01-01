package trackedlinks

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/openpost/backend/internal/inflight"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/sourcecontext"
	"github.com/stretchr/testify/require"
)

type fakeResource struct {
	contentType string
	body        []byte
}

// fakeSites plays the public web and records what was asked.
type fakeSites struct {
	mu        sync.Mutex
	resources map[string]fakeResource
	asked     []string
}

func (f *fakeSites) Fetch(_ context.Context, rawURL string, options sourcecontext.FetchOptions) (sourcecontext.Resource, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.asked = append(f.asked, rawURL)
	found, ok := f.resources[rawURL]
	if !ok {
		return sourcecontext.Resource{}, &sourcecontext.StatusError{Code: 404}
	}
	if int64(len(found.body)) > options.MaxBytes {
		return sourcecontext.Resource{}, sourcecontext.ErrResponseTooLarge
	}
	address, err := url.Parse(rawURL)
	return sourcecontext.Resource{URL: address, ContentType: found.contentType, Body: found.body}, err
}

func pngOf(t *testing.T, width, height int) []byte {
	t.Helper()
	picture := image.NewRGBA(image.Rect(0, 0, width, height))
	for x := range width {
		for y := range height {
			picture.Set(x, y, color.RGBA{R: 200, G: uint8(x), B: uint8(y), A: 255})
		}
	}
	var out bytes.Buffer
	require.NoError(t, png.Encode(&out, picture))
	return out.Bytes()
}

func TestReadSiteIconAdmitsOnlySmallRasterPictures(t *testing.T) {
	t.Parallel()
	page := func(head string) fakeResource {
		return fakeResource{"text/html", []byte("<html><head>" + head + "</head></html>")}
	}
	const root = "https://shop.example/"
	for name, test := range map[string]struct {
		resources map[string]fakeResource
		side      int
	}{
		"declared icon nearest the shown size": {map[string]fakeResource{
			root:              page(`<link rel="icon" sizes="16x16" href="/16.png"><link rel="shortcut icon" sizes="96x96" href="/96.png"><link rel="icon" sizes="512x512" href="/512.png">`),
			root + "96.png":   {"image/png", pngOf(t, 96, 96)},
			root + "16.png":   {"image/png", pngOf(t, 16, 16)},
			root + "512.png":  {"image/png", pngOf(t, 512, 512)},
			root + "none.ico": {"image/png", nil},
		}, 64},
		"favicon when the page cannot be read": {map[string]fakeResource{root + "favicon.ico": {"image/x-icon", pngOf(t, 32, 32)}}, 32},
		"a drawing is never used":              {map[string]fakeResource{root: page(`<link rel="icon" href="/logo.svg">`), root + "logo.svg": {"image/svg+xml", []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`)}}, 0},
		"a page called an image":               {map[string]fakeResource{root + "favicon.ico": {"image/png", []byte("<html><script>alert(1)</script></html>")}}, 0},
		"too many bytes":                       {map[string]fakeResource{root + "favicon.ico": {"image/png", append(pngOf(t, 32, 32), make([]byte, maxIconBytes)...)}}, 0},
		"too many pixels":                      {map[string]fakeResource{root + "favicon.ico": {"image/png", pngOf(t, 1100, 1100)}}, 0},
		"a tracking pixel":                     {map[string]fakeResource{root + "favicon.ico": {"image/png", pngOf(t, 1, 1)}}, 0},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			content, err := readSiteIcon(t.Context(), &fakeSites{resources: test.resources}, "shop.example")
			if test.side == 0 {
				require.ErrorIs(t, err, errNoSiteIcon)
				return
			}
			require.NoError(t, err)
			decoded, format, err := image.DecodeConfig(bytes.NewReader(content))
			require.NoError(t, err)
			require.Equal(t, "png", format)
			require.Equal(t, test.side, decoded.Width)
		})
	}
}

// The guarded loader is the one production uses. Literal addresses need no DNS.
func TestSiteIconsNeverReachPrivateAddresses(t *testing.T) {
	t.Parallel()
	service := NewService(nil, Config{})
	for _, host := range []string{"127.0.0.1", "10.0.0.8", "169.254.169.254", "192.168.1.1"} {
		_, err := service.sites.Fetch(t.Context(), "https://"+host+"/favicon.ico", sourcecontext.FetchOptions{MediaTypes: []string{"image/"}})
		require.ErrorIs(t, err, sourcecontext.ErrURLNotPublic, host)
	}
}

func TestSiteIconsAreSharedRememberedAndScoped(t *testing.T) {
	t.Parallel()
	service, db, _ := newTestService(t, Config{SharedHost: "go.example.net"})
	now := testNow
	service.now = func() time.Time { return now }
	sites := &fakeSites{resources: map[string]fakeResource{"https://shop.example.com/favicon.ico": {"image/png", pngOf(t, 48, 48)}}}
	service.sites = sites
	_, err := db.ExecContext(t.Context(), "ALTER TABLE link_site_icons ALTER COLUMN check_after SET DEFAULT '2026-01-01'")
	require.NoError(t, err)
	_, err = service.Create(t.Context(), "ws-1", "user-1", "r1", []TrackedLinkInput{
		{Destination: "https://Shop.example.com/cups?token=private"}, {Destination: "https://shop.example.com/mugs"}, {Destination: "https://plain.example.com/"},
	})
	require.NoError(t, err)
	icons := func() map[string]string {
		library, err := service.Library(t.Context(), "ws-1", ListOptions{}, false)
		require.NoError(t, err)
		out := map[string]string{}
		for _, link := range library.Links {
			out[link.Destination] = link.IconURL
		}
		return out
	}
	require.Empty(t, icons()["https://shop.example.com/mugs"])

	require.NoError(t, service.Sweep(t.Context()))
	shown := icons()
	require.Contains(t, shown["https://shop.example.com/mugs"], "/api/v1/workspaces/ws-1/links/icons/shop.example.com?v=")
	require.Equal(t, shown["https://shop.example.com/mugs"], shown["https://Shop.example.com/cups?token=private"])
	require.Empty(t, shown["https://plain.example.com/"])
	require.Len(t, sites.asked, 4, "each host is asked for its page and favicon once")
	require.NotContains(t, strings.Join(sites.asked, " "), "private")

	icon, err := service.SiteIcon(t.Context(), "ws-1", "shop.example.com")
	require.NoError(t, err)
	require.NotEmpty(t, icon.PNG)
	_, err = service.SiteIcon(t.Context(), "ws-2", "shop.example.com")
	require.ErrorIs(t, err, ErrNotFound, "another Workspace cannot learn that somebody links here")

	require.NoError(t, service.Sweep(t.Context()))
	require.Len(t, sites.asked, 4, "a hit and a miss are both remembered")

	now = now.Add(iconMissLifetime)
	require.NoError(t, service.Sweep(t.Context()))
	require.Len(t, sites.asked, 6, "only the miss is due again")

	sites.resources = nil
	now = now.Add(iconLifetime)
	require.NoError(t, service.Sweep(t.Context()))
	require.Equal(t, shown["https://shop.example.com/mugs"], icons()["https://shop.example.com/mugs"], "a site that is down keeps its icon")

	_, err = db.ExecContext(t.Context(), "DELETE FROM tracked_links")
	require.NoError(t, err)
	now = now.Add(iconLifetime)
	require.NoError(t, service.Sweep(t.Context()))
	left, err := db.NewSelect().Table("link_site_icons").Count(t.Context())
	require.NoError(t, err)
	require.Zero(t, left)
}

func TestCanceledSweepDoesNotRecordAMiss(t *testing.T) {
	t.Parallel()
	service, _, _ := newTestService(t, Config{})
	ctx, cancel := context.WithCancel(t.Context())
	service.sites = &fakeSites{}
	cancel()
	require.True(t, errors.Is(service.refreshSiteIcon(ctx, "shop.example.com", testNow), context.Canceled))
}

func TestReadSiteIconAcceptsAVIF(t *testing.T) {
	avifData, err := os.ReadFile(filepath.Join("..", "themes", "testdata", "valid-rotated.avif"))
	require.NoError(t, err)
	sites := &fakeSites{resources: map[string]fakeResource{
		"https://avif.example/favicon.ico": {contentType: "image/avif", body: avifData},
	}}
	content, err := readSiteIcon(t.Context(), sites, "avif.example")
	require.NoError(t, err)
	require.NotEmpty(t, content)
}

func TestBusyImageWorkerDoesNotRecordThreeDaySiteIconMiss(t *testing.T) {
	service, db, _ := newTestService(t, Config{})
	now := testNow
	service.now = func() time.Time { return now }

	icon := pngOf(t, 64, 64)
	const hosts = 10
	resources := make(map[string]fakeResource, hosts)
	hostNames := make([]string, hosts)
	for i := range hosts {
		host := "busy-" + string(rune('a'+i)) + ".example.com"
		hostNames[i] = host
		resources["https://"+host+"/favicon.ico"] = fakeResource{contentType: "image/png", body: icon}
		_, err := db.ExecContext(t.Context(), "INSERT INTO link_site_icons (host, check_after) VALUES (?, ?)", host, now.Add(-time.Minute))
		require.NoError(t, err)
	}
	service.sites = &fakeSites{resources: resources}

	// BackgroundCaller allows 1 running + 4 queued workers (5 total). Launching
	// 10 simultaneous icon refreshes guarantees some hit inflight.ErrBusy.
	errs := make([]error, hosts)
	var wg sync.WaitGroup
	for i, host := range hostNames {
		wg.Go(func() {
			errs[i] = service.refreshSiteIcon(t.Context(), host, now)
		})
	}
	wg.Wait()

	sawBusy := false
	for i, err := range errs {
		if !errors.Is(err, inflight.ErrBusy) {
			require.NoError(t, err)
			continue
		}
		sawBusy = true
		var checkAfter time.Time
		require.NoError(t, db.NewRaw("SELECT check_after FROM link_site_icons WHERE host = ?", hostNames[i]).Scan(t.Context(), &checkAfter))
		require.True(t, checkAfter.Before(now), "busy icon worker must not push %s out by 3 days (got %v)", hostNames[i], checkAfter)
	}
	require.True(t, sawBusy, "expected at least one concurrent background icon refresh to hit inflight.ErrBusy")
}

func TestLibraryShowsDailyClicksAndWhereALinkWasUsed(t *testing.T) {
	t.Parallel()
	service, db, _ := newTestService(t, Config{SharedHost: "go.example.net"})
	links, err := service.Create(t.Context(), "ws-1", "user-1", "r1", []TrackedLinkInput{{Destination: "https://shop.example.com/a"}, {Destination: "https://shop.example.com/b"}})
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Publication{ID: "pub-1", WorkspaceID: "ws-1", CreatedByID: "user-1", Status: "published", MetadataJSON: "{}", ReleasePlanJSON: "{}"}).Exec(t.Context())
	require.NoError(t, err)
	for _, statement := range []string{
		`INSERT INTO tracked_link_rollups (link_id,day,published,dimension,label,clicks,partial,updated_at) VALUES
   (?0,(now() AT TIME ZONE 'UTC')::date,true,'total','',4,false,now()),(?0,(now() AT TIME ZONE 'UTC')::date,false,'total','',2,false,now()),
   (?0,(now() AT TIME ZONE 'UTC')::date-29,false,'total','',3,false,now()),(?0,(now() AT TIME ZONE 'UTC')::date-30,false,'total','',50,false,now()),
   (?0,(now() AT TIME ZONE 'UTC')::date,true,'device','mobile',6,false,now())`,
		`INSERT INTO tracked_link_placements (link_id,publication_id,rendition_id,account_id,platform,revision) VALUES
   (?0,'pub-1','r-1','a-1','x',1),(?0,'pub-1','r-2','a-2','bluesky',1)`,
	} {
		_, err = db.ExecContext(t.Context(), statement, links[0].ID)
		require.NoError(t, err)
	}
	library, err := service.Library(t.Context(), "ws-1", ListOptions{}, false)
	require.NoError(t, err)
	byID := map[string]TrackedLink{}
	for _, link := range library.Links {
		byID[link.ID] = link
	}
	used, idle := byID[links[0].ID], byID[links[1].ID]
	require.Len(t, used.Trend, 30)
	require.EqualValues(t, 3, used.Trend[0])
	require.EqualValues(t, 6, used.Trend[29])
	require.EqualValues(t, 9, used.Clicks)
	require.Equal(t, 1, used.Posts)
	require.Equal(t, []string{"bluesky", "x"}, used.Platforms)
	require.Empty(t, idle.Trend)
	require.Zero(t, idle.Posts)

	report, err := Report(t.Context(), db, ReportFilter{WorkspaceID: "ws-1", LinkID: links[0].ID, Days: 30})
	require.NoError(t, err)
	require.EqualValues(t, 50, *report.PreviousClicks)
}

type observingSites struct {
	onFetch func(ctx context.Context, rawURL string)
}

func (o observingSites) Fetch(ctx context.Context, rawURL string, _ sourcecontext.FetchOptions) (sourcecontext.Resource, error) {
	if o.onFetch != nil {
		o.onFetch(ctx, rawURL)
	}
	return sourcecontext.Resource{}, &sourcecontext.StatusError{Code: 404}
}

func TestRefreshSiteIconsAdvancesCheckAfterBeforeFetch(t *testing.T) {
	t.Parallel()
	service, db, _ := newTestService(t, Config{SharedHost: "go.example.net"})
	now := testNow
	service.now = func() time.Time { return now }
	_, err := db.ExecContext(t.Context(), "ALTER TABLE link_site_icons ALTER COLUMN check_after SET DEFAULT '2026-01-01'")
	require.NoError(t, err)
	_, err = service.Create(t.Context(), "ws-1", "user-1", "r1", []TrackedLinkInput{
		{Destination: "https://crash.example/page"},
	})
	require.NoError(t, err)

	var observedCheckAfter time.Time
	var fetched bool
	service.sites = observingSites{onFetch: func(ctx context.Context, rawURL string) {
		if fetched || rawURL != "https://crash.example/" {
			return
		}
		fetched = true
		require.NoError(t, db.NewRaw("SELECT check_after FROM link_site_icons WHERE host = ?", "crash.example").Scan(ctx, &observedCheckAfter))
	}}
	require.NoError(t, service.Sweep(t.Context()))
	require.True(t, fetched)
	require.True(t, observedCheckAfter.After(now), "check_after (%s) must advance past %s before fetching", observedCheckAfter, now)
}

func TestInterruptedSweepIsRepeatedWithinTwoHours(t *testing.T) {
	t.Parallel()
	service, db, _ := newTestService(t, Config{SharedHost: "go.example.net"})
	now := testNow
	service.now = func() time.Time { return now }
	_, err := db.ExecContext(t.Context(), "ALTER TABLE link_site_icons ALTER COLUMN check_after SET DEFAULT '2026-01-01'")
	require.NoError(t, err)
	_, err = service.Create(t.Context(), "ws-1", "user-1", "r1", []TrackedLinkInput{{Destination: "https://shop.example/"}})
	require.NoError(t, err)

	ctx, stop := context.WithCancel(t.Context())
	fetches := 0
	service.sites = observingSites{onFetch: func(context.Context, string) { fetches++; stop() }}
	require.Error(t, service.refreshSiteIcons(ctx))
	require.Positive(t, fetches)

	sites := &fakeSites{}
	service.sites = sites
	now = testNow.Add(30 * time.Minute)
	require.NoError(t, service.refreshSiteIcons(t.Context()))
	require.Empty(t, sites.asked, "another worker may still be looking")
	now = testNow.Add(2 * time.Hour)
	require.NoError(t, service.refreshSiteIcons(t.Context()))
	require.NotEmpty(t, sites.asked)
}

func TestReadSiteIconHandlesUnclosedFormattingTagsWithoutDOM(t *testing.T) {
	t.Parallel()
	var page strings.Builder
	page.WriteString("<html><head><p>")
	for i := range 250 {
		fmt.Fprintf(&page, "<b a%d>", i)
	}
	for range 400 {
		page.WriteString("<p>x")
	}
	page.WriteString(`<link rel="icon" sizes="64x64" href="/ok.png"></head></html>`)
	require.Less(t, page.Len(), 20<<10)

	sites := &fakeSites{resources: map[string]fakeResource{
		"https://shop.example/":       {"text/html", []byte(page.String())},
		"https://shop.example/ok.png": {"image/png", pngOf(t, 64, 64)},
	}}
	content, err := readSiteIcon(t.Context(), sites, "shop.example")
	require.NoError(t, err)
	require.NotEmpty(t, content)
}

type probeObservingVerifier struct {
	*fakeVerifier
	onProbe func(ctx context.Context, target string)
}

func (v probeObservingVerifier) FetchProbe(ctx context.Context, target string) (string, error) {
	if v.onProbe != nil {
		v.onProbe(ctx, target)
	}
	return v.fakeVerifier.FetchProbe(ctx, target)
}

func TestRecheckDomainsAdvancesCheckedAtBeforeProbe(t *testing.T) {
	t.Parallel()
	service, db, verifier := newTestService(t, sharedConfig())
	activate(t, service, verifier, "ws-1", "brand.studio.example")
	checkTime := testNow.Add(14 * time.Hour)
	service.now = func() time.Time { return checkTime }

	var observedCheckedAt *time.Time
	var probed bool
	service.verifier = probeObservingVerifier{
		fakeVerifier: verifier,
		onProbe: func(ctx context.Context, _ string) {
			probed = true
			require.NoError(t, db.NewRaw("SELECT checked_at FROM tracked_link_domains WHERE hostname = ?", "brand.studio.example").Scan(ctx, &observedCheckedAt))
		},
	}
	require.NoError(t, service.Sweep(t.Context()))
	require.True(t, probed)
	require.NotNil(t, observedCheckedAt)
	require.Equal(t, checkTime.UTC(), observedCheckedAt.UTC(), "checked_at must advance before probing")
}
