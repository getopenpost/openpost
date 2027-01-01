package platform

import (
	"errors"
	"net/http"
)

// Comment reads retain Meta recovery codes and treat unavailable targets as missing.
func metaCommentReadError(requestErr error) error {
	err := normalizeMetaPublishError(requestErr)
	var providerErr *HTTPError
	if errors.As(err, &providerErr) && providerErr.Code == metaUnavailableTargetCode {
		// A read cannot distinguish a missing target from one hidden by the provider.
		// Use unavailable-target backoff without changing publish rejection behavior.
		missing := *providerErr
		missing.StatusCode = http.StatusNotFound
		return &metaMissingCommentTargetError{cause: err, answer: &missing}
	}
	return err
}

// metaMissingCommentTargetError reads as a missing target to comment sync and
// leaves the provider error it came from unchanged.
type metaMissingCommentTargetError struct {
	cause  error
	answer *HTTPError
}

func (e *metaMissingCommentTargetError) Error() string { return e.cause.Error() }
func (e *metaMissingCommentTargetError) Unwrap() error { return e.answer }

// Meta comment IDs are already unique per account.
func mergeCollectedComments(comments []Comment) []Comment {
	return MergeDuplicateComments(comments, func(id string) string { return id })
}
