package platform

import (
	"errors"
	"net/http"
)

// ErrAppRefused means the provider turned down this server's own app, for
// example because of its keys or callback address. Trying again cannot help.
var ErrAppRefused = errors.New("provider refused the app configured on this server")

// refusesApp reports whether a status answers the app itself. Timeouts and
// rate limits pass without anyone changing the app.
func refusesApp(status int) bool {
	return status >= http.StatusBadRequest && status < http.StatusInternalServerError &&
		status != http.StatusRequestTimeout && status != http.StatusTooManyRequests
}

// statusRecorder keeps the response status for clients that only return it
// inside an error string.
type statusRecorder struct {
	base   http.RoundTripper
	status int
}

func (r *statusRecorder) RoundTrip(req *http.Request) (*http.Response, error) {
	base := r.base
	if base == nil {
		base = http.DefaultTransport
	}
	resp, err := base.RoundTrip(req)
	if resp != nil {
		r.status = resp.StatusCode
	}
	return resp, err
}
