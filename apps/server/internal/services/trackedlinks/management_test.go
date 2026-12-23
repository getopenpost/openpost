package trackedlinks

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

var testNow = time.Date(2026, time.December, 13, 12, 0, 0, 0, time.UTC)

// fakeVerifier plays DNS and the public web for one hostname.
type fakeVerifier struct {
	db    *bun.DB
	txt   map[string]string
	cname map[string]string
	https bool
}

func (v *fakeVerifier) LookupTXT(_ context.Context, name string) ([]string, error) {
	if value, ok := v.txt[name]; ok {
		return []string{"unrelated", value}, nil
	}
	return nil, errors.New("no such host")
}

func (v *fakeVerifier) LookupCNAME(_ context.Context, name string) (string, error) {
	if value, ok := v.cname[name]; ok {
		return value, nil
	}
	return name, nil
}

func (v *fakeVerifier) FetchProbe(ctx context.Context, url string) (string, error) {
	if !v.https {
		return "", errors.New("certificate is not ready")
	}
	host, path, _ := strings.Cut(strings.TrimPrefix(url, "https://"), "/")
	body, found, err := ProbeResponse(ctx, v.db, host, "/"+path)
	if err != nil || !found {
		return "", fmt.Errorf("probe not found: %w", err)
	}
	return body, nil
}

func newTestService(t testing.TB, cfg Config) (*Service, *bun.DB, *fakeVerifier) {
	t.Helper()
	db := testdb.New(t)
	for _, statement := range []string{
		`INSERT INTO users (id, email) VALUES ('user-1', 'links@example.test')`,
		`INSERT INTO organizations (id, name, created_by) VALUES ('org-1', 'Links', 'user-1')`,
		`INSERT INTO workspaces (id, organization_id, name) VALUES ('ws-1', 'org-1', 'One'), ('ws-2', 'org-1', 'Two')`,
	} {
		_, err := db.ExecContext(t.Context(), statement)
		require.NoError(t, err)
	}
	service := NewService(db, cfg)
	service.now = func() time.Time { return testNow }
	service.sites = nil // Tests never read the public web.
	verifier := &fakeVerifier{db: db, txt: map[string]string{}, cname: map[string]string{}}
	service.verifier = verifier
	return service, db, verifier
}

func sharedConfig() Config {
	return Config{SharedHost: "opn.example.net", CNAME: "links.example.net", Hosted: true}
}

func activate(t *testing.T, service *Service, verifier *fakeVerifier, workspaceID, hostname string) {
	t.Helper()
	domain, err := service.ManageDomain(t.Context(), workspaceID, "user-1", "add", hostname)
	require.NoError(t, err)
	verifier.txt["_openpost."+hostname+"."] = domain.Challenge
	verifier.cname[hostname+"."] = "links.example.net."
	verifier.https = true
	_, err = service.ManageDomain(t.Context(), workspaceID, "user-1", "verify", hostname)
	require.NoError(t, err)
}

