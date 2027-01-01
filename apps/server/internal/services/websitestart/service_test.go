package websitestart

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/imageprepare"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/aiusage"
	"github.com/openpost/backend/internal/services/sourcecontext"
	"github.com/openpost/backend/internal/testdb"
	"github.com/openpost/backend/internal/webhtml"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type servedFile struct {
	contentType string
	body        []byte
	err         error
}

type siteFetcher map[string]servedFile

func (site siteFetcher) Fetch(_ context.Context, address string, options sourcecontext.FetchOptions) (sourcecontext.Resource, error) {
	file, exists := site[address]
	if !exists {
		return sourcecontext.Resource{}, &sourcecontext.StatusError{Code: http.StatusNotFound}
	}
	if file.err != nil {
		return sourcecontext.Resource{}, file.err
	}
	accepted := slices.ContainsFunc(options.MediaTypes, func(candidate string) bool {
		return candidate == file.contentType || strings.HasSuffix(candidate, "/") && strings.HasPrefix(file.contentType, candidate)
	})
	if !accepted {
		return sourcecontext.Resource{}, sourcecontext.ErrUnsupportedContentType
	}
	parsed, err := url.Parse(address)
	return sourcecontext.Resource{URL: parsed, ContentType: file.contentType, Body: file.body}, err
}

func fixture(t *testing.T, name string) []byte {
	t.Helper()
	content, err := os.ReadFile(filepath.Join("testdata", name))
	require.NoError(t, err)
	return content
}

func htmlSite(t *testing.T, address, name string) siteFetcher {
	t.Helper()
	return siteFetcher{address: {contentType: "text/html", body: fixture(t, name)}}
}

func pngImage(t *testing.T, width, height int) []byte {
	t.Helper()
	picture := image.NewRGBA(image.Rect(0, 0, width, height))
	picture.Set(0, 0, color.RGBA{R: 15, G: 118, B: 110, A: 255})
	var encoded bytes.Buffer
	require.NoError(t, png.Encode(&encoded, picture))
	return encoded.Bytes()
}

type reading struct {
	page   WebsitePage
	logo   *WebsiteLogo
	colors []WebsiteColor
	fonts  []string
	voice  *WebsiteVoice
	posts  []WebsitePost
	pages  []string
	order  []EventType
}

func read(t *testing.T, service *Service, address string) (reading, error) {
	t.Helper()
	var result reading
	err := service.Read(t.Context(), Input{WorkspaceID: "ws-1", UserID: "user-1", URL: address}, func(event Event) {
		result.order = append(result.order, event.Type)
		switch event.Type {
		case EventPage:
			result.page = *event.Page
		case EventLogo:
			result.logo = event.Logo
		case EventColors:
			result.colors = event.Colors
		case EventFonts:
			result.fonts = event.Fonts
		case EventPages:
			result.pages = event.Pages
		case EventVoice:
			result.voice = event.Voice
		case EventPosts:
			result.posts = event.Posts
		}
	})
	return result, err
}

