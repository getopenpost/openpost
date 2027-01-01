package websitestart

import (
	"context"
	"errors"
	"log"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/imageprepare"
	"github.com/openpost/backend/internal/services/aiusage"
	"github.com/openpost/backend/internal/services/sourcecontext"
	"github.com/openpost/backend/internal/webhtml"
	"github.com/uptrace/bun"
)

const (
	readTimeout          = 90 * time.Second
	maxPageBytes         = int64(5 << 20)
	maxStylesheetBytes   = int64(1 << 20)
	maxStylesheets       = 6
	maxWrittenReadsDaily = 10
)

type Service struct {
	db        *bun.DB
	fetcher   Fetcher
	generator ai.Generator
	model     string
	usage     *aiusage.Service
}

// New returns a reader. Without a generator it proposes the site's own words.
func New(db *bun.DB, fetcher Fetcher, generator ai.Generator, model string) *Service {
	model = strings.TrimSpace(model)
	if model == "" {
		generator = nil
	}
	return &Service{db: db, fetcher: fetcher, generator: generator, model: model, usage: aiusage.NewService(db)}
}

type Input struct {
	WorkspaceID string
	UserID      string
	URL         string
}

// Read reports each finding through emit as soon as it is known, then returns.
// It stores nothing except the accounting of its model calls, at most three.
func (service *Service) Read(ctx context.Context, input Input, emit func(Event)) error {
	ctx, cancel := context.WithTimeout(ctx, readTimeout)
	defer cancel()
	if profileAddress(input.URL) {
		return &ReadError{Code: FailureProfile}
	}
	resource, document, err := service.openPage(ctx, input.URL)
	if err != nil {
		return err
	}
	site, err := readPage(document, resource.URL)
	if err != nil {
		return readFailure(err)
	}
	var lock sync.Mutex
	report := func(event Event) {
		lock.Lock()
		defer lock.Unlock()
		emit(event)
	}
	found := site.WebsitePage
	report(Event{Type: EventPage, Page: &found})

	var parts sync.WaitGroup
	drawn := make(chan []rgb, 1)
	parts.Go(func() {
		logo, colors := service.readLogo(ctx, imageprepare.CallerFor(input.UserID, input.WorkspaceID), document, resource.URL)
		report(Event{Type: EventLogo, Logo: logo})
		drawn <- colors
	})
	parts.Go(func() {
		stylesheets := service.loadStylesheets(ctx, document, resource.URL)
		colors, fonts := readStyles(ctx, document, stylesheets, <-drawn)
		report(Event{Type: EventColors, Colors: colors})
		report(Event{Type: EventFonts, Fonts: fonts})
	})
	parts.Go(func() {
		voice, posts := service.write(ctx, site, document, resource.URL, input, report)
		if voice == nil {
			report(Event{Type: EventVoice})
		}
		report(Event{Type: EventPosts, Posts: posts})
	})
	parts.Wait()
	return ctx.Err()
}

func (service *Service) openPage(ctx context.Context, rawURL string) (sourcecontext.Resource, *webhtml.Document, error) {
	resource, err := service.fetcher.Fetch(ctx, normalizeAddress(rawURL), sourcecontext.FetchOptions{
		Accept: "text/html", MediaTypes: []string{"text/html", "application/xhtml+xml"}, MaxBytes: maxPageBytes,
	})
	if err != nil {
		return resource, nil, readFailure(err)
	}
	decoded, err := resource.Text()
	if err != nil {
		return resource, nil, readFailure(err)
	}
	document, err := webhtml.Parse(ctx, decoded)
	if err != nil {
		return resource, nil, readFailure(err)
	}
	if challengePage(document) {
		return resource, nil, &ReadError{Code: FailureBlocked}
	}
	return resource, document, nil
}

// normalizeAddress accepts an address the way people type it.
func normalizeAddress(address string) string {
	address = strings.TrimSpace(address)
	if address != "" && !strings.Contains(address, "://") {
		return "https://" + address
	}
	return address
}

// profileHosts lend people a page. Its name, logo and colors belong to the host.
var profileHosts = []string{
	"x.com", "twitter.com", "instagram.com", "facebook.com", "fb.com", "linkedin.com", "tiktok.com", "youtube.com", "youtu.be",
	"threads.com", "threads.net", "bsky.app", "pinterest.com", "reddit.com", "twitch.tv", "snapchat.com", "t.me", "discord.com", "discord.gg",
	"linktr.ee", "beacons.ai", "bio.link", "lnk.bio", "github.com", "gitlab.com", "medium.com", "producthunt.com",
	"apps.apple.com", "play.google.com", "chromewebstore.google.com",
}

func profileAddress(address string) bool {
	parsed, err := url.Parse(normalizeAddress(address))
	if err != nil || strings.Trim(parsed.Path, "/") == "" {
		return false
	}
	host := strings.ToLower(parsed.Hostname())
	return slices.ContainsFunc(profileHosts, func(shared string) bool {
		// Only a phone version or a language in front is still the host. Another name is somebody's own site.
		prefix, matches := strings.CutSuffix(host, shared)
		return matches && (prefix == "" || prefix == "www." || prefix == "mobile." || strings.HasSuffix(prefix, ".") && len(prefix) <= len("pt."))
	})
}