func TestCreateIsAtomicIdempotentAndOrdered(t *testing.T) {
	t.Parallel()
	service, db, _ := newTestService(t, sharedConfig())
	ctx := t.Context()
	inputs := []TrackedLinkInput{
		{Destination: "https://studio.example.com/a?x=1#top", Title: " Launch ", Campaign: "spring", Tags: []string{"News", "news", " bio "}},
		{Destination: "https://studio.example.com/b", Targets: []models.TrackedLinkTarget{{URL: "https://studio.example.com/b", Weight: 70}, {URL: "https://studio.example.com/c", Weight: 30}}},
	}
	// Concurrent retries of one request must produce one batch.
	results := make([][]TrackedLink, 4)
	failures := make([]error, len(results))
	var group sync.WaitGroup
	for index := range results {
		group.Add(1)
		go func() {
			defer group.Done()
			results[index], failures[index] = service.Create(ctx, "ws-1", "user-1", "request-1", inputs)
		}()
	}
	group.Wait()
	for index := range results {
		require.NoError(t, failures[index])
		require.Equal(t, results[0], results[index])
	}
	links := results[0]
	require.Len(t, links, 2)
	require.Equal(t, "https://studio.example.com/a?x=1#top", links[0].Destination)
	require.Equal(t, "Launch", links[0].Title)
	require.Equal(t, []string{"News", "bio"}, links[0].Tags)
	require.Equal(t, "https://opn.example.net/"+links[0].Slug, links[0].ShortURL)
	require.NotEqual(t, links[0].Slug, links[1].Slug)
	require.Equal(t, 30, links[1].Targets[1].Weight)

	inputs[0].Title = "Changed"
	_, err := service.Create(ctx, "ws-1", "user-1", "request-1", inputs)
	require.ErrorIs(t, err, ErrConflict)
	_, err = service.Create(ctx, "ws-1", "user-1", "request-2", []TrackedLinkInput{{Destination: "https://studio.example.com/ok"}, {Destination: "ftp://studio.example.com"}})
	require.ErrorIs(t, err, ErrInvalid)
	require.ErrorContains(t, err, "Link 2:")
	count, err := db.NewSelect().Table("tracked_links").Count(ctx)
	require.NoError(t, err)
	require.EqualValues(t, 2, count, "a rejected batch leaves nothing behind")

	_, err = service.Get(ctx, "ws-2", links[0].ID)
	require.ErrorIs(t, err, ErrNotFound)
	library, err := service.Library(ctx, "ws-1", ListOptions{Query: "spring"}, false)
	require.NoError(t, err)
	require.Len(t, library.Links, 1)
	require.Equal(t, 1, library.Total)
	require.Equal(t, 2, library.Used)
	require.Equal(t, 5000, library.Limit)
	require.Equal(t, "opn.example.net", library.DefaultDomain)
	wildcard, err := service.Library(ctx, "ws-1", ListOptions{Query: "%"}, false)
	require.NoError(t, err)
	require.Empty(t, wildcard.Links, "search text is literal")
	other, err := service.Library(ctx, "ws-2", ListOptions{}, false)
	require.NoError(t, err)
	require.Empty(t, other.Links)
}

func TestHostedAllowanceIsMonthlyAndRejectsTheWholeBatch(t *testing.T) {
	t.Parallel()
	service, db, _ := newTestService(t, sharedConfig())
	ctx := t.Context()
	for _, statement := range []string{
		`INSERT INTO tracked_link_addresses (domain, slug) SELECT 'opn.example.net', 'seed' || n FROM generate_series(1, 5000) AS n`,
		`INSERT INTO tracked_links (id, workspace_id, domain, slug, destination, created_by, created_at)
		 SELECT 'seed' || n, 'ws-1', 'opn.example.net', 'seed' || n, 'https://studio.example.com', 'user-1',
		        CASE WHEN n = 1 THEN timestamptz '2026-11-30 23:59:59+00' ELSE timestamptz '2026-12-01 00:00:00+00' END
		 FROM generate_series(1, 5000) AS n`,
	} {
		_, err := db.ExecContext(ctx, statement)
		require.NoError(t, err)
	}
	one := TrackedLinkInput{Destination: "https://studio.example.com"}
	_, err := service.Create(ctx, "ws-1", "user-1", "two", []TrackedLinkInput{one, one})
	require.ErrorIs(t, err, ErrQuota)
	_, err = service.Create(ctx, "ws-1", "user-1", "one", []TrackedLinkInput{one})
	require.NoError(t, err)
	_, err = service.Create(ctx, "ws-1", "user-1", "one", []TrackedLinkInput{one})
	require.NoError(t, err, "a retry costs nothing")
	_, err = service.Create(ctx, "ws-1", "user-1", "three", []TrackedLinkInput{one})
	require.ErrorIs(t, err, ErrQuota)
	_, err = service.Create(ctx, "ws-2", "user-1", "one", []TrackedLinkInput{one})
	require.NoError(t, err, "each Workspace has its own allowance")
	service.cfg.Hosted = false
	_, err = service.Create(ctx, "ws-1", "user-1", "four", []TrackedLinkInput{one})
	require.NoError(t, err)
}

