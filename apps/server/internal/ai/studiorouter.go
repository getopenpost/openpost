package ai

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/openpost/backend/internal/netguard"
)

const (
	StudioRouterURL = "https://api.studiorouter.com"

	studioRouterAnswerLimit  = 8 << 20
	studioRouterMessageLimit = 500
)

// StudioRouter calls the Studio Router API (https://studiorouter.com/docs).
type StudioRouter struct {
	base     string
	http     *http.Client
	download *http.Client
}

var _ MediaProvider = (*StudioRouter)(nil)

func NewStudioRouter(base string) *StudioRouter {
	base = strings.TrimRight(strings.TrimSpace(base), "/")
	if base == "" {
		base = StudioRouterURL
	}
	schemes := []string{"https"}
	if strings.HasPrefix(base, "http://") {
		schemes = append(schemes, "http")
	}
	return &StudioRouter{
		base: base,
		// A redirect would carry the workspace key to another address.
		http: &http.Client{Timeout: 5 * time.Minute, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
		// Results are links, so they are fetched like any outside URL and without the key.
		download: netguard.NewHTTPClient(0, netguard.URLPolicy{Label: "result link", AllowedSchemes: schemes, AllowCustomPorts: len(schemes) > 1}),
	}
}

func (c *StudioRouter) MediaModels(ctx context.Context) ([]GenerationModel, error) {
	var answer struct {
		Data []struct {
			GenerationModel
			Modes []struct {
				GenerationMode
				Mode string `json:"mode"`
			} `json:"modes"`
		} `json:"data"`
	}
	if err := c.call(ctx, "", http.MethodGet, "/v1/models", nil, nil, &answer); err != nil {
		return nil, err
	}
	models := make([]GenerationModel, 0, len(answer.Data))
	for _, item := range answer.Data {
		model := item.GenerationModel
		model.Modes = make([]GenerationMode, 0, len(item.Modes))
		for _, entry := range item.Modes {
			mode := entry.GenerationMode
			mode.ID = entry.Mode
			if mode.ID != "" {
				model.Modes = append(model.Modes, mode)
			}
		}
		if model.ID != "" && len(model.Modes) > 0 {
			models = append(models, model)
		}
	}
	if len(models) == 0 {
		return nil, ErrMediaUnavailable
	}
	return models, nil
}

func (c *StudioRouter) CheckMediaKey(ctx context.Context, key string) error {
	return c.call(ctx, key, http.MethodGet, "/v1/balance", nil, nil, &struct{}{})
}

func (c *StudioRouter) EstimateMedia(ctx context.Context, key string, request MediaRequest) (int64, error) {
	var answer struct {
		USD *float64 `json:"estimated_cost_usd"`
	}
	if err := c.send(ctx, key, "/v1/estimate", "", request, &answer); err != nil {
		return 0, err
	}
	cost := microusd(answer.USD)
	if cost == nil {
		return 0, ErrMediaUnavailable
	}
	return *cost, nil
}

func (c *StudioRouter) UploadMedia(ctx context.Context, key, contentType string, size int64, body io.Reader) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.base+"/v1/files", body)
	if err != nil {
		return "", err
	}
	req.ContentLength = size
	req.Header.Set("Content-Type", contentType)
	var answer struct {
		URL string `json:"url"`
	}
	if err := c.do(req, key, &answer); err != nil {
		return "", err
	}
	if answer.URL == "" {
		return "", ErrMediaUnavailable
	}
	return answer.URL, nil
}

func (c *StudioRouter) SubmitMedia(ctx context.Context, key, requestID string, request MediaRequest) (MediaJob, error) {
	var answer studioRouterJob
	if err := c.send(ctx, key, "/v1/generations", requestID, request, &answer); err != nil {
		return MediaJob{}, err
	}
	return answer.job()
}