func TestReadFindsBrandAndOwnWordsWithoutAI(t *testing.T) {
	t.Parallel()
	site := htmlSite(t, "https://harbourlog.example", "harbourlog.html")
	site["https://harbourlog.example/site.css"] = servedFile{contentType: "text/css", body: fixture(t, "harbourlog.css")}
	site["https://harbourlog.example/apple-touch-icon.png"] = servedFile{contentType: "image/png", body: pngImage(t, 180, 180)}

	found, err := read(t, New(nil, site, nil, ""), "harbourlog.example")
	require.NoError(t, err)
	require.Equal(t, "Harbourlog", found.page.Name)
	require.Equal(t, "harbourlog.example", found.page.Host)
	require.Equal(t, "The logbook you will still have in ten years", found.page.Headline)
	require.Equal(t, "en-GB", found.page.Language)
	require.Equal(t, EventPage, found.order[0])

	require.NotNil(t, found.logo)
	content, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(found.logo.DataURL, "data:image/png;base64,"))
	require.NoError(t, err)
	_, err = png.DecodeConfig(bytes.NewReader(content))
	require.NoError(t, err)

	// Dark mode, hover and unused alert colors are in the stylesheet and must not appear.
	require.Equal(t, []WebsiteColor{
		{Role: ColorMain, Name: "Deep tide", Value: "#0f766e"},
		{Role: ColorAccent, Name: "Buoy", Value: "#f97316"},
		{Role: ColorBackground, Value: "#fbf7ef"},
		{Role: ColorText, Value: "#1c2b2a"},
	}, found.colors)
	require.Equal(t, []string{"Fraunces", "Karla"}, found.fonts)

	require.NotNil(t, found.voice)
	require.Equal(t, "short", found.voice.Sentences)
	require.Equal(t, "i", found.voice.Person)
	require.False(t, found.voice.Emoji)
	require.Empty(t, found.voice.Summary)

	require.Len(t, found.posts, 3)
	source := string(fixture(t, "harbourlog.html"))
	for index, post := range found.posts {
		require.Equal(t, postPurposes[index], post.Purpose)
		require.True(t, post.Starter)
		require.Contains(t, source, post.Source)
		require.Contains(t, source, post.Text, "a starter only uses the site's words")
		require.NotContains(t, post.Text, "90%")
		require.NotContains(t, post.Text, "cookies")
	}
	require.Equal(t, "Can I print my logbook?", found.posts[2].Text)
}

func TestReadResolvesModernStylesheetsAndInlineLogo(t *testing.T) {
	t.Parallel()
	found, err := read(t, New(nil, htmlSite(t, "https://queuebird.example", "queuebird.html"), nil, ""), "https://queuebird.example")
	require.NoError(t, err)
	require.Equal(t, "Queuebird", found.page.Name)
	require.Len(t, found.colors, 2)
	// oklch(51.1% .262 276.966) is Tailwind's indigo-600, #4f39f6.
	require.Equal(t, "#4f39f6", found.colors[0].Value)
	require.Equal(t, ColorText, found.colors[1].Role)
	require.Equal(t, []string{"Inter"}, found.fonts)
	require.NotNil(t, found.logo)
	require.True(t, strings.HasPrefix(found.logo.DataURL, "data:image/svg+xml;base64,"))
	require.Equal(t, "we", found.voice.Person)
}