func TestUpdateFencesRevisionAndLockedRouting(t *testing.T) {
	t.Parallel()
	service, db, _ := newTestService(t, sharedConfig())
	ctx := t.Context()
	links, err := service.Create(ctx, "ws-1", "user-1", "create", []TrackedLinkInput{{
		Destination: "https://studio.example.com/a", NextDestination: "https://studio.example.com/b",
		SwitchAt: "2026-12-14T10:00:00.123456789+01:00", ExpiresAt: "2026-12-20T00:00:00Z",
	}})
	require.NoError(t, err)
	link := links[0]
	full := TrackedLinkUpdate{Revision: 1, Status: "active", TrackedLinkInput: TrackedLinkInput{
		Destination: link.Destination, NextDestination: link.NextDestination, SwitchAt: link.SwitchAt.Format(time.RFC3339Nano), ExpiresAt: "2026-12-20T00:00:00Z",
	}}

	_, err = db.ExecContext(ctx, `UPDATE tracked_links SET locked = true WHERE id = ?`, link.ID)
	require.NoError(t, err)
	// Past the scheduled change and the expiry, an unchanged link still pauses.
	service.now = func() time.Time { return testNow.AddDate(0, 1, 0) }
	paused := full
	paused.Status, paused.Title = "paused", "Stopped"
	updated, err := service.Update(ctx, "ws-1", link.ID, paused)
	require.NoError(t, err)
	require.Equal(t, 2, updated.Revision)
	require.Equal(t, "paused", updated.Status)
	require.Equal(t, "Stopped", updated.Title)

	_, err = service.Update(ctx, "ws-1", link.ID, paused)
	require.ErrorIs(t, err, ErrConflict, "a stale revision cannot overwrite")
	rerouted := full
	rerouted.Revision, rerouted.Destination = 2, "https://studio.example.com/elsewhere"
	_, err = service.Update(ctx, "ws-1", link.ID, rerouted)
	require.ErrorIs(t, err, ErrConflict)
	unscheduled := full
	unscheduled.Revision, unscheduled.NextDestination, unscheduled.SwitchAt = 2, "", ""
	_, err = service.Update(ctx, "ws-1", link.ID, unscheduled)
	require.ErrorIs(t, err, ErrConflict)

	_, err = db.ExecContext(ctx, `UPDATE tracked_links SET locked = false WHERE id = ?`, link.ID)
	require.NoError(t, err)
	unscheduled.ExpiresAt = ""
	updated, err = service.Update(ctx, "ws-1", link.ID, unscheduled)
	require.NoError(t, err)
	require.Nil(t, updated.SwitchAt)
	require.Nil(t, updated.ExpiresAt)
	moved := unscheduled
	moved.Revision, moved.Slug = 3, "another"
	_, err = service.Update(ctx, "ws-1", link.ID, moved)
	require.ErrorIs(t, err, ErrInvalid)
	_, err = service.Update(ctx, "ws-2", link.ID, unscheduled)
	require.ErrorIs(t, err, ErrNotFound)
}

