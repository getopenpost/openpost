// Package avatarfetch owns the one bounded HTTP fetch for provider profile
// photos. accountavatar (cache into our storage) and publicationcards (render
// text cards) share this adapter and keep their own timeout, byte, and pixel
// bounds and outcome behavior instead of each owning an HTTP client.
package avatarfetch

import (
	"bytes"
	"context"
	"fmt"
	"image"
	_ "image/gif"  // register GIF decoding for bounded profile photos
	_ "image/jpeg" // register JPEG decoding for bounded profile photos
	_ "image/png"  // register PNG decoding for bounded profile photos
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/openpost/backend/internal/bounded"
	"github.com/openpost/backend/internal/netguard"
	_ "golang.org/x/image/webp" // register WebP decoding for bounded profile photos
)

// Bounds are the caller's own fetch limits. MaxPixels of zero skips the
// decoded-dimension check for callers that store the original bytes.
type Bounds struct {
	Label     string
	Timeout   time.Duration
	MaxBytes  int64
	MaxPixels int64
	Resolver  netguard.Resolver
	// Client overrides the transport in tests. Redirect validation still
	// applies, so a stubbed transport cannot bypass the URL policy.
	Client *http.Client
}

// Result is the fetched photo bytes with their detected content type.
type Result struct {
	Data        []byte
	ContentType string
}

// Fetch downloads one profile photo after validating the initial URL and
// every redirect against the netguard policy. Credentialed URLs are rejected
// before any network call.
func Fetch(ctx context.Context, rawURL string, bounds Bounds) (Result, error) {
	label, _, maxBytes := resolveBounds(bounds)
	var result Result
	err := Stream(ctx, rawURL, bounds, func(body io.Reader) error {
		data, err := bounded.Prefix(body, maxBytes+1)
		if err != nil {
			return fmt.Errorf("read %s: %w", label, err)
		}
		if len(data) == 0 {
			return fmt.Errorf("%s is empty", label)
		}
		if err := checkPixelBounds(data, label, bounds.MaxPixels); err != nil {
			return err
		}
		result = Result{Data: data, ContentType: http.DetectContentType(data)}
		return nil
	})
	return result, err
}

// Stream validates the address and limits the body for the lifetime of use.
// Callers caching the original need only sniff its prefix.
func Stream(ctx context.Context, rawURL string, bounds Bounds, use func(io.Reader) error) error {
	label, timeout, maxBytes := resolveBounds(bounds)
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	policy := netguard.URLPolicy{Label: label, AllowedSchemes: []string{"https"}, Resolver: bounds.Resolver}
	remote, err := validatedPhotoURL(ctx, rawURL, label, policy)
	if err != nil {
		return err
	}
	client := photoClient(bounds.Client, timeout, policy, label)
	if bounds.Client == nil {
		defer client.CloseIdleConnections()
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, remote.String(), nil)
	if err != nil {
		return fmt.Errorf("create %s request: %w", label, netguard.SanitizeError(err))
	}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("fetch %s request failed: %w", label, netguard.SanitizeError(err))
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return fmt.Errorf("%s returned HTTP %d", label, resp.StatusCode)
	}
	if resp.ContentLength > maxBytes {
		return fmt.Errorf("%s exceeds %d bytes", label, maxBytes)
	}
	if resp.ContentLength > 0 {
		maxBytes = resp.ContentLength
	}
	return use(http.MaxBytesReader(nil, resp.Body, maxBytes))
}

// resolveBounds fills the caller's defaults. Each caller keeps owning the
// limits it passes in; this only supplies the shared fallbacks.
func resolveBounds(bounds Bounds) (label string, timeout time.Duration, maxBytes int64) {
	label = bounds.Label
	if label == "" {
		label = "profile photo"
	}
	timeout = bounds.Timeout
	if timeout <= 0 {
		timeout = 5 * time.Second
	}
	maxBytes = bounds.MaxBytes
	if maxBytes <= 0 {
		maxBytes = 4 * 1024 * 1024
	}
	return label, timeout, maxBytes
}

func validatedPhotoURL(ctx context.Context, rawURL, label string, policy netguard.URLPolicy) (*url.URL, error) {
	remote, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || remote == nil {
		return nil, fmt.Errorf("invalid %s URL", label)
	}
	if remote.User != nil {
		return nil, fmt.Errorf("%s URL must not include credentials", label)
	}
	if err := netguard.ValidateURL(ctx, remote, policy); err != nil {
		return nil, err
	}
	return remote, nil
}

// Keep redirect policy local to the fetch even when callers share a client.
func photoClient(base *http.Client, timeout time.Duration, policy netguard.URLPolicy, label string) *http.Client {
	var client *http.Client
	if base != nil {
		cloned := *base
		client = &cloned
	} else {
		client = netguard.NewHTTPClient(timeout, policy, netguard.WithMaxRedirects(10))
	}
	previous := client.CheckRedirect
	client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) >= 10 {
			return fmt.Errorf("%s redirect limit exceeded", label)
		}
		if req.URL.User != nil {
			return fmt.Errorf("%s redirect must not include credentials", label)
		}
		if err := netguard.ValidateURL(req.Context(), req.URL, policy); err != nil {
			return err
		}
		if previous != nil {
			return previous(req, via)
		}
		return nil
	}
	return client
}

func checkPixelBounds(data []byte, label string, maxPixels int64) error {
	if maxPixels <= 0 {
		return nil
	}
	config, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || config.Width <= 0 || config.Height <= 0 || int64(config.Width)*int64(config.Height) > maxPixels {
		return fmt.Errorf("%s image dimensions are out of bounds", label)
	}
	return nil
}
