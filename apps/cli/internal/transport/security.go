package transport

import (
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
)

// ValidateURL permits plaintext only for local development. Credentials and
// upload headers must never travel to a remote server over plaintext HTTP.
func ValidateURL(u *url.URL) error {
	if u.User != nil || u.Hostname() == "" {
		return fmt.Errorf("server URL must have a host and no credentials")
	}
	if u.Scheme == "https" {
		return nil
	}
	host := u.Hostname()
	ip := net.ParseIP(host)
	if u.Scheme == "http" && (strings.EqualFold(host, "localhost") || ip != nil && ip.IsLoopback()) {
		return nil
	}
	return fmt.Errorf("remote server connections require HTTPS")
}

// ReadResponse bounds diagnostics from proxies and API failures without
// truncating successful responses such as editor previews.
func ReadResponse(resp *http.Response) ([]byte, error) {
	var body io.Reader = resp.Body
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		body = io.LimitReader(body, 64<<10)
	}
	return io.ReadAll(body)
}

func NoRedirect(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }
