package netguard

import (
	"context"
	"errors"
	"net"
	"net/url"
	"strings"
)

type sanitizedError struct {
	msg   string
	cause error
}

func (e *sanitizedError) Error() string { return e.msg }
func (e *sanitizedError) Unwrap() error { return e.cause }

type sanitizedNetError struct {
	sanitizedError
	timeout bool
}

func (e *sanitizedNetError) Timeout() bool   { return e.timeout }
func (e *sanitizedNetError) Temporary() bool { return false }

// SanitizeError removes request URLs (including paths, queries, and embedded
// credentials) from outbound HTTP errors while preserving errors.Is and
// errors.As matching for timeouts, cancellation, network errors, and typed
// refusals.
func SanitizeError(err error) error {
	if err == nil {
		return nil
	}
	strippedURLs, sawURLError, timeout, cause := unwrapURLErrors(err)
	if !sawURLError {
		if !messageMayContainURL(err.Error(), nil) {
			return err
		}
		return wrapSanitized(cause, fallbackErrorMessage(cause, timeout), timeout)
	}
	msg := sanitizeCauseMessage(cause, strippedURLs, timeout)
	return wrapSanitized(cause, msg, timeout)
}

func unwrapURLErrors(err error) (strippedURLs []string, sawURLError bool, timeout bool, cause error) {
	cause = err
	for {
		var uerr *url.Error
		if !errors.As(cause, &uerr) {
			break
		}
		sawURLError = true
		if uerr.URL != "" {
			strippedURLs = append(strippedURLs, uerr.URL)
		}
		if uerr.Timeout() {
			timeout = true
		}
		if uerr.Err == nil || uerr.Err == cause {
			cause = nil
			break
		}
		cause = uerr.Err
	}
	var netErr net.Error
	if cause != nil && errors.As(cause, &netErr) && netErr.Timeout() {
		timeout = true
	}
	return strippedURLs, sawURLError, timeout, cause
}

func wrapSanitized(cause error, msg string, timeout bool) error {
	base := sanitizedError{msg: msg, cause: cause}
	if timeout || isNetError(cause) {
		return &sanitizedNetError{
			sanitizedError: base,
			timeout:        timeout,
		}
	}
	return &base
}

func isNetError(err error) bool {
	if err == nil {
		return false
	}
	var netErr net.Error
	return errors.As(err, &netErr)
}

func sanitizeCauseMessage(cause error, strippedURLs []string, timeout bool) string {
	if cause == nil {
		return fallbackErrorMessage(nil, timeout)
	}
	if errors.Is(cause, context.Canceled) {
		return context.Canceled.Error()
	}
	msg := strings.TrimSpace(cause.Error())
	if msg == "" || messageMayContainURL(msg, strippedURLs) {
		return fallbackErrorMessage(cause, timeout)
	}
	return msg
}

func fallbackErrorMessage(cause error, timeout bool) string {
	if errors.Is(cause, context.Canceled) {
		return context.Canceled.Error()
	}
	if timeout || errors.Is(cause, context.DeadlineExceeded) {
		return "outbound request timed out"
	}
	return "outbound request failed"
}

func messageMayContainURL(msg string, strippedURLs []string) bool {
	if strings.Contains(msg, "://") || strings.Contains(msg, "Location header") || strings.Contains(msg, "?") {
		return true
	}
	for _, raw := range strippedURLs {
		if raw != "" && strings.Contains(msg, raw) {
			return true
		}
		if urlPartsAppearInMessage(msg, raw) {
			return true
		}
	}
	return false
}

func urlPartsAppearInMessage(msg, raw string) bool {
	parsed, err := url.Parse(raw)
	if err != nil || parsed == nil {
		return false
	}
	if parsed.RawQuery != "" && strings.Contains(msg, parsed.RawQuery) {
		return true
	}
	if len(parsed.Path) > 1 && strings.Contains(msg, parsed.Path) {
		return true
	}
	if parsed.User != nil {
		if user := parsed.User.Username(); user != "" && strings.Contains(msg, user) {
			return true
		}
		if pass, ok := parsed.User.Password(); ok && pass != "" && strings.Contains(msg, pass) {
			return true
		}
	}
	return false
}