func TestDomainActivationNeedsTXTCNAMEAndHTTPS(t *testing.T) {
	t.Parallel()
	service, _, verifier := newTestService(t, sharedConfig())
	ctx := t.Context()
	manage := func(workspaceID, action, hostname string) (LinkDomain, error) {
		return service.ManageDomain(ctx, workspaceID, "user-1", action, hostname)
	}
	for _, hostname := range []string{"studio.example", "example.co.uk", "*.studio.example", "localhost", "opn.example.net", "x.links.example.net", "10.0.0.1"} {
		_, err := manage("ws-1", "add", hostname)
		require.ErrorIs(t, err, ErrInvalid, hostname)
	}
	claim, err := manage("ws-1", "add", "Go.Studio.example.")
	require.NoError(t, err)
	require.Equal(t, "go.studio.example", claim.Hostname)
	require.Equal(t, "pending", claim.Status)
	rival, err := manage("ws-2", "add", "go.studio.example")
	require.NoError(t, err)
	require.NotEqual(t, claim.Challenge, rival.Challenge, "each claim proves control separately")

	requirePending := func(message string) {
		t.Helper()
		_, err := manage("ws-1", "verify", "go.studio.example")
		require.ErrorIs(t, err, ErrConflict)
		require.ErrorContains(t, err, message)
		_, err = service.Create(ctx, "ws-1", "user-1", "pending", []TrackedLinkInput{{Destination: "https://studio.example.com", Domain: "go.studio.example"}})
		require.ErrorIs(t, err, ErrConflict)
	}
	requirePending("TXT")
	verifier.txt["_openpost.go.studio.example."] = rival.Challenge
	requirePending("TXT")
	verifier.txt["_openpost.go.studio.example."] = claim.Challenge
	requirePending("CNAME")
	verifier.cname["go.studio.example."] = "links.example.net."
	requirePending("https://go.studio.example")
	verifier.https = true
	active, err := manage("ws-1", "verify", "go.studio.example")
	require.NoError(t, err)
	require.Equal(t, "active", active.Status)

	verifier.txt["_openpost.go.studio.example."] = rival.Challenge
	_, err = manage("ws-2", "verify", "go.studio.example")
	require.ErrorIs(t, err, ErrConflict, "only one Workspace can serve a hostname")

	library, err := service.Library(ctx, "ws-1", ListOptions{}, false)
	require.NoError(t, err)
	require.Equal(t, 10, library.DomainLimit)
	require.Len(t, library.Domains, 2)
	for _, domain := range library.Domains {
		require.Empty(t, domain.Challenge, "only admins see the claim value")
	}
}

func TestBrandedDomainAllowance(t *testing.T) {
	t.Parallel()
	cfg := sharedConfig()
	service, db, verifier := newTestService(t, cfg)
	ctx := t.Context()
	manage := func(action, host string) error {
		_, err := service.ManageDomain(ctx, "ws-1", "user-1", action, host)
		return err
	}
	activate(t, service, verifier, "ws-1", "go.studio.example")
	for i := 2; i <= 10; i++ {
		require.NoError(t, manage("add", fmt.Sprintf("brand%d.studio.example", i)))
	}
	require.NoError(t, manage("add", "brand9.studio.example"), "retrying an existing claim at capacity")
	require.ErrorIs(t, manage("add", "another.studio.example"), ErrConflict)
	require.NoError(t, manage("disable", "brand5.studio.example"))
	require.NoError(t, manage("add", "another.studio.example"))
	require.ErrorIs(t, manage("add", "brand5.studio.example"), ErrConflict)
	_, err := service.ManageDomain(ctx, "ws-2", "user-1", "add", "test.studio.example")
	require.NoError(t, err)
	cfg.Hosted = false
	service = NewService(db, cfg)
	require.NoError(t, manage("add", "brand5.studio.example"))
}