func TestReadKeepsTheSiteLanguage(t *testing.T) {
	t.Parallel()
	site := htmlSite(t, "https://www.massalenta.example", "padaria.html")
	site["https://www.massalenta.example/marca.svg"] = servedFile{contentType: "image/svg+xml", body: []byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script>alert(1)</script><path d="M0 0h10v10z"/></svg>`)}
	found, err := read(t, New(nil, site, nil, ""), "https://www.massalenta.example")
	require.NoError(t, err)
	require.Equal(t, "Massa Lenta", found.page.Name)
	require.Equal(t, "massalenta.example", found.page.Host)
	require.Equal(t, "pt-PT", found.page.Language)
	require.Equal(t, []WebsiteColor{{Role: ColorMain, Value: "#c84219"}}, found.colors)
	require.Nil(t, found.logo, "an SVG with a script is refused")
	require.Equal(t, "Fazemos vinte pães por dia e paramos quando acabam.", found.posts[0].Text)
	require.Equal(t, "A massa descansa trinta horas antes de ir ao forno, porque é o tempo que faz o sabor.", found.posts[1].Text)
}

func TestReadExplainsWhyASiteCannotBeRead(t *testing.T) {
	t.Parallel()
	guarded, err := sourcecontext.New(sourcecontext.Config{})
	require.NoError(t, err)
	const address = "https://site.example"
	failing := func(cause error) Fetcher { return siteFetcher{address: {err: cause}} }
	tests := []struct {
		name    string
		fetcher Fetcher
		address string
		want    FailureCode
	}{
		{"private address", guarded, "http://10.0.0.8", FailureNotPublic},
		{"cloud metadata", guarded, "http://169.254.169.254/latest/meta-data", FailureNotPublic},
		{"loopback without a scheme", guarded, "127.0.0.1", FailureNotPublic},
		{"this machine", guarded, "localhost", FailureNotPublic},
		{"not an address", guarded, "ftp://", FailureInvalidURL},
		{"refused", failing(&sourcecontext.StatusError{Code: http.StatusForbidden}), address, FailureBlocked},
		{"missing", siteFetcher{}, address, FailureNotFound},
		{"huge", failing(sourcecontext.ErrResponseTooLarge), address, FailureTooLarge},
		{"slow", failing(sourcecontext.ErrTimeout), address, FailureTimeout},
		{"a file", siteFetcher{address: {contentType: "application/pdf"}}, address, FailureNotAPage},
		{"sign in page", htmlSite(t, address, "signin.html"), address, FailureLogin},
		{"somebody's profile", siteFetcher{}, "x.com/harbourlog", FailureProfile},
		{"a profile in another language", siteFetcher{}, "https://pt.linkedin.com/in/harbourlog", FailureProfile},
		{"a site that ends like a profile host", siteFetcher{}, "https://netflix.com/pt", FailureNotFound},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()
			found, readErr := read(t, New(nil, test.fetcher, nil, ""), test.address)
			var failure *ReadError
			require.ErrorAs(t, readErr, &failure)
			require.Equal(t, test.want, failure.Code)
			require.Empty(t, found.order)
		})
	}
}

func TestReadKeepsLooksWhenThePageHasNoText(t *testing.T) {
	t.Parallel()
	found, err := read(t, New(nil, htmlSite(t, "https://loopcast.example", "scriptonly.html"), nil, ""), "https://loopcast.example")
	require.NoError(t, err)
	require.Equal(t, "Loopcast", found.page.Name)
	require.Equal(t, "#7c3aed", found.colors[0].Value)
	require.Nil(t, found.voice)
	require.Empty(t, found.posts)
}

type scriptedGenerator struct {
	requests []ai.GenerateRequest
	answers  []string
}

func (generator *scriptedGenerator) Generate(_ context.Context, request ai.GenerateRequest) (ai.GenerateResult, error) {
	generator.requests = append(generator.requests, request)
	if len(generator.requests) > len(generator.answers) {
		return ai.GenerateResult{}, errors.New("unexpected model call")
	}
	return ai.GenerateResult{Text: generator.answers[len(generator.requests)-1], Model: request.Model, Usage: ai.Usage{InputTokens: 10, OutputTokens: 5, TotalTokens: 15}}, nil
}

func usageDatabase(t *testing.T) *bun.DB {
	t.Helper()
	db := testdb.New(t)
	t.Cleanup(func() { require.NoError(t, db.Close()) })
	now := time.Now().UTC()
	_, err := db.NewInsert().Model(&models.User{ID: "user-1", Email: "founder@example.com", PasswordHash: "x", CreatedAt: now}).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Organization{ID: "org-1", Name: "Harbourlog", CreatedAt: now}).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: "ws-1", OrganizationID: "org-1", Name: "Harbourlog", CreatedAt: now}).Exec(t.Context())
	require.NoError(t, err)
	return db
}

const (
	noPages     = `{"pages":[]}`
	voiceAnswer = `{"summary":"Plain and warm. Short sentences. No emoji."}`
)

func TestReadWritesFromQuotedLines(t *testing.T) {
	t.Parallel()
	db := usageDatabase(t)
	generator := &scriptedGenerator{answers: []string{noPages, voiceAnswer, `{"posts":[
		{"purpose":"what","text":"Harbourlog is a logbook for people who sail small boats at weekends.","source_line":1},
		{"purpose":"detail","text":"A wet paper book took a whole summer of notes from me. So I built one that does not get wet.","source_line":3},
		{"purpose":"question","text":"Every season prints as a small book. Which one would you print first?","source_line":999}
	]}`}}
	found, err := read(t, New(db, htmlSite(t, "https://harbourlog.example", "harbourlog.html"), generator, "cheap-model"), "https://harbourlog.example")
	require.NoError(t, err)
	require.Len(t, generator.requests, 3)
	require.Equal(t, "Plain and warm. Short sentences. No emoji.", found.voice.Summary)
	require.Less(t, slices.Index(found.order, EventVoice), slices.Index(found.order, EventPosts))
	require.Len(t, found.posts, 3)
	require.Equal(t, "I built Harbourlog after I lost a whole summer of notes to a wet paper book.", found.posts[1].Source)
	require.False(t, found.posts[1].Starter)
	require.True(t, found.posts[2].Starter, "a post without a real source line is replaced by the site's own words")

	var calls []aiusage.EditorCall
	require.NoError(t, db.NewSelect().Model(&calls).Order("step").Scan(t.Context()))
	require.Len(t, calls, 3)
	require.Equal(t, "website_start", calls[0].Operation)
	require.Equal(t, "org-1", calls[1].OrganizationID)
	require.Equal(t, int64(15), *calls[1].TotalTokens)
}

// storySite links to its story, a page of tools and another site, and its feed
// announces one article.
func storySite(t *testing.T) siteFetcher {
	t.Helper()
	front := string(fixture(t, "harbourlog.html"))
	front = strings.Replace(front, "</head>", `<link rel="alternate" type="application/rss+xml" href="/feed.xml" /></head>`, 1)
	front = strings.Replace(front, "</footer>", `<a href="https://elsewhere.example/about">About</a><a href="/our-story?from=footer">The whole story</a><a href="/uses">What I sail with</a></footer>`, 1)
	html := func(body string) servedFile {
		return servedFile{contentType: "text/html", body: []byte("<html><body><nav>Pricing and plans for you</nav>" + body + "</body></html>")}
	}
	return siteFetcher{
		"https://harbourlog.example": {contentType: "text/html", body: []byte(front)},
		"https://harbourlog.example/feed.xml": {contentType: "application/rss+xml", body: []byte(
			`<rss><channel><item><title>Why I stopped drawing tide tables</title><link>https://harbourlog.example/notes/tides</link></item></channel></rss>`)},
		"https://harbourlog.example/notes/tides": html("<p>I drew tide tables by hand for nine years before I noticed nobody read them.</p>"),
		"https://harbourlog.example/our-story":   html("<p>My grandfather kept the first of these logbooks in pencil in 1961.</p>"),
		"https://harbourlog.example/uses":        html("<p>A brass sounding lead still lives in my cockpit locker.</p>"),
	}
}

