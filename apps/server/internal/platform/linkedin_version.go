package platform

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"sync"
	"time"
)

// LinkedIn names its REST API versions after months (YYYYMM), but it skips
// some months and retires old ones. The calendar only suggests a version;
// LinkedIn's answer decides.
const (
	// A new month is often not served yet, so start at the previous one.
	linkedInVersionLagMonths = 1
	// linkedInVersionMaxStepsBack bounds the search for an active version.
	linkedInVersionMaxStepsBack = 6
	// linkedInVersionTTL is how long a found version is used before looking
	// for a newer one again.
	linkedInVersionTTL = 24 * time.Hour
)

var linkedInVersions = &linkedInVersionResolver{now: time.Now}

// linkedInVersionResolver remembers the newest version LinkedIn accepted.
type linkedInVersionResolver struct {
	now func() time.Time

	mu      sync.Mutex
	version string
	expires time.Time
}

// candidates returns the versions to try in order. settled reports that the
// first one needs no confirmation: it is configured or was accepted recently.
func (r *linkedInVersionResolver) candidates() (versions []string, settled bool) {
	if configured := os.Getenv("LINKEDIN_API_VERSION"); configured != "" {
		return []string{configured}, true
	}
	now := r.now().UTC()
	r.mu.Lock()
	if r.version != "" && now.Before(r.expires) {
		versions, settled = append(versions, r.version), true
	}
	r.mu.Unlock()

	for step := range linkedInVersionMaxStepsBack + 1 {
		version := linkedInMonthVersion(now, linkedInVersionLagMonths+step)
		if !settled || version != versions[0] {
			versions = append(versions, version)
		}
	}
	return versions, settled
}

func (r *linkedInVersionResolver) remember(version string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.version, r.expires = version, r.now().Add(linkedInVersionTTL)
}

// linkedInMonthVersion counts from the first of the month. AddDate normalizes
// days a month does not have, so March 31 minus one month is March 3.
func linkedInMonthVersion(now time.Time, monthsBack int) string {
	return time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC).AddDate(0, -monthsBack, 0).Format("200601")
}

// linkedInVersionRefused reports LinkedIn's answer that it does not serve the
// requested version. Its gateway answers before the endpoint runs, so nothing
// was read or written and the same request can be sent with another version.
func linkedInVersionRefused(err error) bool {
	var answer *HTTPError
	return errors.As(err, &answer) && answer.StatusCode == http.StatusUpgradeRequired && answer.Code == "NONEXISTENT_VERSION"
}

// linkedInREST sends a request to LinkedIn's versioned API (/rest/). Every
// call to it goes through here. Only a refused version is sent again, with an
// older one; any other failure is returned as it is, because a write may have
// gone through. Like sendProviderRequest, it returns the body of an error.
func linkedInREST(ctx context.Context, method, endpoint, accessToken string, payload any, extraHeaders map[string]string) ([]byte, http.Header, error) {
	var encoded []byte
	if payload != nil {
		var err error
		if encoded, err = json.Marshal(payload); err != nil {
			return nil, nil, fmt.Errorf("marshaling JSON: %w", err)
		}
	}
	headers := map[string]string{
		headerAuthorization:         bearerPrefix + accessToken,
		headerContentType:           contentTypeJSON,
		"X-Restli-Protocol-Version": "2.0.0",
	}
	for key, value := range extraHeaders {
		headers[key] = value
	}

	versions, settled := linkedInVersions.candidates()
	for index, version := range versions {
		headers["Linkedin-Version"] = version
		var body io.Reader
		if payload != nil {
			body = bytes.NewReader(encoded)
		}
		respBody, respHeaders, err := sendProviderRequest(ctx, httpClient, method, endpoint, body, headers)
		if linkedInVersionRefused(err) && index < len(versions)-1 && ctx.Err() == nil {
			continue
		}
		if err == nil && (index > 0 || !settled) {
			if index > 0 {
				slog.Warn("LinkedIn refused an API version, using another", "refused", versions[0], "version", version)
			}
			linkedInVersions.remember(version)
		}
		return respBody, respHeaders, err
	}
	return nil, nil, errors.New("no linkedin api version to request")
}

func linkedInGet(ctx context.Context, endpoint, accessToken string) ([]byte, error) {
	body, _, err := linkedInREST(ctx, http.MethodGet, endpoint, accessToken, nil, nil)
	if err != nil {
		return nil, err
	}
	return body, nil
}
