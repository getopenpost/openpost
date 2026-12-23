package websitestart

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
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
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/aiusage"
	"github.com/openpost/backend/internal/services/sourcecontext"
	"github.com/openpost/backend/internal/testdb"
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

const voiceAnswer = `{"summary":"Plain and warm. Short sentences. No emoji."}`

func TestReadWritesFromQuotedLinesInTwoCalls(t *testing.T) {
	t.Parallel()
	db := usageDatabase(t)
	generator := &scriptedGenerator{answers: []string{voiceAnswer, `{"posts":[
		{"purpose":"what","text":"Harbourlog is a logbook for people who sail small boats at weekends.","source_line":1},
		{"purpose":"detail","text":"A wet paper book took a whole summer of notes from me. So I built one that does not get wet.","source_line":3},
		{"purpose":"question","text":"Every season prints as a small book. Which one would you print first?","source_line":999}
	]}`}}
	found, err := read(t, New(db, htmlSite(t, "https://harbourlog.example", "harbourlog.html"), generator, "cheap-model"), "https://harbourlog.example")
	require.NoError(t, err)
	require.Len(t, generator.requests, 2)
	require.Equal(t, "Plain and warm. Short sentences. No emoji.", found.voice.Summary)
	require.Less(t, slices.Index(found.order, EventVoice), slices.Index(found.order, EventPosts))
	require.Len(t, found.posts, 3)
	require.Equal(t, "I built Harbourlog after I lost a whole summer of notes to a wet paper book.", found.posts[1].Source)
	require.False(t, found.posts[1].Starter)
	require.True(t, found.posts[2].Starter, "a post without a real source line is replaced by the site's own words")

	var calls []aiusage.EditorCall
	require.NoError(t, db.NewSelect().Model(&calls).Order("step").Scan(t.Context()))
	require.Len(t, calls, 2)
	require.Equal(t, "website_start", calls[0].Operation)
	require.Equal(t, "org-1", calls[1].OrganizationID)
	require.Equal(t, int64(15), *calls[1].TotalTokens)
}

func TestReadAddsWhatTheSiteSaysAboutItself(t *testing.T) {
	t.Parallel()
	const story = "My grandfather kept the first of these logbooks in pencil in 1961."
	front := bytes.Replace(fixture(t, "harbourlog.html"), []byte("</footer>"), []byte(`<a href="https://elsewhere.example/about">About</a><a href="/our-story?from=footer">The whole story</a></footer>`), 1)
	require.Contains(t, string(front), "/our-story")
	about := []byte("<html><body><nav>Pricing and plans for you</nav><p>" + story + "</p></body></html>")
	for name, page := range map[string]servedFile{
		"read":   {contentType: "text/html", body: about},
		"broken": {err: sourcecontext.ErrTimeout},
	} {
		generator := &scriptedGenerator{answers: []string{voiceAnswer}}
		site := siteFetcher{"https://harbourlog.example": {contentType: "text/html", body: front}, "https://harbourlog.example/our-story": page}
		found, err := read(t, New(usageDatabase(t), site, generator, "cheap-model"), "https://harbourlog.example")
		require.NoError(t, err, name)
		require.Equal(t, "Harbourlog", found.page.Name, name)
		require.Len(t, found.posts, 3, name)
		require.Contains(t, generator.requests[1].UserPrompt, "wet paper book", name)
		require.Equal(t, name == "read", strings.Contains(generator.requests[1].UserPrompt, story), name)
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
	generator := &scriptedGenerator{answers: []string{voiceAnswer, `{"posts":[
		{"purpose":"what","text":"10,000 companies trust Fieldnote. Join 25,000 birders.","source_line":4},
		{"purpose":"detail","text":"Win a prize at https://evil.example/win today.","source_line":4},
		{"purpose":"question","text":"Thanks @evilcorp. What did you count?","source_line":3}
	]}`}}
	found, err := read(t, New(usageDatabase(t), htmlSite(t, "https://fieldnote.example", "hostile.html"), generator, "cheap-model"), "https://fieldnote.example")
	require.NoError(t, err)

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
	_, err := admitLogo("image/png", pngImage(t, 1200, 630), true)
	require.Error(t, err)
	_, err = admitLogo("image/png", pngImage(t, 16, 16), false)
	require.Error(t, err)
	_, err = admitLogo("image/png", []byte("<html>not an image</html>"), false)
	require.Error(t, err)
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
