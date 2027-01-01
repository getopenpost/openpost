package githubstars

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"sync"
	"time"

	"github.com/openpost/backend/internal/bounded"
	"github.com/openpost/backend/internal/netguard"
)

const (
	repositoryAPIURL = "https://api.github.com/repos/getopenpost/openpost"
	maxResponseBytes = 64 << 10
	maxRedirects     = 3
	requestTimeout   = 3 * time.Second
	successCacheTTL  = 24 * time.Hour
	failureCacheTTL  = 15 * time.Minute
)

type Options struct {
	HTTPClient *http.Client
	Now        func() time.Time
}

type Service struct {
	client *http.Client
	now    func() time.Time

	mu          sync.Mutex
	count       int
	hasCount    bool
	nextCheckAt time.Time
}

type githubRepository struct {
	StargazersCount int `json:"stargazers_count"`
}

func NewService(options Options) *Service {
	now := options.Now
	if now == nil {
		now = time.Now
	}

	client := netguard.NewFixedHostClient(requestTimeout, netguard.WithMaxRedirects(maxRedirects))
	if options.HTTPClient != nil {
		boundedClient := *options.HTTPClient
		boundedClient.CheckRedirect = client.CheckRedirect
		client = &boundedClient
	}
	client.CheckRedirect = wrapRedirectPolicy(client.CheckRedirect)

	return &Service{client: client, now: now}
}

func (s *Service) Count(ctx context.Context) (int, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()

	now := s.now().UTC()
	if !s.nextCheckAt.IsZero() && now.Before(s.nextCheckAt) {
		return s.count, s.hasCount
	}

	count, ok := s.fetch(ctx)
	if ok {
		s.count = count
		s.hasCount = true
		s.nextCheckAt = now.Add(successCacheTTL)
		return count, true
	}

	s.nextCheckAt = now.Add(failureCacheTTL)
	return s.count, s.hasCount
}

func (s *Service) fetch(ctx context.Context) (int, bool) {
	requestCtx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()

	req, err := http.NewRequestWithContext(requestCtx, http.MethodGet, repositoryAPIURL, nil)
	if err != nil {
		return 0, false
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("X-GitHub-Api-Version", "2022-11-28")
	req.Header.Set("User-Agent", "openpost-star-count")

	resp, err := s.client.Do(req)
	if err != nil {
		return 0, false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return 0, false
	}

	body, err := bounded.Prefix(resp.Body, maxResponseBytes+1)
	if err != nil || len(body) > maxResponseBytes {
		return 0, false
	}

	var repository githubRepository
	if err := json.Unmarshal(body, &repository); err != nil || repository.StargazersCount < 0 {
		return 0, false
	}
	return repository.StargazersCount, true
}

func wrapRedirectPolicy(policy func(*http.Request, []*http.Request) error) func(*http.Request, []*http.Request) error {
	return func(req *http.Request, via []*http.Request) error {
		if err := policy(req, via); err != nil {
			if errors.Is(err, netguard.ErrTooManyRedirects) {
				return errors.New("GitHub star lookup stopped after three redirects")
			}
			return errors.New("GitHub star lookup refused a cross-host redirect")
		}
		return nil
	}
}