func challengePage(document *webhtml.Document) bool {
	title := strings.ToLower(strings.TrimSpace(document.Find("title").First().Text()))
	return strings.HasPrefix(title, "just a moment") || strings.HasPrefix(title, "attention required! | cloudflare")
}

func readFailure(err error) error {
	var status *sourcecontext.StatusError
	code := FailureUnavailable
	switch {
	case errors.Is(err, context.Canceled):
		return err
	case errors.As(err, &status):
		switch status.Code {
		case http.StatusNotFound, http.StatusGone:
			code = FailureNotFound
		case http.StatusUnauthorized:
			code = FailureLogin
		case http.StatusForbidden, http.StatusTooManyRequests, http.StatusServiceUnavailable:
			code = FailureBlocked
		}
	case errors.Is(err, errLoginPage):
		code = FailureLogin
	case errors.Is(err, sourcecontext.ErrResponseTooLarge), errors.Is(err, webhtml.ErrTooComplex):
		code = FailureTooLarge
	case errors.Is(err, sourcecontext.ErrUnsupportedContentType), errors.Is(err, sourcecontext.ErrUnreadable):
		code = FailureNotAPage
	case errors.Is(err, sourcecontext.ErrTimeout), errors.Is(err, context.DeadlineExceeded):
		code = FailureTimeout
	case errors.Is(err, sourcecontext.ErrURLNotPublic), errors.Is(err, sourcecontext.ErrCredentialsNotAllowed), errors.Is(err, sourcecontext.ErrCustomPortNotAllowed):
		code = FailureNotPublic
	case errors.Is(err, sourcecontext.ErrInvalidURL):
		code = FailureInvalidURL
	}
	return &ReadError{Code: code, cause: err}
}

func (service *Service) loadStylesheets(ctx context.Context, document *webhtml.Document, pageURL *url.URL) []string {
	var links []string
	for _, link := range document.Find(`link[rel~="stylesheet"][href]`) {
		media, href := webhtml.Attr(link, "media"), webhtml.Attr(link, "href")
		if source := resolveReference(pageURL, href); source != "" && media != "print" && len(links) < maxStylesheets {
			links = append(links, source)
		}
	}
	written := document.Find("style")
	stylesheets := make([]string, len(links), len(links)+len(written))
	var loads sync.WaitGroup
	for index, link := range links {
		loads.Go(func() {
			resource, err := service.fetcher.Fetch(ctx, link, sourcecontext.FetchOptions{
				Accept: "text/css", MediaTypes: []string{"text/css"}, MaxBytes: maxStylesheetBytes,
			})
			if err == nil {
				stylesheets[index] = string(resource.Body)
			}
		})
	}
	loads.Wait()
	for _, style := range written {
		stylesheets = append(stylesheets, webhtml.Selection{style}.Text())
	}
	return stylesheets
}

// write reads the site's other pages, reports the voice as soon as it is known,
// then returns the posts.
func (service *Service) write(ctx context.Context, site page, document *webhtml.Document, pageURL *url.URL, input Input, report func(Event)) (*WebsiteVoice, []WebsitePost) {
	identity := aiusage.EditorIdentity{WorkspaceID: input.WorkspaceID, UserID: input.UserID, RunID: "website:" + uuid.NewString()}
	canWrite := service.canWrite(ctx, input.WorkspaceID)
	site = service.withMorePages(ctx, site, document, pageURL, canWrite, identity)
	report(Event{Type: EventPages, Pages: site.more})
	if site.words < minReadableWords {
		return nil, nil
	}
	voice, starters := measureVoice(site), starterPosts(site)
	if canWrite {
		described, err := service.describeVoice(ctx, site, voice, identity)
		if err != nil {
			log.Printf("website voice could not be described (%T)", err)
		}
		voice = described
	}
	report(Event{Type: EventVoice, Voice: &voice})
	if !canWrite || ctx.Err() != nil {
		return &voice, starters
	}
	written, err := service.writePosts(ctx, site, voice, identity)
	if err != nil {
		log.Printf("website posts could not be written (%T)", err)
	}
	return &voice, completePosts(written, starters)
}

// canWrite bounds what one Workspace can spend by reading sites again and again.
func (service *Service) canWrite(ctx context.Context, workspaceID string) bool {
	if service.generator == nil {
		return false
	}
	var reads int
	err := service.db.NewSelect().Model((*aiusage.EditorCall)(nil)).ColumnExpr("count(DISTINCT run_id)").
		Where("workspace_id = ? AND operation = ?", workspaceID, usageOperation).
		Where("created_at > ?", time.Now().UTC().Add(-24*time.Hour)).Scan(ctx, &reads)
	return err == nil && reads < maxWrittenReadsDaily
}