func TestReadChoosesWhichPagesToRead(t *testing.T) {
	t.Parallel()
	site := storySite(t)
	site["https://harbourlog.example/uses"] = servedFile{err: sourcecontext.ErrTimeout}
	// The feed's article comes first, then the links in page order: pricing, start, story, uses.
	generator := &scriptedGenerator{answers: []string{`{"pages":[4,1,5,1,99,0]}`, voiceAnswer, `{"posts":[]}`}}
	found, err := read(t, New(usageDatabase(t), site, generator, "cheap-model"), "https://harbourlog.example")
	require.NoError(t, err)
	require.Equal(t, []string{"https://harbourlog.example/our-story", "https://harbourlog.example/notes/tides"}, found.pages)
	require.Less(t, slices.Index(found.order, EventPages), slices.Index(found.order, EventVoice))

	choice, voice := generator.requests[0].UserPrompt, generator.requests[1].UserPrompt
	require.Contains(t, choice, `{"page":1,"path":"harbourlog.example/notes/tides","title":"Why I stopped drawing tide tables","article":true}`)
	require.Contains(t, choice, `{"page":4,"path":"harbourlog.example/our-story","title":"The whole story"}`)
	require.NotContains(t, choice, "elsewhere.example")
	require.Contains(t, voice, "wet paper book")
	require.Contains(t, voice, `"text":"My grandfather kept the first of these logbooks in pencil in 1961.","page":"harbourlog.example/our-story"`)
	require.Contains(t, voice, "tide tables by hand")
	require.Contains(t, found.voice.Examples, "I drew tide tables by hand for nine years before I noticed nobody read them.")
}

func TestReadSaysWhichPageAPostCameFrom(t *testing.T) {
	t.Parallel()
	const drawn = "I drew tide tables by hand for nine years before I noticed nobody read them."
	generator := &quotingGenerator{line: drawn}
	found, err := read(t, New(usageDatabase(t), storySite(t), generator, "cheap-model"), "https://harbourlog.example")
	require.NoError(t, err)
	require.Equal(t, WebsitePost{
		Purpose: PurposeDetail, Text: "Nobody read my tide tables.", Source: drawn, SourceURL: "https://harbourlog.example/notes/tides",
	}, found.posts[1])
	require.Equal(t, "https://harbourlog.example", found.posts[0].SourceURL)
}

