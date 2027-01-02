package publisher

import (
	"github.com/openpost/backend/internal/deliveryfailure"
	"github.com/openpost/backend/internal/platform"
)

const (
	FailureValidation         = deliveryfailure.KindValidation
	FailureAuthExpired        = deliveryfailure.KindAuthExpired
	FailureReconnectRequired  = deliveryfailure.KindReconnectRequired
	FailurePermission         = deliveryfailure.KindPermission
	FailureBillingRequired    = deliveryfailure.KindBillingRequired
	FailureDuplicateContent   = deliveryfailure.KindDuplicateContent
	FailureRateLimited        = deliveryfailure.KindRateLimited
	FailureNetwork            = deliveryfailure.KindNetwork
	FailureProviderServer     = deliveryfailure.KindProviderServer
	FailureProviderProcessing = deliveryfailure.KindProviderProcessing
	FailureUnknown            = deliveryfailure.KindUnknown
)

const (
	FailureActionEdit      = deliveryfailure.ActionEdit
	FailureActionReconnect = deliveryfailure.ActionReconnect
	FailureActionBilling   = deliveryfailure.ActionBilling
	FailureActionRetry     = deliveryfailure.ActionRetry
	FailureActionProvider  = deliveryfailure.ActionProvider
)

type Failure = deliveryfailure.Failure

type RetryableError struct {
	Provider    string
	RenditionID string
	Failure     Failure
}

func (e *RetryableError) Error() string {
	return e.Failure.Message
}

// errThreadParentUnknown stops a thread after a post that the provider accepted
// without naming it. The next post would go out on its own instead of replying.
var errThreadParentUnknown error = threadParentUnknownError{}

type threadParentUnknownError struct{}

func (threadParentUnknownError) Error() string {
	return "the previous post of this thread is live without a known id"
}

func (threadParentUnknownError) DeliveryFailure() deliveryfailure.Failure {
	return deliveryfailure.Failure{
		Kind:    deliveryfailure.KindUnknown,
		Code:    "thread_parent_unknown",
		Action:  deliveryfailure.ActionProvider,
		Message: "The post before this one is live, but the provider did not say which post it is. Add the rest of the thread there yourself.",
	}
}

// errRunEnded stops a reply whose workflow run was cancelled or failed before
// the network had it.
var errRunEnded = platform.NotSent(runEndedError{})

type runEndedError struct{}

func (runEndedError) Error() string { return "the workflow run ended before this reply was sent" }

func (runEndedError) DeliveryFailure() deliveryfailure.Failure {
	return deliveryfailure.Failure{
		Kind:    deliveryfailure.KindValidation,
		Code:    "workflow_run_ended",
		Message: "The workflow run ended before this reply was sent.",
	}
}

const codeFinalizationPending = "publication_finalization_pending"

// A provider-write receipt already holds the accepted result. Retry the same
// authorization so local state and its event can finish without another send.
type renditionCompletionError struct{ cause error }

func (e *renditionCompletionError) Error() string {
	return "finalizing accepted publication: " + e.cause.Error()
}
func (e *renditionCompletionError) Unwrap() error { return e.cause }
func (e *renditionCompletionError) DeliveryFailure() deliveryfailure.Failure {
	return deliveryfailure.Failure{
		Kind:      deliveryfailure.KindUnknown,
		Code:      codeFinalizationPending,
		Retryable: true,
		Action:    deliveryfailure.ActionRetry,
		Message:   "The provider accepted this post. OpenPost will retry saving its result without sending it again.",
	}
}

// credentialError marks a failure to obtain or refresh the account credential.
// It keeps the cause for transient classification.
type credentialError struct {
	operation string
	cause     error
}

func (e *credentialError) Error() string          { return e.operation + ": " + e.cause.Error() }
func (e *credentialError) Unwrap() error          { return e.cause }
func (e *credentialError) CredentialCause() error { return e.cause }
