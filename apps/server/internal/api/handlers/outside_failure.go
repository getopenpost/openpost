package handlers

import (
	"context"
	"errors"
	"log/slog"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/deliveryfailure"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/publishingconnections"
	"github.com/openpost/backend/internal/services/tokenmanager"
)

// statusOutside answers a request that another service kept OpenPost from
// finishing. It is below 500 because OpenPost worked, so nothing is reported,
// and its detail is written for the person who asked.
const statusOutside = http.StatusFailedDependency

// outsideCall is one question to another service while a person waits. It owns
// what they read when the question fails.
type outsideCall struct {
	service string // "Instagram"
	doing   string // completes "OpenPost could not", such as "load the comments"
	// What to do about a rejected sign-in, missing permission or missing thing.
	// Empty uses the advice for a connected social account.
	signIn, refused, missing string
	// account replaces the whole sentence when the service refused an account
	// that belongs to the server, which the person asking cannot change.
	account string
}

// accountCall asks the network of a connected account.
func accountCall(account models.SocialAccount, doing string) outsideCall {
	call := outsideCall{service: capabilities.ProviderDisplayName(account.Platform), doing: doing}
	if account.PublishingConnectionID != "" {
		call.service = "Zernio"
		call.refused = "Check in Zernio that the account is connected and your plan includes it."
	}
	return call
}

// aiCall asks the model this server is set up with.
func aiCall(doing string) outsideCall {
	return outsideCall{service: "the AI service", doing: doing, account: ai.Unavailable}
}

func aiNotSetUp() error {
	return notSetUp("This server has no AI writing help.")
}

// failed explains err. A failure that is OpenPost's own stays a 502, which is
// reported.
func (call outsideCall) failed(ctx context.Context, err error) error {
	if !database.Lost(ctx) {
		if failure, outside := deliveryfailure.Outside(err); outside {
			slog.InfoContext(ctx, "another service failed a request", "service", call.service, "doing", call.doing, "reason", failure.Reason, "error", err)
			return call.problem(failure)
		}
	}
	slog.ErrorContext(ctx, "a request to another service failed", "service", call.service, "doing", call.doing, "error", err)
	return huma.Error502BadGateway("OpenPost could not " + call.doing + ". Try again in a moment.")
}

// signInFailed explains why an account has no credential to ask with. Only an
// outage passes by itself; every other refusal needs the account reconnected.
func (call outsideCall) signInFailed(ctx context.Context, err error) error {
	failure, outside := deliveryfailure.Outside(err)
	temporary := outside && (failure.Reason == deliveryfailure.OutsideUnreachable ||
		failure.Reason == deliveryfailure.OutsideFailing || failure.Reason == deliveryfailure.OutsideLimited)
	if !database.Lost(ctx) && !temporary && (outside || tokenmanager.NeedsSignIn(err) || errors.Is(err, publishingconnections.ErrCredential)) {
		return call.problem(deliveryfailure.OutsideFailure{Reason: deliveryfailure.OutsideSignIn})
	}
	return call.failed(ctx, err)
}

func (call outsideCall) problem(failure deliveryfailure.OutsideFailure) error {
	could := "OpenPost could not " + call.doing
	advice := func(own, standard string) string {
		if own != "" {
			return own
		}
		return standard
	}
	whole := func(standard string) string {
		if call.account != "" {
			return call.account
		}
		return standard
	}
	sentence := func(text string) string { return strings.ToUpper(text[:1]) + text[1:] }
	switch failure.Reason {
	case deliveryfailure.OutsideFailing:
		return newProblem(statusOutside, problemOutsideFailing,
			sentence(call.service)+" is having problems, so "+could+". Try again in a few minutes.")
	case deliveryfailure.OutsideLimited:
		limited := newProblem(http.StatusTooManyRequests, problemRateLimited,
			sentence(call.service)+" is limiting requests, so "+could+". Try again later.")
		return withRetryAfter(limited, failure.RetryAfter)
	case deliveryfailure.OutsideDeclined:
		return newProblem(statusOutside, problemOutsideRefused,
			could+" because "+call.service+" declined this content. Change it and try again, or write it yourself.")
	case deliveryfailure.OutsideSignIn:
		return newProblem(statusOutside, problemOutsideSignIn, whole(could+" because "+call.service+" no longer accepts its sign-in. "+
			advice(call.signIn, "Reconnect this account, then try again.")))
	case deliveryfailure.OutsideRefused:
		return newProblem(statusOutside, problemOutsideRefused, whole(could+" because "+call.service+" did not allow it. "+
			advice(call.refused, "Reconnect this account and allow everything it asks for, then try again.")))
	case deliveryfailure.OutsideMissing:
		return newProblem(statusOutside, problemOutsideMissing, whole(could+" because "+call.service+" no longer has it. "+
			advice(call.missing, "Check it there.")))
	default:
		return newProblem(statusOutside, problemOutsideUnreachable,
			could+" because "+call.service+" did not answer. Try again in a few minutes.")
	}
}

func withRetryAfter(problem huma.StatusError, wait time.Duration) error {
	if wait <= 0 {
		return problem
	}
	seconds := strconv.Itoa(int(math.Ceil(wait.Seconds())))
	return huma.ErrorWithHeaders(problem, http.Header{"Retry-After": []string{seconds}})
}

// notSetUp answers for a feature this installation does not have. It is never
// reported: nothing failed, and the app should not offer the feature.
func notSetUp(detail string) error {
	return newProblem(http.StatusNotImplemented, problemNotSetUp, detail)
}
