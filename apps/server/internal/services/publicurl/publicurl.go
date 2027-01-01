package publicurl

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"time"

	"github.com/openpost/backend/internal/netguard"
)

const MediaURLConfigurationError = "Networks can only fetch media from a public web address. Ask your OpenPost admin to set OPENPOST_MEDIA_URL."

type Result struct {
	Ready      bool
	StatusCode int
	Error      string
	CheckedAt  time.Time
}

var defaultHTTPClient = netguard.NewFixedHostClient(5 * time.Second)

type HTTPVerifier struct {
	Client *http.Client
}

func (v HTTPVerifier) Verify(ctx context.Context, rawURL string) Result {
	now := time.Now().UTC()
	parsed, err := url.Parse(rawURL)
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" {
		return Result{CheckedAt: now, Error: MediaURLConfigurationError}
	}
	client := v.Client
	if client == nil {
		client = defaultHTTPClient
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodHead, rawURL, nil)
	if err != nil {
		return Result{CheckedAt: now, Error: netguard.SanitizeError(err).Error()}
	}
	resp, err := client.Do(req)
	if err != nil {
		return Result{CheckedAt: now, Error: netguard.SanitizeError(err).Error()}
	}
	defer resp.Body.Close()
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return Result{CheckedAt: now, StatusCode: resp.StatusCode, Error: fmt.Sprintf("public media URL returned %d", resp.StatusCode)}
	}
	return Result{Ready: true, StatusCode: resp.StatusCode, CheckedAt: now}
}