func TestDefaultDomainNeverFallsBackSilentlyAndSlugsAreNotReissued(t *testing.T) {
	t.Parallel()
	service, db, verifier := newTestService(t, sharedConfig())
	ctx := t.Context()
	activate(t, service, verifier, "ws-1", "go.studio.example")
	_, err := service.Create(ctx, "ws-1", "user-1", "shared", []TrackedLinkInput{{Destination: "https://studio.example.com", Slug: "brand"}})
	require.ErrorIs(t, err, ErrInvalid, "the shared domain issues generated paths only")
	_, err = service.ManageDomain(ctx, "ws-1", "user-1", "default", "go.studio.example")
	require.NoError(t, err)
	links, err := service.Create(ctx, "ws-1", "user-1", "branded", []TrackedLinkInput{{Destination: "https://studio.example.com", Slug: "Launch"}})
	require.NoError(t, err)
	require.Equal(t, "https://go.studio.example/Launch", links[0].ShortURL)
	_, err = service.Create(ctx, "ws-1", "user-1", "taken", []TrackedLinkInput{{Destination: "https://studio.example.com", Slug: "Launch"}})
	require.ErrorIs(t, err, ErrConflict)
	_, err = service.Create(ctx, "ws-2", "user-1", "foreign", []TrackedLinkInput{{Destination: "https://studio.example.com", Domain: "go.studio.example"}})
	require.ErrorIs(t, err, ErrConflict)
	_, err = service.Create(ctx, "ws-2", "user-1", "chain", []TrackedLinkInput{{Destination: "https://go.studio.example/Launch"}})
	require.ErrorIs(t, err, ErrInvalid)

	_, err = service.ManageDomain(ctx, "ws-1", "user-1", "disable", "go.studio.example")
	require.NoError(t, err)
	library, err := service.Library(ctx, "ws-1", ListOptions{}, true)
	require.NoError(t, err)
	require.Empty(t, library.DefaultDomain)
	_, err = service.Create(ctx, "ws-1", "user-1", "no-default", []TrackedLinkInput{{Destination: "https://studio.example.com"}})
	require.ErrorIs(t, err, ErrConflict)
	_, err = service.ManageDomain(ctx, "ws-1", "user-1", "default", "opn.example.net")
	require.NoError(t, err)
	_, err = service.Create(ctx, "ws-1", "user-1", "shared-default", []TrackedLinkInput{{Destination: "https://studio.example.com"}})
	require.NoError(t, err)

	_, err = db.ExecContext(ctx, `DELETE FROM workspaces WHERE id = 'ws-1'`)
	require.NoError(t, err)
	activate(t, service, verifier, "ws-2", "go.studio.example")
	_, err = service.Create(ctx, "ws-2", "user-1", "reuse", []TrackedLinkInput{{Destination: "https://studio.example.com", Domain: "go.studio.example", Slug: "Launch"}})
	require.ErrorIs(t, err, ErrConflict, "a new owner cannot take over a distributed URL")
}

func TestIssuanceGatesKeepExistingAddressesReadable(t *testing.T) {
	t.Parallel()
	svc, db, _ := newTestService(t, sharedConfig())
	input := []TrackedLinkInput{{Destination: "https://studio.example.com"}}
	ctx := t.Context()
	issued, err := svc.Create(ctx, "ws-1", "user-1", "first", input)
	require.NoError(t, err)
	cfg := sharedConfig()
	cfg.Plans = entitlements.NewCloudBootstrapService()
	gated := NewService(db, cfg)
	_, err = gated.Create(ctx, "ws-1", "user-1", "second", input)
	require.ErrorIs(t, err, ErrQuota)
	_, err = gated.ManageDomain(ctx, "ws-1", "user-1", "add", "go.studio.example")
	require.ErrorIs(t, err, ErrQuota)
	_, err = gated.Get(ctx, "ws-1", issued[0].ID)
	require.NoError(t, err)
	cfg.Plans = nil
	cfg.StopSharedIssuance = true
	stop := NewService(db, cfg)
	_, err = stop.Create(ctx, "ws-1", "user-1", "third", input)
	require.ErrorIs(t, err, ErrConflict)
	library, err := stop.Library(ctx, "ws-1", ListOptions{}, false)
	require.NoError(t, err)
	require.Empty(t, library.DefaultDomain)
	require.Len(t, library.Links, 1)
}

