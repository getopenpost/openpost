package netguard

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"syscall"
	"testing"

	"github.com/stretchr/testify/require"
)

type customRefusalError struct {
	code string
}

func (e *customRefusalError) Error() string {
	return "policy refused: " + e.code
}

type fakeTimeoutError struct{}

func (fakeTimeoutError) Error() string   { return "i/o timeout" }
func (fakeTimeoutError) Timeout() bool   { return true }
func (fakeTimeoutError) Temporary() bool { return true }

func TestSanitizeErrorStripsURLAndPreservesClassifications(t *testing.T) {
	t.Parallel()

	const (
		secretPath  = "/bot123456:SECRET_BOT_TOKEN/sendMessage"
		secretQuery = "access_token=meta-secret-999"
		secretURL   = "https://api.example.test" + secretPath + "?" + secretQuery
	)

	require.Nil(t, SanitizeError(nil))

	t.Run("connection refused drops URL and keeps syscall cause", func(t *testing.T) {
		t.Parallel()
		raw := &url.Error{
			Op:  "Post",
			URL: secretURL,
			Err: &net.OpError{
				Op:  "dial",
				Net: "tcp",
				Err: &os.SyscallError{Syscall: "connect", Err: syscall.ECONNREFUSED},
			},
		}
		sanitized := SanitizeError(raw)
		require.Error(t, sanitized)
		require.NotContains(t, sanitized.Error(), secretPath)
		require.NotContains(t, sanitized.Error(), secretQuery)
		require.Contains(t, sanitized.Error(), "connection refused")
		require.ErrorIs(t, sanitized, syscall.ECONNREFUSED)
		var opErr *net.OpError
		require.ErrorAs(t, sanitized, &opErr)
		var uerr *url.Error
		require.False(t, errors.As(sanitized, &uerr))
	})

	t.Run("cancellation preserves context.Canceled", func(t *testing.T) {
		t.Parallel()
		raw := &url.Error{Op: "Get", URL: secretURL, Err: context.Canceled}
		sanitized := SanitizeError(raw)
		require.ErrorIs(t, sanitized, context.Canceled)
		require.NotContains(t, sanitized.Error(), secretPath)
		require.NotContains(t, sanitized.Error(), secretQuery)
		var uerr *url.Error
		require.False(t, errors.As(sanitized, &uerr))
	})

	t.Run("deadline exceeded preserves context.DeadlineExceeded and net.Error timeout", func(t *testing.T) {
		t.Parallel()
		raw := &url.Error{Op: "Post", URL: secretURL, Err: context.DeadlineExceeded}
		sanitized := SanitizeError(raw)
		require.ErrorIs(t, sanitized, context.DeadlineExceeded)
		var netErr net.Error
		require.ErrorAs(t, sanitized, &netErr)
		require.True(t, netErr.Timeout())
		require.NotContains(t, sanitized.Error(), secretPath)
		require.NotContains(t, sanitized.Error(), secretQuery)
	})

	t.Run("network timeout preserves net.Error timeout", func(t *testing.T) {
		t.Parallel()
		raw := &url.Error{Op: "Get", URL: secretURL, Err: fakeTimeoutError{}}
		sanitized := SanitizeError(raw)
		var netErr net.Error
		require.ErrorAs(t, sanitized, &netErr)
		require.True(t, netErr.Timeout())
		require.NotContains(t, sanitized.Error(), secretPath)
		require.NotContains(t, sanitized.Error(), secretQuery)
	})

	t.Run("typed refusals survive errors.Is and errors.As", func(t *testing.T) {
		t.Parallel()
		refusal := &customRefusalError{code: "host_blocked"}
		raw := &url.Error{Op: "Post", URL: secretURL, Err: refusal}
		sanitized := SanitizeError(raw)
		var got *customRefusalError
		require.ErrorAs(t, sanitized, &got)
		require.Equal(t, "host_blocked", got.code)
		require.Equal(t, "policy refused: host_blocked", sanitized.Error())
		require.NotContains(t, sanitized.Error(), secretPath)

		redirectRaw := &url.Error{Op: "Post", URL: secretURL, Err: ErrCrossOriginRedirect}
		redirectSanitized := SanitizeError(redirectRaw)
		require.ErrorIs(t, redirectSanitized, ErrCrossOriginRedirect)
		require.Equal(t, ErrCrossOriginRedirect.Error(), redirectSanitized.Error())
		var netErr net.Error
		require.False(t, errors.As(redirectSanitized, &netErr))
	})

	t.Run("malformed Location header secret is redacted", func(t *testing.T) {
		t.Parallel()
		raw := &url.Error{
			Op:  "Get",
			URL: secretURL,
			Err: errors.New(`failed to parse Location header "https://redirect.example/%zz?token=redirect-secret": invalid URL escape "%zz"`),
		}
		sanitized := SanitizeError(raw)
		require.NotContains(t, sanitized.Error(), "redirect-secret")
		require.NotContains(t, sanitized.Error(), secretPath)
		require.Equal(t, "outbound request failed", sanitized.Error())
	})

	t.Run("nested url.Error is redacted while non-url errors stay intact", func(t *testing.T) {
		t.Parallel()
		nested := fmt.Errorf("outer: %w", &url.Error{
			Op:  "Get",
			URL: secretURL,
			Err: &url.Error{Op: "parse", URL: "https://user:pass@other.test/private?sig=abc", Err: ErrTooManyRedirects},
		})
		sanitized := SanitizeError(nested)
		require.ErrorIs(t, sanitized, ErrTooManyRedirects)
		require.NotContains(t, sanitized.Error(), secretPath)
		require.NotContains(t, sanitized.Error(), "pass")
		var uerr *url.Error
		require.False(t, errors.As(sanitized, &uerr))

		oidcMismatch := errors.New(`oidc: issuer did not match the issuer provided by provider, expected "https://idp.example" got "https://other.example"`)
		require.Equal(t, oidcMismatch, SanitizeError(oidcMismatch))

		question := errors.New("is the token valid? check provider settings")
		require.Equal(t, question, SanitizeError(question))

		safe := errors.New("plain error without address")
		require.Equal(t, safe, SanitizeError(safe))
	})
}
