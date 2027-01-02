package platform

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
)

// An irreversible provider write is refused only with proof. Without proof
// its outcome is unknown: OpenPost looks it up when it can and never sends it
// again on its own. This file is the only place that marks a write refused.

// RefusalProof names the evidence that a write did not publish anything.
type RefusalProof string

const (
	// RefusalNotSent means the operation failed before its irreversible call.
	RefusalNotSent RefusalProof = "not_sent"
	// RefusalAnswered means the provider answered the irreversible call with
	// an explicit refusal.
	RefusalAnswered RefusalProof = "answered"
	// RefusalReported means the provider reports the submitted write as
	// failed, rejected or expired without publishing it.
	RefusalReported RefusalProof = "reported"
)

// SubmissionState returns the state this proof settles a write in, or unknown
// when there is no proof.
func (p RefusalProof) SubmissionState() PublishSubmissionState {
	switch p {
	case RefusalNotSent:
		return PublishSubmissionNotSent
	case RefusalAnswered, RefusalReported:
		return PublishSubmissionRejected
	default:
		return PublishSubmissionUnknown
	}
}

// RefusalProof returns the evidence behind a refused result, or "" when there
// is none. A result without proof is never recorded as a definite failure.
func (r PublishResult) RefusalProof() RefusalProof { return r.refusal }

// NotSentResult reports a failure before the irreversible call. Preparation
// such as an unpublished container does not count as sending. The operation
// may be repeated; set RetrySafety to PublishRetryNever when an earlier part
// of the same operation is already live.
func NotSentResult(base PublishResult) PublishResult {
	return base.refusedWith(RefusalNotSent, PublishRetrySafe)
}

// RefusedResult reports that the provider answered the irreversible call with
// an explicit refusal. Check an HTTP answer with ErrorProvesRefusal first. Set
// RetrySafety to PublishRetryNever when an earlier part of the same operation
// is already live.
func RefusedResult(base PublishResult) PublishResult {
	return base.refusedWith(RefusalAnswered, PublishRetrySafe)
}

// ReportedFailureResult reports that the provider itself names the submitted
// write failed, rejected or expired. A failed lookup is not such a report. It
// keeps the provider state and reference, and is never retried.
func ReportedFailureResult(base PublishResult) PublishResult {
	return base.refusedWith(RefusalReported, PublishRetryNever)
}

func (r PublishResult) refusedWith(proof RefusalProof, retrySafety PublishRetrySafety) PublishResult {
	r.SubmissionState = proof.SubmissionState()
	r.RetrySafety = retrySafety
	r.refusal = proof
	return r
}

// ErrUnreadableCheckpoint marks a write whose saved progress cannot settle it,
// because OpenPost cannot read that progress or the provider offers no lookup.
var ErrUnreadableCheckpoint = errors.New("saved publish checkpoint cannot be used")

// UnreadableCheckpointResult reports that no later look can settle the write.
// It says nothing about the outcome, so a person has to resolve it.
func UnreadableCheckpointResult(cause error) (PublishResult, error) {
	return PublishResult{SubmissionState: PublishSubmissionUnknown, RetrySafety: PublishRetryNever},
		fmt.Errorf("%w: %w", ErrUnreadableCheckpoint, cause)
}

type notAboutWriteError struct{ err error }

func (e *notAboutWriteError) Error() string { return e.err.Error() }
func (e *notAboutWriteError) Unwrap() error { return e.err }

// NotAboutWrite marks an error from a lookup, or from a step after the
// provider accepted the write. Such an error never proves a refusal, whatever
// its status. The wrapped error stays available for messages and delays.
func NotAboutWrite(err error) error {
	if err == nil {
		return nil
	}
	return &notAboutWriteError{err: err}
}

type notSentError struct{ err error }

func (e *notSentError) Error() string { return e.err.Error() }
func (e *notSentError) Unwrap() error { return e.err }

// NotSent marks an error from before the irreversible call, for an operation
// that answers with an error alone. Its status says why the operation stopped,
// not what became of the write.
func NotSent(err error) error {
	if err == nil {
		return nil
	}
	return &notSentError{err: err}
}

// ErrorProvesRefusal reports whether an error from an irreversible call proves
// on its own that the provider published nothing.
func ErrorProvesRefusal(err error) bool { return ErrorRefusalProof(err) != "" }

// ErrorRefusalProof returns the evidence an error carries, or "" when it leaves
// the outcome open. It reads the status the provider sent, not only the
// recovery status classification chose.
func ErrorRefusalProof(err error) RefusalProof {
	var unsent *notSentError
	if errors.As(err, &unsent) {
		return RefusalNotSent
	}
	if answerRefuses(err) {
		return RefusalAnswered
	}
	return ""
}

func answerRefuses(err error) bool {
	var outside *notAboutWriteError
	if errors.As(err, &outside) {
		return false
	}
	var answer *HTTPError
	if !errors.As(err, &answer) ||
		!statusRefuses(answer.providerHTTPStatus()) || !statusRefuses(answer.StatusCode) {
		return false
	}
	if answer.Code == "pinterest:create_timeout:21" || answer.reportsDuplicate() {
		return false
	}
	// Meta publishes containers it answers with a rate limit.
	return !isContainerPublishError(err) || !answer.metaRateLimited()
}

// statusRefuses excludes 408, which leaves the outcome open, and 409, which
// says the provider already holds something in the way, perhaps this write.
func statusRefuses(status int) bool {
	return status >= http.StatusBadRequest && status < http.StatusInternalServerError &&
		status != http.StatusRequestTimeout && status != http.StatusConflict
}

// isContainerPublishError reports an error from media_publish or
// threads_publish, which adapters mark with MediaItemPublishContainer.
func isContainerPublishError(err error) bool {
	var item *MediaItemError
	return errors.As(err, &item) && item.Operation == MediaItemPublishContainer
}

// ReportsDuplicate reports whether the provider answered that an identical post
// already exists.
func ReportsDuplicate(err error) bool {
	var providerErr *HTTPError
	return errors.As(err, &providerErr) && providerErr.reportsDuplicate()
}

// reportsDuplicate reports an answer that an identical post already exists. It
// may be the very write being judged.
func (e *HTTPError) reportsDuplicate() bool {
	return e.raw.duplicate || e.Code == "meta:506" || strings.Contains(strings.ToLower(e.Code), "duplicate")
}

// metaPublishBlockedCode is Meta's "action blocked" code. Meta has sent it for
// posts that went live.
const metaPublishBlockedCode = "2207051"

func (e *HTTPError) metaPublishBlocked() bool {
	raw := e.providerFacts()
	return raw.code == metaPublishBlockedCode || raw.subcode == metaPublishBlockedCode
}

func (e *HTTPError) metaRateLimited() bool {
	return e.providerHTTPStatus() == http.StatusTooManyRequests || e.StatusCode == http.StatusTooManyRequests || e.metaPublishBlocked()
}