func TestSweepRechecksMultipleDueDomainsIndependently(t *testing.T) {
	t.Parallel()
	service, db, verifier := newTestService(t, sharedConfig())
	for i := range 10 {
		activate(t, service, verifier, "ws-1", fmt.Sprintf("brand%d.studio.example", i))
	}
	delete(verifier.txt, "_openpost.brand3.studio.example.")
	service.now = func() time.Time { return testNow.Add(38 * time.Hour) }
	require.NoError(t, service.Sweep(t.Context()))
	var renewed, pending int
	err := db.NewRaw(`SELECT count(*) FILTER (WHERE verified_at = ? AND status = 'active'),
		count(*) FILTER (WHERE hostname = 'brand3.studio.example' AND status = 'pending')
		FROM tracked_link_domains`, service.now()).Scan(t.Context(), &renewed, &pending)
	require.NoError(t, err)
	require.Equal(t, 9, renewed)
	require.Equal(t, 1, pending)
}

func TestOriginDefaultsStandaloneFiltersAndNeverChanges(t *testing.T) {
	t.Parallel()
	service, _, _ := newTestService(t, sharedConfig())
	ctx := t.Context()
	inputs := []TrackedLinkInput{
		{Destination: "https://studio.example.com/imported"},
		{Destination: "https://studio.example.com/composer-1", Origin: "post"},
		{Destination: "https://studio.example.com/library", Origin: "standalone"},
		{Destination: "https://studio.example.com/composer-2", Origin: "post"},
	}
	links, err := service.Create(ctx, "ws-1", "user-1", "mixed", inputs)
	require.NoError(t, err)

	// A client may supply the default explicitly on retry.
	inputs[0].Origin, inputs[2].Origin = "standalone", ""
	replayed, err := service.Create(ctx, "ws-1", "user-1", "mixed", inputs)
	require.NoError(t, err)
	require.Equal(t, links, replayed)
	inputs[1].Origin = "standalone"
	_, err = service.Create(ctx, "ws-1", "user-1", "mixed", inputs)
	require.ErrorIs(t, err, ErrConflict)

	require.Equal(t, []string{"standalone", "post", "standalone", "post"}, []string{links[0].Origin, links[1].Origin, links[2].Origin, links[3].Origin})
	_, err = service.Create(ctx, "ws-1", "user-1", "bad", []TrackedLinkInput{{Destination: "https://studio.example.com/x", Origin: "import"}})
	require.ErrorIs(t, err, ErrInvalid)

	// The total counts every match, not only the returned page.
	page, err := service.Library(ctx, "ws-1", ListOptions{Origin: "post", Limit: 1}, false)
	require.NoError(t, err)
	require.Equal(t, 2, page.Total)
	require.Len(t, page.Links, 1)
	require.Equal(t, "post", page.Links[0].Origin)
	standalone, err := service.Library(ctx, "ws-1", ListOptions{Origin: "standalone"}, false)
	require.NoError(t, err)
	require.Equal(t, 2, standalone.Total)
	all, err := service.Library(ctx, "ws-1", ListOptions{}, false)
	require.NoError(t, err)
	require.Equal(t, 4, all.Total)
	_, err = service.Library(ctx, "ws-1", ListOptions{Origin: "import"}, false)
	require.ErrorIs(t, err, ErrInvalid)

	edit := TrackedLinkUpdate{Revision: 1, Status: "paused", TrackedLinkInput: TrackedLinkInput{Destination: links[1].Destination}}
	updated, err := service.Update(ctx, "ws-1", links[1].ID, edit)
	require.NoError(t, err)
	require.Equal(t, "post", updated.Origin)
	edit.Revision, edit.Origin = 2, "standalone"
	_, err = service.Update(ctx, "ws-1", links[1].ID, edit)
	require.ErrorIs(t, err, ErrInvalid)
	edit.Origin = "post"
	updated, err = service.Update(ctx, "ws-1", links[1].ID, edit)
	require.NoError(t, err)
	require.Equal(t, "post", updated.Origin)
}