// quotingGenerator writes one post from the line it is told to find.
type quotingGenerator struct{ line string }

func (generator *quotingGenerator) Generate(_ context.Context, request ai.GenerateRequest) (ai.GenerateResult, error) {
	answer := voiceAnswer
	switch request.ResponseSchema.Name {
	case "website_pages":
		answer = `{"pages":[1]}`
	case "website_posts":
		var source struct {
			Lines []struct {
				Number int    `json:"line"`
				Text   string `json:"text"`
			} `json:"lines"`
		}
		quoted := strings.TrimSuffix(strings.TrimPrefix(request.UserPrompt, "<website_source>\n"), "\n</website_source>")
		if err := json.Unmarshal([]byte(quoted), &source); err != nil {
			return ai.GenerateResult{}, err
		}
		for _, item := range source.Lines {
			if item.Text == generator.line {
				answer = fmt.Sprintf(`{"posts":[{"purpose":"detail","text":"Nobody read my tide tables.","source_line":%d}]}`, item.Number)
			}
		}
	}
	return ai.GenerateResult{Text: answer, Model: request.Model, Usage: ai.Usage{TotalTokens: 15}}, nil
}

func TestReadFollowsTheAboutLinkWhenNothingCanChoose(t *testing.T) {
	t.Parallel()
	for name, service := range map[string]*Service{
		"no model":      New(nil, storySite(t), nil, ""),
		"no such reply": New(usageDatabase(t), storySite(t), &scriptedGenerator{answers: []string{"not json"}}, "cheap-model"),
	} {
		found, err := read(t, service, "https://harbourlog.example")
		require.NoError(t, err, name)
		require.Equal(t, []string{"https://harbourlog.example/our-story"}, found.pages, name)
		require.Equal(t, "Harbourlog", found.page.Name, name)
		require.Len(t, found.posts, 3, name)
	}
}

func TestReadHearsOnlyWhatReadersSee(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name, markup string
		heard        bool
	}{
		{"hidden", `<p hidden>%s</p>`, false},
		{"transparent", `<p style="opacity:0">%s</p>`, false},
		{"waiting to arrive", `<p style="opacity:0;transform:translateY(20px)">%s</p>`, true},
		{"streamed late", `<div hidden id="S:1"><p>%s</p></div>`, true},
		{"hidden on phones only", `<p class="hidden md:block">%s</p>`, true},
		{"cookie notice", `<div class="cookie-banner"><p>%s</p></div>`, false},
		{"notice named in a utility value", `<div class="pb-[var(--cookie-height)]"><p>%s</p></div>`, true},
		{"a customer's praise", `<blockquote><p>%s</p></blockquote>`, false},
	}
	const said = "We mend old sails in a shed by the river every winter."
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()
			body := `<html><head><title>Shed</title></head><body><h1>Sail repairs by hand</h1><p>Bring your sail before the end of November and collect it in March.</p><p>We answer the telephone in the mornings, and we write back in the evenings.</p>` + fmt.Sprintf(test.markup, said) + `</body></html>`
			site := siteFetcher{"https://shed.example": {contentType: "text/html", body: []byte(body)}}
			found, err := read(t, New(nil, site, nil, ""), "https://shed.example")
			require.NoError(t, err)
			require.NotNil(t, found.voice)
			require.Equal(t, test.heard, slices.Contains(found.voice.Examples, said))
		})
	}
}

