package publicationdiscovery

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/services/sourcecontext"
)

const (
	defaultTimeout           = 3 * time.Minute
	defaultResultLimit       = 6
	maxOutputTokens          = 10_000
	maxAttempts              = 2
	webSearchMaxResults      = 8
	webSearchMaxUses         = 1
	webSearchMaxTotalResults = webSearchMaxResults * webSearchMaxUses
	webSearchMaxCharacters   = 1_200
	// A page that has not answered by now is left out of the idea citing it.
	defaultPageTimeout = 5 * time.Second

	// The person's own ideas take a few seconds. Once they are in, the news gets
	// until this long after the start, so nobody waits for a slow search.
	defaultNewsTimeout = 16 * time.Second
)

type Config struct {
	Model        string
	Timeout      time.Duration
	SourceLoader sourcecontext.Loader
}

type Service struct {
	generator   ai.Generator
	model       string
	timeout     time.Duration
	pageTimeout time.Duration
	newsTimeout time.Duration
	now         func() time.Time
	sources     sourcecontext.Loader
}

func New(generator ai.Generator, config Config) (*Service, error) {
	if generator == nil {
		return nil, fmt.Errorf("%w: AI generator is required", ErrUnavailable)
	}
	model := strings.TrimSpace(config.Model)
	if model == "" {
		return nil, fmt.Errorf("%w: AI model is required", ErrUnavailable)
	}
	if config.SourceLoader == nil {
		return nil, fmt.Errorf("%w: citation source loader is required", ErrUnavailable)
	}
	timeout := config.Timeout
	if timeout <= 0 {
		timeout = defaultTimeout
	}
	return &Service{
		generator:   generator,
		model:       model,
		timeout:     timeout,
		pageTimeout: defaultPageTimeout,
		newsTimeout: defaultNewsTimeout,
		now:         func() time.Time { return time.Now().UTC() },
		sources:     config.SourceLoader,
	}, nil
}

// Discover asks two questions at once: what the person can say from their own
// work, and what is new on the web. Either answer alone is a useful result, so
// a search that finds nothing never costs the ideas that need no search.
func (service *Service) Discover(ctx context.Context, input Input) (Result, error) {
	if service == nil || service.generator == nil || service.now == nil {
		return Result{}, ErrUnavailable
	}
	now := service.now().UTC()
	normalized, err := validateAndNormalizeInput(input, now)
	if err != nil {
		return Result{}, err
	}
	requestCtx, cancel := context.WithTimeout(ctx, service.timeout)
	defer cancel()

	questions := service.questions(normalized.Limit)
	for range maxAttempts {
		service.askAll(requestCtx, questions, normalized, now)
		if err := requestCtx.Err(); err != nil {
			return Result{}, err
		}
		if opportunities := mergeOpportunities(questions); len(opportunities) > 0 {
			return Result{GeneratedAt: now, Model: service.model, Opportunities: opportunities}, nil
		}
		for _, question := range questions {
			if question.err != nil {
				return Result{}, fmt.Errorf("discover publication opportunities: %w", question.err)
			}
		}
	}
	return Result{}, invalidOutput("no opportunity could be verified")
}

// askAll asks every question side by side. Ideas that are already in hand end a
// news search that runs late; without them the search keeps its full time.
func (service *Service) askAll(ctx context.Context, questions []*question, input Input, now time.Time) {
	newsCtx, stopNews := context.WithCancel(ctx)
	defer stopNews()
	late := time.Now().Add(service.newsTimeout)
	var workers sync.WaitGroup
	for _, question := range questions {
		workers.Go(func() {
			if question.webSearch {
				service.ask(newsCtx, question, input, now)
				return
			}
			service.ask(ctx, question, input, now)
			if len(question.found) > 0 {
				time.AfterFunc(time.Until(late), stopNews)
			}
		})
	}
	workers.Wait()
}

// question is one request for ideas and what came back from its last try.
type question struct {
	webSearch bool
	limit     int
	found     []Opportunity
	dropped   []dropReason
	err       error
}

func (service *Service) questions(limit int) []*question {
	provider, ok := service.generator.(interface{ SupportsWebSearch() bool })
	timely := 0
	if ok && provider.SupportsWebSearch() {
		timely = limit / 2
	}
	questions := []*question{{limit: limit - timely}}
	if timely > 0 {
		questions = append(questions, &question{webSearch: true, limit: timely})
	}
	return questions
}

