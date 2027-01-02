package deliveryfailure

import (
	"errors"
	"net/http"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/mediastore"
)

// OutsideReason says why a service OpenPost asked could not help.
type OutsideReason string

const (
	OutsideUnreachable OutsideReason = "unreachable" // no answer arrived
	OutsideFailing     OutsideReason = "failing"     // it answered that it has a problem
	OutsideLimited     OutsideReason = "limited"     // too many requests
	OutsideSignIn      OutsideReason = "sign_in"     // the credential no longer works
	OutsideRefused     OutsideReason = "refused"     // permission or plan is missing
	OutsideMissing     OutsideReason = "missing"     // what was asked for is gone
	OutsideDeclined    OutsideReason = "declined"    // it will not handle this content
)

// OutsideFailure is a failure that no change to OpenPost would have prevented.
type OutsideFailure struct {
	Reason     OutsideReason
	RetryAfter time.Duration
}

// Outside recognizes failures of another service in the error of a request.
// Anything else is OpenPost's own to fix: a database error, an answer OpenPost
// could not read, and a request the service called invalid.
func Outside(err error) (OutsideFailure, bool) {
	if err == nil || database.IsUnavailable(err) || database.ErrorCode(err) != "" {
		return OutsideFailure{}, false
	}
	var model *ai.ProviderError
	if ai.DeclinesContent(err) {
		return OutsideFailure{Reason: OutsideDeclined}, true
	}
	if errors.As(err, &model) && model.StatusCode > 0 {
		if model.StatusCode == http.StatusTooManyRequests && ai.RefusesAccount(err) {
			return OutsideFailure{Reason: OutsideRefused}, true // a used-up quota does not pass by itself
		}
		return outsideStatus(model.StatusCode, "", 0)
	}
	var answer *platform.HTTPError
	if errors.As(err, &answer) {
		// Meta and others answer 400 for an expired sign-in, so the known codes
		// come before the status.
		if failure, known := classifyProviderHTTPFailure(err); known {
			if reason, ok := outsideKinds[failure.Kind]; ok {
				return OutsideFailure{Reason: reason, RetryAfter: failure.RetryAfter}, true
			}
		}
		return outsideStatus(answer.StatusCode, answer.Code, answer.RetryAfter)
	}
	var transport *platform.TransportError
	if errors.As(err, &transport) {
		return OutsideFailure{Reason: OutsideUnreachable}, transport.Kind != platform.TransportFailureCanceled
	}
	if isNetworkFailure(err) || mediastore.IsUnavailable(err) {
		return OutsideFailure{Reason: OutsideUnreachable}, true
	}
	return OutsideFailure{}, false
}

var outsideKinds = map[string]OutsideReason{
	KindAuthExpired:        OutsideSignIn,
	KindReconnectRequired:  OutsideSignIn,
	KindPermission:         OutsideRefused,
	KindBillingRequired:    OutsideRefused,
	KindRateLimited:        OutsideLimited,
	KindProviderServer:     OutsideFailing,
	KindProviderProcessing: OutsideFailing,
}

func outsideStatus(status int, code string, retryAfter time.Duration) (OutsideFailure, bool) {
	if status == http.StatusNotFound || status == http.StatusGone || code == "meta:nonexistent:100:33" {
		return OutsideFailure{Reason: OutsideMissing}, true
	}
	if code == "invalid_grant" {
		// OAuth's 400 for a sign-in that was revoked or can no longer be renewed.
		return OutsideFailure{Reason: OutsideSignIn}, true
	}
	reason, ok := outsideKinds[providerFailureKindByStatus(status, "")]
	return OutsideFailure{Reason: reason, RetryAfter: retryAfter}, ok
}