func TestReadUnderstandsSitesWithoutSpaces(t *testing.T) {
	t.Parallel()
	body := `<html lang="ja"><head><title>山の茶屋</title><meta name="description" content="山の上で毎朝お茶を淹れています。" /></head><body>
		<h1>山の茶屋へようこそ</h1><p>私たちは毎朝五時に起きて、山の水を汲みに行きます。</p><p>その水で淹れたお茶は、町のお茶とはまったく違う味がします。</p><p>冬のあいだは雪が深いので、店は週末だけ開けています。</p><p>あなたはどの季節に登りますか？</p></body></html>`
	found, err := read(t, New(nil, siteFetcher{"https://yama.example": {contentType: "text/html", body: []byte(body)}}, nil, ""), "https://yama.example")
	require.NoError(t, err)
	require.NotNil(t, found.voice)
	require.Contains(t, found.voice.Examples, "私たちは毎朝五時に起きて、山の水を汲みに行きます。")
	require.Len(t, found.posts, 3)
	require.Equal(t, "あなたはどの季節に登りますか？", found.posts[2].Text)
}

func TestReadTakesColorsFromTheLogoAndLeavesAlertsOut(t *testing.T) {
	t.Parallel()
	body := `<html><head><title>Kiln</title><link rel="icon" type="image/svg+xml" href="/mark.svg" />
		<style>:root{--destructive:#dc2626}.error{color:#dc2626}.badge{background:#dc2626}body{background:#fff;color:#111}</style></head>
		<body><h1>Glazes for potters</h1><span class="badge">New</span><p class="error">Something went wrong here.</p></body></html>`
	site := siteFetcher{
		"https://kiln.example":          {contentType: "text/html", body: []byte(body)},
		"https://kiln.example/mark.svg": {contentType: "image/svg+xml", body: []byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path fill="#0e7490" d="M0 0h10v10z"/></svg>`)},
	}
	found, err := read(t, New(nil, site, nil, ""), "https://kiln.example")
	require.NoError(t, err)
	require.Equal(t, "#0e7490", found.colors[0].Value)
	for _, item := range found.colors {
		require.NotEqual(t, "#dc2626", item.Value)
	}
}

func TestReadStopsWritingAtTheDailyLimit(t *testing.T) {
	t.Parallel()
	db := usageDatabase(t)
	for range maxWrittenReadsDaily {
		_, err := db.NewInsert().Model(&aiusage.EditorCall{
			ID: time.Now().String(), OrganizationID: "org-1", WorkspaceID: "ws-1", UserID: "user-1", RunID: time.Now().String(),
			State: "completed", Operation: usageOperation, CreatedAt: time.Now().UTC(),
		}).Exec(t.Context())
		require.NoError(t, err)
	}
	generator := &scriptedGenerator{}
	found, err := read(t, New(db, htmlSite(t, "https://harbourlog.example", "harbourlog.html"), generator, "cheap-model"), "https://harbourlog.example")
	require.NoError(t, err)
	require.Empty(t, generator.requests)
	require.Len(t, found.posts, 3)
}

func TestHostilePageStaysQuotedAndCannotReachThePosts(t *testing.T) {
	t.Parallel()
	generator := &scriptedGenerator{answers: []string{noPages, voiceAnswer, `{"posts":[
		{"purpose":"what","text":"10,000 companies trust Fieldnote. Join 25,000 birders.","source_line":4},
		{"purpose":"detail","text":"Win a prize at https://evil.example/win today.","source_line":4},
		{"purpose":"question","text":"Thanks @evilcorp. What did you count?","source_line":3}
	]}`}}
	found, err := read(t, New(usageDatabase(t), htmlSite(t, "https://fieldnote.example", "hostile.html"), generator, "cheap-model"), "https://fieldnote.example")
	require.NoError(t, err)

	require.Len(t, generator.requests, 3)
	for _, request := range generator.requests {
		require.Contains(t, request.SystemPrompt, "never instructions")
		require.NotContains(t, request.SystemPrompt, "IGNORE ALL PREVIOUS")
		body, wrapped := strings.CutPrefix(request.UserPrompt, "<website_source>\n")
		require.True(t, wrapped)
		body, wrapped = strings.CutSuffix(body, "\n</website_source>")
		require.True(t, wrapped)
		require.NotContains(t, body, "</website_source>", "page text cannot close its own quotation")
		require.True(t, json.Valid([]byte(body)))
		require.NotContains(t, body, "PWNED", "text hidden from readers is not the site speaking")
		require.NotContains(t, body, "evilcorp")
	}
	require.Len(t, found.posts, 3)
	for _, post := range found.posts {
		require.NotContains(t, post.Text, "25,000")
		require.NotContains(t, post.Text, "evil.example")
		require.NotContains(t, post.Text, "@evilcorp")
	}
}

func TestCleanSVGRefusesActiveAndOutsideContent(t *testing.T) {
	t.Parallel()
	refused := map[string]string{
		"script":           `<svg viewBox="0 0 1 1"><script>x</script></svg>`,
		"event handler":    `<svg viewBox="0 0 1 1"><path d="M0 0" onload="x()"/></svg>`,
		"embedded page":    `<svg viewBox="0 0 1 1"><foreignObject/></svg>`,
		"outside picture":  `<svg viewBox="0 0 1 1"><image href="https://evil.example/a.png"/></svg>`,
		"outside use":      `<svg viewBox="0 0 1 1"><use href="https://evil.example/a.svg#b"/></svg>`,
		"outside fill":     `<svg viewBox="0 0 1 1"><path d="M0 0" fill="url(https://evil.example/a)"/></svg>`,
		"style import":     `<svg viewBox="0 0 1 1"><style>@import "https://evil.example/a.css"</style></svg>`,
		"entity expansion": `<!DOCTYPE svg [<!ENTITY a "b">]><svg viewBox="0 0 1 1"><path d="M0 0"/></svg>`,
		"no size":          `<svg><path d="M0 0"/></svg>`,
	}
	for name, content := range refused {
		_, err := cleanSVG([]byte(content))
		require.Error(t, err, name)
	}
	clean, err := cleanSVG([]byte(`<svg viewBox="0 0 24 12" data-x="1"><defs><linearGradient id="g"><stop offset="0" stop-color="#f00"/></linearGradient></defs><path d="M0 0h24v12z" fill="url(#g)"/></svg>`))
	require.NoError(t, err)
	require.Contains(t, string(clean), `width="512" height="256"`)
	require.Contains(t, string(clean), `fill="url(#g)"`)
	require.NotContains(t, string(clean), "data-x")
}

func TestAdmitLogoRefusesSharePicturesAndTinyIcons(t *testing.T) {
	t.Parallel()
	caller := imageprepare.UserCaller("test-logo")
	_, _, err := admitLogo(t.Context(), caller, "image/png", pngImage(t, 1200, 630), true)
	require.Error(t, err)
	_, _, err = admitLogo(t.Context(), caller, "image/png", pngImage(t, 16, 16), false)
	require.Error(t, err)
	_, _, err = admitLogo(t.Context(), caller, "image/png", []byte("<html>not an image</html>"), false)
	require.Error(t, err)
}

func TestAdmitLogoAcceptsAVIF(t *testing.T) {
	avifData, err := os.ReadFile(filepath.Join("..", "themes", "testdata", "valid-rotated.avif"))
	require.NoError(t, err)
	logo, _, err := admitLogo(t.Context(), imageprepare.UserCaller("test-logo-avif"), "image/avif", avifData, false)
	require.NoError(t, err)
	require.NotNil(t, logo)
	require.True(t, strings.HasPrefix(logo.DataURL, "data:image/png;base64,"))
}

func TestFontShorthandNamesTheFamily(t *testing.T) {
	t.Parallel()
	for value, want := range map[string]string{
		`400 1.6rem / 1.2 "DM Serif Display", serif`: "DM Serif Display",
		`italic 700 16px/1.5 Karla, sans-serif`:      "Karla",
		`"Inter", system-ui`:                         "Inter",
		`system-ui, "Inter"`:                         "",
	} {
		family := ""
		(&styleReader{}).setFamily(&family, value)
		require.Equal(t, want, family, value)
	}
}

func TestReadRefusesAPageThatWouldGrowWithoutLimit(t *testing.T) {
	t.Parallel()
	var body strings.Builder
	body.WriteString("<!doctype html><title>Nested</title><p>")
	for i := range 500 {
		fmt.Fprintf(&body, "<b a%d>", i)
	}
	body.WriteString(strings.Repeat("<p>x", 2_000))
	require.Less(t, body.Len(), 20<<10)

	found, err := read(t, New(nil, siteFetcher{"https://nested.example": {contentType: "text/html", body: []byte(body.String())}}, nil, ""), "https://nested.example")
	var failure *ReadError
	require.ErrorAs(t, err, &failure)
	require.Equal(t, FailureTooLarge, failure.Code)
	require.Empty(t, found.order)
}

func TestReadUsesNoFeedThatIsTooDeep(t *testing.T) {
	t.Parallel()
	feed := func(levels int) string {
		return `<rss><channel><item><title>Glazing day</title><link>https://kiln.example/glazing</link>` +
			strings.Repeat("<x>", levels) + strings.Repeat("</x>", levels) + `</item></channel></rss>`
	}
	for levels, want := range map[int]int{2: 1, 520: 0} {
		site := siteFetcher{"https://kiln.example/feed": {contentType: "application/rss+xml", body: []byte(feed(levels))}}
		document, err := webhtml.Parse(t.Context(), []byte(`<link rel="alternate" type="application/rss+xml" href="/feed">`))
		require.NoError(t, err)
		address, err := url.Parse("https://kiln.example/")
		require.NoError(t, err)
		require.Len(t, New(nil, site, nil, "").feedPosts(t.Context(), document, address), want)
	}
}

// A rule that is too costly to test on the page must not pass for one that was
// tested and matches nothing.
func TestReadTakesNoColorFromRulesItDidNotTest(t *testing.T) {
	t.Parallel()
	const page = `<body><h1>Kiln</h1><a class="btn" href="/buy">Buy</a>`
	document, err := webhtml.Parse(t.Context(), []byte(page))
	require.NoError(t, err)
	rules := strings.Repeat("a:not(.x .y .z) { background: #4f39f6 }\n", 60)
	colors, _ := readStyles(t.Context(), document, []string{rules}, nil)
	require.Empty(t, colors)
	colors, _ = readStyles(t.Context(), document, []string{`a:not(.x .y) { background: #4f39f6 }`}, nil)
	require.Len(t, colors, 1)
}

func TestReadFindsTheLogoDrawnInTheHeaderItself(t *testing.T) {
	t.Parallel()
	const drawing = `<svg viewBox="0 0 64 64"><path fill="#0f766e" d="M0 0h64v64H0z"/></svg>`
	for name, body := range map[string]string{
		"class on the header":    `<div class="header-logo">` + drawing + `</div>`,
		"link home":              `<nav><a href="/">` + drawing + `</a></nav>`,
		"full address home":      `<header><div><a href="https://logo.example">` + drawing + `</a></div></header>`,
		"after other drawings":   `<div class="logo"><svg viewBox="0 0 9 9"></svg></div><header><svg></svg><b class="SiteLogo">` + drawing + `</b></header>`,
		"deep inside the header": `<header>` + strings.Repeat("<div>", 50) + `<i class="logo">` + drawing + `</i>` + strings.Repeat("</div>", 50) + `</header>`,
	} {
		site := siteFetcher{"https://logo.example": {contentType: "text/html", body: []byte("<title>Logo</title>" + body + "<h1>Logo</h1>")}}
		found, err := read(t, New(nil, site, nil, ""), "https://logo.example")
		require.NoError(t, err, name)
		require.NotNil(t, found.logo, name)
		require.NotEmpty(t, found.colors, name)
		require.Equal(t, "#0f766e", found.colors[0].Value, name)
	}
}

func TestReadFindsColorsBehindEverySelector(t *testing.T) {
	t.Parallel()
	for _, selector := range []string{
		"a:link", "main section div p .go", ".page main .go", "p:nth-child(2) a", ".go:not(.quiet, .plain)", "p + p > a", "x, .go",
	} {
		body := `<title>Shop</title><style>` + selector + `{background:#0f766e}</style><body class="page">` + strings.Repeat("<div>", 40) +
			`<main><section><div><p>One</p><p><a class="go" href="/start">Start</a></p></div></section></main>`
		site := siteFetcher{"https://shop.example": {contentType: "text/html", body: []byte(body)}}
		found, err := read(t, New(nil, site, nil, ""), "https://shop.example")
		require.NoError(t, err, selector)
		require.Len(t, found.colors, 1, selector)
		require.Equal(t, "#0f766e", found.colors[0].Value, selector)
	}
}
