package publicationdiscovery

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/services/sourcecontext"
	"github.com/stretchr/testify/require"
)

// scriptedModel answers the web search from replies, in order, and the request
// for the person's own ideas with own. With slowNews the search never answers.
type scriptedModel struct {
	own      string
	replies  []string
	slowNews bool
	lock     sync.Mutex
	requests []ai.GenerateRequest
}

func (*scriptedModel) SupportsWebSearch() bool { return true }

func (model *scriptedModel) Generate(ctx context.Context, request ai.GenerateRequest) (ai.GenerateResult, error) {
	if request.WebSearch.Enabled && model.slowNews {
		<-ctx.Done()
		return ai.GenerateResult{}, ctx.Err()
	}
	model.lock.Lock()
	defer model.lock.Unlock()
	if !request.WebSearch.Enabled {
		return ai.GenerateResult{Text: model.own}, nil
	}
	reply := model.replies[min(len(model.requests), len(model.replies)-1)]
	model.requests = append(model.requests, request)
	return ai.GenerateResult{Text: reply}, nil
}

// pages answers for the web: a listed page loads, "slow" pages hang until the
// caller gives up, and every other page refuses.
type pages map[string]string

func (web pages) Load(ctx context.Context, url string) (sourcecontext.Document, error) {
	if strings.Contains(url, "slow") {
		<-ctx.Done()
		return sourcecontext.Document{}, sourcecontext.ErrTimeout
	}
	title, ok := web[url]
	if !ok {
		return sourcecontext.Document{}, sourcecontext.ErrHTTPStatus
	}
	return sourcecontext.Document{Title: title, Text: "words"}, nil
}

type fields map[string]any

func cite(url, published string, primary bool) fields {
	return fields{"title": "As cited", "url": url, "publisher": "Example", "published_at": published, "supports": "The change", "primary": primary}
}

func idea(title string, sources []fields, changes ...fields) fields {
	made := fields{
		"title": title, "why_it_fits": "Fits", "why_now": "New", "hook": "Did you see this?", "signal_date": "2026-12-20",
		"sources": sources,
	}
	for _, change := range changes {
		for key, value := range change {
			made[key] = value
		}
	}
	return made
}

func reply(t *testing.T, ideas ...fields) string {
	t.Helper()
	encoded, err := json.Marshal(fields{"opportunities": ideas})
	require.NoError(t, err)
	return string(encoded)
}

func discover(t *testing.T, model *scriptedModel, web pages) (Result, error) {
	t.Helper()
	service, err := New(model, Config{Model: "test", SourceLoader: web})
	require.NoError(t, err)
	service.pageTimeout, service.newsTimeout = 50*time.Millisecond, 50*time.Millisecond
	service.now = func() time.Time { return time.Date(2026, 12, 23, 9, 0, 0, 0, time.UTC) }
	return service.Discover(t.Context(), Input{Voice: VoiceContext{Name: "Editor"}, Platforms: []string{"linkedin", "devnull"}, Limit: 8})
}

func titles(result Result) []string {
	found := make([]string, 0, len(result.Opportunities))
	for _, opportunity := range result.Opportunities {
		found = append(found, opportunity.Title)
	}
	return found
}

func TestOneBadIdeaDoesNotCostTheOthers(t *testing.T) {
	const good = "https://example.com/release"
	fresh := func(url string) []fields { return []fields{cite(url, "2026-12-19", true)} }
	model := &scriptedModel{replies: []string{reply(t,
		idea("Good", fresh(good)),
		idea("Page refuses", fresh("https://blocked.example/post")),
		idea("Page hangs", fresh("https://slow.example/post")),
		idea("Private address", fresh("http://127.0.0.1/admin")),
		idea("Odd date", []fields{cite(good, "last week", true)}),
		idea("Old source", []fields{cite(good, "2026-10-01", true)}),
		idea("Old signal", fresh(good), fields{"signal_date": "2026-09-01"}),
		idea("No hook", fresh(good), fields{"hook": " "}),
	)}}

	result, err := discover(t, model, pages{good: "Version 2 is out"})

	require.NoError(t, err)
	require.Equal(t, []string{"Good"}, titles(result))
	require.Equal(t, "Version 2 is out", result.Opportunities[0].Sources[0].Title, "the page's own title replaces the model's")
	require.Len(t, model.requests, 1, "one surviving idea needs no second request")
}

