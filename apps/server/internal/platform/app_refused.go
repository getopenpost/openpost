package platform

import (
	"context"
	"errors"
	"net/http"

	"github.com/openpost/backend/internal/netguard"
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
	ctx    context.Context
	base   http.RoundTripper
	header http.Header
	status int
}

func (r *statusRecorder) RoundTrip(req *http.Request) (*http.Response, error) {
	base := r.base
	if base == nil {
		base = netguard.CloneDefaultTransport()
	}
	// oauth1 creates background requests and reads the entire response.
	resp, err := base.RoundTrip(req.WithContext(r.ctx))
	if resp != nil {
		r.status = resp.StatusCode
		r.header = resp.Header
		if resp.Body != nil {
			resp.Body = http.MaxBytesReader(nil, resp.Body, 64<<10)
		}
	}
	return resp, err
}

// The library includes the raw response in its error, potentially exposing tokens.
func (r *statusRecorder) failure() error {
	if err := r.ctx.Err(); err != nil {
		return err
	}
	if r.status >= 300 {
		return NewHTTPError(r.status, r.header, nil)
	}
	return errors.New("authorization response unavailable")
}