func (c *StudioRouter) MediaJob(ctx context.Context, key, id string) (MediaJob, error) {
	var answer studioRouterJob
	if err := c.call(ctx, key, http.MethodGet, "/v1/jobs/"+url.PathEscape(id), nil, nil, &answer); err != nil {
		return MediaJob{}, err
	}
	return answer.job()
}

func (c *StudioRouter) DownloadMedia(ctx context.Context, output MediaOutput, limit int64) (io.ReadCloser, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, output.URL, nil)
	if err != nil {
		return nil, ErrMediaUnavailable
	}
	resp, err := c.download.Do(req)
	if err != nil {
		return nil, ErrMediaUnavailable
	}
	if resp.StatusCode != http.StatusOK || resp.ContentLength > limit {
		_ = resp.Body.Close()
		return nil, ErrMediaUnavailable
	}
	return resp.Body, nil
}

type studioRouterJob struct {
	ID     string `json:"id"`
	Status string `json:"status"`
	Output []struct {
		URL         string `json:"url"`
		ContentType string `json:"content_type"`
	} `json:"output"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error"`
	CostUSD *float64 `json:"cost_usd"`
}

func (j studioRouterJob) job() (MediaJob, error) {
	if j.ID == "" || j.Status == "" {
		return MediaJob{}, ErrMediaUnavailable
	}
	job := MediaJob{ID: j.ID, CostMicrousd: microusd(j.CostUSD)}
	switch j.Status {
	case "queued", "running":
		job.State = MediaJobRunning
	case "succeeded":
		job.State = MediaJobSucceeded
		for _, file := range j.Output {
			job.Outputs = append(job.Outputs, MediaOutput{URL: file.URL, ContentType: file.ContentType})
		}
	default:
		job.State = MediaJobFailed
		if j.Error != nil {
			job.Message = shortMessage(j.Error.Message)
		}
	}
	return job, nil
}

func (c *StudioRouter) send(ctx context.Context, key, path, requestID string, body, answer any) error {
	encoded, err := json.Marshal(body)
	if err != nil {
		return err
	}
	header := http.Header{"Content-Type": {"application/json"}}
	if requestID != "" {
		header.Set("Idempotency-Key", requestID)
	}
	return c.call(ctx, key, http.MethodPost, path, header, bytes.NewReader(encoded), answer)
}

func (c *StudioRouter) call(ctx context.Context, key, method, path string, header http.Header, body io.Reader, answer any) error {
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, method, c.base+path, body)
	if err != nil {
		return err
	}
	if header != nil {
		req.Header = header
	}
	return c.do(req, key, answer)
}

func (c *StudioRouter) do(req *http.Request, key string, answer any) error {
	req.Header.Set("User-Agent", "OpenPost")
	if key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return ErrMediaUnavailable
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, studioRouterAnswerLimit))
	if err != nil {
		return ErrMediaUnavailable
	}
	switch {
	case resp.StatusCode >= 200 && resp.StatusCode < 300:
		if json.Unmarshal(body, answer) != nil {
			return ErrMediaUnavailable
		}
		return nil
	case resp.StatusCode == http.StatusUnauthorized:
		return ErrMediaKey
	case resp.StatusCode < 400 || resp.StatusCode >= 500 || resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode == http.StatusRequestTimeout:
		return ErrMediaUnavailable
	}
	var problem struct {
		Error struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	_ = json.Unmarshal(body, &problem)
	message := shortMessage(problem.Error.Message)
	if message == "" {
		message = fmt.Sprintf("Studio Router answered with HTTP %d.", resp.StatusCode)
	}
	return &MediaRefused{Message: message}
}

func shortMessage(message string) string {
	runes := []rune(strings.TrimSpace(message))
	if len(runes) > studioRouterMessageLimit {
		runes = runes[:studioRouterMessageLimit]
	}
	return string(runes)
}

func microusd(usd *float64) *int64 {
	if usd == nil || math.IsNaN(*usd) || *usd < 0 || *usd > 1_000_000 {
		return nil
	}
	value := int64(math.Round(*usd * 1_000_000))
	return &value
}