func (service *Service) ask(ctx context.Context, question *question, input Input, now time.Time) {
	input.Limit = question.limit
	prompt, err := discoveryPrompt(input, now)
	if err != nil {
		question.err = fmt.Errorf("%w: could not encode discovery context", ErrInvalidInput)
		return
	}
	if len(question.dropped) > 0 {
		prompt += "\n" + repairInstructions(question.dropped, question.webSearch)
	}
	instructions := ownWorkInstructions
	if question.webSearch {
		instructions = researchInstructions
	}
	generated, err := service.generator.Generate(ctx, ai.GenerateRequest{
		Model:           service.model,
		SystemPrompt:    instructions + "\n" + discoverySystemPrompt,
		UserPrompt:      prompt,
		ResponseSchema:  discoveryResponseSchema(input, question.webSearch),
		MaxOutputTokens: maxOutputTokens,
		ReasoningEffort: ai.ReasoningEffortLow,
		WebSearch: ai.WebSearchConfig{
			Enabled:                question.webSearch,
			MaxResults:             webSearchMaxResults,
			MaxUses:                webSearchMaxUses,
			MaxTotalResults:        webSearchMaxTotalResults,
			MaxCharactersPerResult: webSearchMaxCharacters,
			Context:                ai.WebSearchContextLow,
		},
	})
	question.err = err
	if err != nil {
		slog.WarnContext(ctx, "A search for publication ideas failed", "web_search", question.webSearch, "error", err)
		return
	}
	question.found, question.dropped = service.usableOpportunities(ctx, generated.Text, input, now, question.webSearch)
	if len(question.dropped) > 0 {
		slog.InfoContext(ctx, "Publication ideas were left out",
			"web_search", question.webSearch, "kept", len(question.found), "reasons", question.dropped)
	}
}

// mergeOpportunities puts the person's own ideas first and names each one.
func mergeOpportunities(questions []*question) []Opportunity {
	seen := make(map[string]struct{})
	merged := make([]Opportunity, 0)
	for _, question := range questions {
		for _, opportunity := range question.found {
			key := strings.ToLower(opportunity.Title)
			if _, duplicate := seen[key]; duplicate {
				continue
			}
			seen[key] = struct{}{}
			opportunity.ID = fmt.Sprintf("opportunity-%d", len(merged)+1)
			merged = append(merged, opportunity)
		}
	}
	return merged
}

// usableOpportunities keeps every idea that holds up on its own. Each idea or
// source left out adds one reason code, never any of its content.
func (service *Service) usableOpportunities(ctx context.Context, text string, input Input, now time.Time, webSearch bool) ([]Opportunity, []dropReason) {
	candidates, dropped := parseOpportunities(text, input, now, webSearch)
	if !webSearch {
		return candidates, dropped
	}
	titles := service.loadCitedPages(ctx, candidates)
	kept := make([]Opportunity, 0, len(candidates))
	for _, candidate := range candidates {
		loaded := make([]SourceCitation, 0, len(candidate.Sources))
		for _, source := range candidate.Sources {
			title, ok := titles[source.URL]
			if !ok {
				dropped = append(dropped, dropPageUnavailable)
				continue
			}
			if title, err := requiredText(title, maxSourceTitle); err == nil {
				source.Title = title
			}
			loaded = append(loaded, source)
		}
		if !hasRecentSource(loaded, now) {
			dropped = append(dropped, dropNoRecentSource)
			continue
		}
		candidate.Sources = loaded
		kept = append(kept, candidate)
	}
	return kept, dropped
}

// loadCitedPages opens every cited page once and returns the titles of those
// that answered in time. The search budget bounds how many there can be.
func (service *Service) loadCitedPages(ctx context.Context, opportunities []Opportunity) map[string]string {
	var (
		lock    sync.Mutex
		workers sync.WaitGroup
		titles  = make(map[string]string)
		asked   = make(map[string]struct{})
	)
	for _, opportunity := range opportunities {
		for _, source := range opportunity.Sources {
			if _, duplicate := asked[source.URL]; duplicate {
				continue
			}
			asked[source.URL] = struct{}{}
			workers.Go(func() {
				pageCtx, cancel := context.WithTimeout(ctx, service.pageTimeout)
				defer cancel()
				document, err := service.sources.Load(pageCtx, source.URL)
				if err != nil {
					return
				}
				lock.Lock()
				defer lock.Unlock()
				titles[source.URL] = document.Title
			})
		}
	}
	workers.Wait()
	return titles
}

var _ Discoverer = (*Service)(nil)
