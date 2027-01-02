package billing

import (
	"net/http"

	"github.com/openpost/backend/internal/netguard"
)

// watchedPaddle is the HTTP client of the Paddle SDK. Paddle answers 401 and
// 403 only about the API key and its permissions, never about a customer.
// https://developer.paddle.com/errors/overview
type watchedPaddle struct {
	*http.Client
	refused func()
}

// newWatchedPaddle sets no deadline of its own: each call brings one.
func newWatchedPaddle(refused func()) watchedPaddle {
	return watchedPaddle{netguard.NewFixedHostClient(0, netguard.WithNoTimeout()), refused}
}

func (c watchedPaddle) Do(request *http.Request) (*http.Response, error) {
	response, err := c.Client.Do(request) //nolint:gosec // The Paddle SDK writes the address.
	if err == nil && c.refused != nil &&
		(response.StatusCode == http.StatusUnauthorized || response.StatusCode == http.StatusForbidden) {
		c.refused()
	}
	return response, err
}