func TestAnIdeaKeepsOnlyThePagesThatLoaded(t *testing.T) {
	const report = "https://news.example/report"
	model := &scriptedModel{replies: []string{reply(t,
		idea("Reported", []fields{cite("https://blocked.example/post", "2026-12-20", true), cite(report, "2026-12-20", false)}),
		idea("Only an old page loads", []fields{cite("https://blocked.example/new", "2026-12-20", true), cite("https://example.com/old", "2025-01-01", true)}),
	)}}

	result, err := discover(t, model, pages{report: "Report", "https://example.com/old": "Old"})

	require.NoError(t, err)
	require.Equal(t, []string{"Reported"}, titles(result))
	require.Len(t, result.Opportunities[0].Sources, 1)
	require.Equal(t, report, result.Opportunities[0].Sources[0].URL)
	require.False(t, result.Opportunities[0].Sources[0].Primary, "a news report is never passed off as a primary source")
}

func TestDiscoveryAsksOnceMoreWhenNoIdeaSurvives(t *testing.T) {
	const good = "https://example.com/release"
	useless := reply(t, idea("Unverified", []fields{cite("https://blocked.example/post", "2026-12-20", true)}))
	useful := reply(t, idea("Verified", []fields{cite(good, "2026-12-20", true)}))

	for name, first := range map[string]string{"no page loads": useless, "broken JSON": "{"} {
		t.Run(name, func(t *testing.T) {
			model := &scriptedModel{replies: []string{first, useful}}
			result, err := discover(t, model, pages{good: "Release"})
			require.NoError(t, err)
			require.Equal(t, []string{"Verified"}, titles(result))
			require.Len(t, model.requests, 2)
			require.NotEqual(t, model.requests[0].UserPrompt, model.requests[1].UserPrompt, "the second request says what went wrong")
		})
	}

	model := &scriptedModel{replies: []string{useless}}
	_, err := discover(t, model, pages{})
	require.ErrorIs(t, err, ErrInvalidOutput)
	require.Len(t, model.requests, 2, "the model gets one more try, never two")
}

func TestIdeasCannotCiteMorePagesThanTheSearchReturned(t *testing.T) {
	web := pages{}
	ideas := make([]fields, 0, 3)
	for index := range 3 {
		sources := make([]fields, 0, 4)
		for page := range 4 {
			url := fmt.Sprintf("https://example.com/%d/%d", index, page)
			web[url] = "Page"
			sources = append(sources, cite(url, "2026-12-20", true))
		}
		ideas = append(ideas, idea(fmt.Sprintf("Idea %d", index), sources))
	}
	result, err := discover(t, &scriptedModel{replies: []string{reply(t, ideas...)}}, web)
	require.NoError(t, err)
	require.Equal(t, []string{"Idea 0", "Idea 1"}, titles(result))
}

func TestOwnIdeasArriveWhenTheWebHasNothing(t *testing.T) {
	own := fields{"title": "What I stopped doing", "why_it_fits": "Fits", "why_now": "Any day", "hook": "I stopped doing this."}
	borrowed := idea("Uninvited news", []fields{cite("https://example.com/release", "2026-12-20", true)})
	model := &scriptedModel{own: reply(t, own, borrowed), replies: []string{"{"}}

	result, err := discover(t, model, pages{"https://example.com/release": "Release"})

	require.NoError(t, err)
	require.Equal(t, []string{"What I stopped doing"}, titles(result), "news needs a web search behind it")
	require.Len(t, model.requests, 1, "nobody waits for a second search when there are ideas to show")
}

func TestOwnIdeasComeBeforeNews(t *testing.T) {
	const good = "https://example.com/release"
	own := fields{"title": "What I stopped doing", "why_it_fits": "Fits", "why_now": "Any day", "hook": "I stopped doing this."}
	news := []fields{cite(good, "2026-12-20", true)}
	model := &scriptedModel{own: reply(t, own), replies: []string{reply(t, idea("what i stopped doing", news), idea("Release", news))}}

	result, err := discover(t, model, pages{good: "Release"})

	require.NoError(t, err)
	require.Equal(t, []string{"What I stopped doing", "Release"}, titles(result))
	require.Equal(t, "opportunity-2", result.Opportunities[1].ID)
}

func TestASlowNewsSearchDoesNotHoldBackOwnIdeas(t *testing.T) {
	own := fields{"title": "What I stopped doing", "why_it_fits": "Fits", "why_now": "Any day", "hook": "I stopped doing this."}
	started := time.Now()

	result, err := discover(t, &scriptedModel{own: reply(t, own), slowNews: true}, pages{})

	require.NoError(t, err)
	require.Equal(t, []string{"What I stopped doing"}, titles(result))
	require.Less(t, time.Since(started), 5*time.Second)
}
