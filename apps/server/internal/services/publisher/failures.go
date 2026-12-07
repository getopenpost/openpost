package publisher

import (
	"context"
	"errors"
	"math"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/diagnostics"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/posttext"
	"github.com/openpost/backend/internal/services/providerwrite"
)

const (
	FailureValidation         = "validation"
	FailureAuthExpired        = "auth_expired"
	FailureReconnectRequired  = "reconnect_required"
	FailurePermission         = "permission"
	FailureBillingRequired    = "billing_required"
	FailureDuplicateContent   = "duplicate_content"
	FailureRateLimited        = "rate_limited"
	FailureNetwork            = "network"
	FailureProviderServer     = "provider_server"
	FailureProviderProcessing = "provider_processing"
	FailureUnknown            = "unknown"
)

const (
	FailureActionEdit      = "edit"
	FailureActionReconnect = "reconnect"
	FailureActionBilling   = "billing"
	FailureActionRetry     = "retry"
	FailureActionProvider  = "open_provider"
)

type Failure struct {
	Subcode    string
	TraceID    string
	Kind       string
	Message    string
	Code       string
	HTTPStatus int
	Retryable  bool
	RetryAfter time.Duration
	Action     string
}

type RetryableError struct {
	Provider    string
	RenditionID string
	Failure     Failure
}

func (e *RetryableError) Error() string {
	return e.Failure.Message
}

// A provider-write receipt already holds the accepted result. Retry the same
// authorization so local state and its event can finish without another send.
type renditionCompletionError struct{ cause error }

func (e *renditionCompletionError) Error() string {
	return "finalizing accepted publication: " + e.cause.Error()
}
func (e *renditionCompletionError) Unwrap() error { return e.cause }

// credentialError marks a failure to obtain or refresh the account credential.
// It keeps the cause for transient classification.
type credentialError struct {
	operation string
	cause     error
}

func (e *credentialError) Error() string { return e.operation + ": " + e.cause.Error() }
func (e *credentialError) Unwrap() error { return e.cause }

func ClassifyFailure(err error) Failure {
	if err == nil {
		return Failure{}
	}
	if failure, ok := classifyLocalPublicationFailure(err); ok {
		return failure
	}
	if retryAfter, pending := providerwrite.IsPending(err); pending {
		return pendingProviderFailure(err, retryAfter)
	}
	if errors.Is(err, providerwrite.ErrReconciliationExpired) {
		failure := classifyAmbiguousWrite(err)
		failure.Kind = FailureProviderProcessing
		failure.Code = "provider_reconciliation_expired"
		return failure
	}
	if providerwrite.IsAmbiguous(err) {
		return classifyAmbiguousWrite(err)
	}
	if retryClass, ok := platform.MediaRetryClassificationForError(err); ok {
		return classifyMediaUploadFailure(err, retryClass)
	}
	// A typed provider response outranks message heuristics: a rejected
	// request that mentions processing is still a definite rejection.
	if failure, ok := classifyProviderHTTPFailure(err); ok {
		return failure
	}
	lower := strings.ToLower(err.Error())
	if strings.Contains(lower, "processing") &&
		(strings.Contains(lower, "failed") || strings.Contains(lower, "timeout")) {
		return failureForKind(FailureProviderProcessing, "", 0, 0)
	}

	var statusErr huma.StatusError
	if errors.As(err, &statusErr) && statusErr.GetStatus() == http.StatusPaymentRequired {
		return failureForKind(FailureBillingRequired, "", http.StatusPaymentRequired, 0)
	}
	if isNetworkFailure(err) {
		return failureForKind(FailureNetwork, "", 0, 0)
	}
	return classifyFailureMessage(lower)
}

func isNetworkFailure(err error) bool {
	var networkErr net.Error
	return errors.As(err, &networkErr) || errors.Is(err, context.DeadlineExceeded)
}

// classifyCredentialFailure keeps a transient token-endpoint failure retryable.
// Every other failure to obtain a credential requires reconnecting the account.
func classifyCredentialFailure(credential *credentialError) Failure {
	if isNetworkFailure(credential.cause) || errors.Is(credential.cause, context.Canceled) {
		return failureForKind(FailureNetwork, "", 0, 0)
	}
	if failure, ok := classifyProviderHTTPFailure(credential.cause); ok &&
		(failure.Retryable || failure.Action == FailureActionReconnect) {
		return failure
	}
	return failureForKind(FailureReconnectRequired, "", 0, 0)
}

func classifyLocalPublicationFailure(err error) (Failure, bool) {
	if errors.Is(err, posttext.ErrInvalid) || errors.Is(err, posttext.ErrMetadataRequired) {
		return failureForKind(FailureValidation, "mention_choice_invalid", 0, 0), true
	}
	var credential *credentialError
	if errors.As(err, &credential) {
		return classifyCredentialFailure(credential), true
	}
	var recovery *renditionRecoveryError
	if errors.As(err, &recovery) {
		return Failure{Kind: FailureUnknown, Code: "publication_recovery_pending", Retryable: true, Action: FailureActionRetry, Message: "Publishing was interrupted. OpenPost will check the saved delivery before sending again."}, true
	}
	var recovered *diagnostics.PanicError
	if errors.As(err, &recovered) {
		return Failure{Kind: FailureUnknown, Code: "publication_panic", Action: FailureActionEdit, Message: "OpenPost could not finish publishing this destination."}, true
	}
	var completion *renditionCompletionError
	if errors.As(err, &completion) {
		return Failure{Kind: FailureUnknown, Code: "publication_finalization_pending", Retryable: true, Action: FailureActionRetry, Message: "The provider accepted this post. OpenPost will retry saving its result without sending it again."}, true
	}
	return Failure{}, false
}

func classifyAmbiguousWrite(err error) Failure {
	if retryAfter, retryable := providerwrite.IsRetryable(err); retryable {
		failure := failureForKind(FailureProviderProcessing, "idempotent_provider_retry", 0, retryAfter)
		failure.Message = "The provider result was interrupted. OpenPost will retry with the same provider idempotency key."
		return failure
	}
	failure := failureForKind(FailureUnknown, "ambiguous_provider_write", 0, 0)
	failure.Message = "The provider may have accepted this publish. OpenPost did not send it again. Check the provider before retrying manually."
	failure.Action = FailureActionProvider
	failure.Retryable = false
	return failure
}

func classifyProviderHTTPFailure(err error) (Failure, bool) {
	var providerErr *platform.HTTPError
	if !errors.As(err, &providerErr) {
		return Failure{}, false
	}
	if failure, ok := classifyProviderSpecificFailure(providerErr); ok {
		return failure, true
	}
	code := strings.ToLower(providerErr.Code)
	kind := providerFailureKindByStatus(providerErr.StatusCode, code)
	if kind == "" {
		return Failure{}, false
	}
	failure := failureForKind(kind, providerErr.Code, providerErr.StatusCode, providerErr.RetryAfter)
	if override, ok := providerFailureOverrides[code]; ok && (override.kind == "" || override.kind == kind) {
		failure.Message = override.message
		if override.action != "" {
			failure.Action = override.action
		}
	}
	failure.Subcode = providerErr.Subcode
	failure.TraceID = providerErr.TraceID
	return failure, true
}

// providerFailureOverride replaces the generic guidance for a provider code.
// An empty action keeps the action of the classified kind; a kind limits the
// override to that classification.
type providerFailureOverride struct {
	message string
	action  string
	kind    string
}

var providerFailureOverrides = map[string]providerFailureOverride{
	"x:credits_depleted": {
		message: "The X developer account has run out of API credits. Add credits in the X developer console, then try again.",
		action:  FailureActionProvider,
	},
	"bluesky:unconfirmed_email": {
		message: "Verify your email in Bluesky before publishing videos. Text and image posts remain available.",
		action:  FailureActionProvider,
	},
	"devnull:signature_rejected": {
		message: "dev/null rejected the commit signature. Reconnect with the SSH key on your GitHub account.",
		action:  FailureActionReconnect,
	},
	"devnull:key_or_user_unknown": {
		message: "dev/null did not recognize this SSH key or user. Add the key to GitHub, sign in at dev-null.sh, then reconnect.",
		action:  FailureActionReconnect,
	},
	"devnull:commit_rejected": {
		message: "dev/null rejected the commit. It may exceed 4000 characters, 3 images, or 10 MB per image.",
		action:  FailureActionEdit,
	},
	"devnull:rate_limited": {
		message: "dev/null allows 10 commits a minute. OpenPost will retry.",
	},
	"google:invalid_rapt": {
		message: "Google requires a new sign-in or approval from your Workspace administrator. Ask the administrator to trust OpenPost, then reconnect this account.",
		action:  FailureActionReconnect,
	},
	"pinterest:board_permission:29": {
		message: "This Pinterest account cannot publish to the selected board. Choose another board or reconnect the account if its access changed.",
		action:  FailureActionEdit,
	},
	"youtube:thumbnail_channel_verification_required": {
		message: "YouTube published the video but requires channel phone verification before it accepts a custom thumbnail. Verify the channel at youtube.com/verify, then set the thumbnail manually or retry it.",
		action:  FailureActionProvider,
	},
	"discord_attach_files_permission_lost": {
		message: "Allow Attach Files for the bot in this Discord channel, or remove the attachments.",
		kind:    FailurePermission,
	},
	"discord_mention_permission_lost": {
		message: "Allow the bot to mention those roles, people, or @everyone in this Discord channel, or update the post's mention settings.",
		kind:    FailurePermission,
		action:  FailureActionEdit,
	},
}

func classifyProviderSpecificFailure(providerErr *platform.HTTPError) (Failure, bool) {
	if providerErr.Code == "youtube:daily_upload_quota_exceeded" {
		failure := failureForKind(FailureRateLimited, providerErr.Code, providerErr.StatusCode, 0)
		failure.Message = "YouTube's daily upload quota for this application is exhausted. Reschedule this post after the daily quota resets."
		failure.Retryable = false
		failure.Action = FailureActionEdit
		return failure, true
	}
	if providerErr.Code == "discord:bot_token_invalid" {
		// The instance-configured bot token is server configuration, not a
		// user credential. Reconnecting the user's Discord OAuth cannot fix
		// it, so the failure must not mark their account for reconnection.
		failure := failureForKind(FailurePermission, providerErr.Code, providerErr.StatusCode, 0)
		failure.Message = "The Discord bot token configured for this server was rejected. An administrator must update the Discord bot token in the server settings, then try publishing again."
		return failure, true
	}
	if providerErr.Code == "pinterest:create_timeout:21" {
		// Pinterest timed out creating the Pin without confirming whether it
		// succeeded. Never auto-retry because replaying POST /v5/pins can
		// create a duplicate Pin.
		failure := failureForKind(FailureProviderProcessing, providerErr.Code, providerErr.StatusCode, 0)
		failure.Retryable = false
		failure.Action = FailureActionProvider
		failure.Message = "Pinterest timed out while creating the Pin, so the Pin may already have been published. Check Pinterest before trying again."
		return failure, true
	}
	if providerErr.Code == "pinterest:temporarily_refused:1" {
		failure := failureForKind(FailureProviderServer, providerErr.Code, providerErr.StatusCode, 0)
		failure.Retryable = true
		failure.Action = FailureActionRetry
		failure.Message = "Pinterest temporarily refused this Pin. OpenPost will retry later."
		return failure, true
	}
	if providerErr.Code == "linkedin:duplicate_content" {
		failure := failureForKind(FailureDuplicateContent, providerErr.Code, providerErr.StatusCode, 0)
		failure.Retryable = false
		failure.Action = FailureActionEdit
		failure.Message = "LinkedIn reported this post as a duplicate of an existing post. Check LinkedIn before editing or republishing."
		return failure, true
	}
	return classifyMetaFailure(providerErr)
}

func providerFailureKindByStatus(status int, code string) string {
	switch {
	case strings.Contains(code, "duplicate") || status == http.StatusConflict:
		return FailureDuplicateContent
	case strings.Contains(code, "expired"):
		return FailureAuthExpired
	case status == http.StatusUnauthorized:
		return FailureReconnectRequired
	case status == http.StatusForbidden:
		return FailurePermission
	case status == http.StatusPaymentRequired:
		return FailureBillingRequired
	case status == http.StatusTooManyRequests:
		return FailureRateLimited
	case status == http.StatusBadRequest || status == http.StatusUnprocessableEntity:
		return FailureValidation
	case status >= 500:
		return FailureProviderServer
	default:
		return ""
	}
}

type metaFailureSpec struct {
	kind      string
	retryable bool
}

var metaFailureSpecs = map[string]metaFailureSpec{
	"meta:checkpoint:190:459":                {kind: FailureReconnectRequired},
	"meta:checkpoint:instagram":              {kind: FailureReconnectRequired},
	"meta:missing_page_role:190:492":         {kind: FailurePermission},
	"meta:nonexistent:100:33":                {kind: FailureValidation},
	"meta:rate_limit:368:1390008":            {kind: FailureRateLimited, retryable: true},
	"meta:trial_reel_limit:2207078":          {kind: FailureRateLimited, retryable: true},
	"meta:media_silent_audio:2207082":        {kind: FailureProviderProcessing, retryable: true},
	"meta:media_not_ready:9004:2207052":      {kind: FailureProviderProcessing},
	"meta:invalid_collaborator:110:2207018":  {kind: FailureValidation},
	"meta:first_comment_rejected:20:1772107": {kind: FailureValidation},
	"meta:invalid_link_attachment:4279047":   {kind: FailureValidation},
	"meta:media_url_blocked_by_robots":       {kind: FailureValidation},
	"meta:media_format:2207085":              {kind: FailureValidation},
}

// classifyMetaFailure maps normalized Meta error codes to failure kinds with
// distinct recovery actions: checkpoint and expired credentials reconnect,
// a lost Page role reconnects after an admin grants it back, terminal media
// or missing objects ask for an edit, and transient outages retry.
func classifyMetaFailure(providerErr *platform.HTTPError) (Failure, bool) {
	spec, ok := metaFailureSpecs[providerErr.Code]
	if !ok && strings.HasPrefix(providerErr.Code, "meta:media_rejected:") {
		spec = metaFailureSpec{kind: FailureValidation}
		ok = true
	}
	if !ok {
		return Failure{}, false
	}
	failure := failureForKind(spec.kind, providerErr.Code, providerErr.StatusCode, providerErr.RetryAfter)
	failure.Retryable = spec.retryable
	if message := platform.MetaFailureMessage(providerErr.Code); message != "" {
		failure.Message = message
	}
	if providerErr.Code == "meta:missing_page_role:190:492" {
		// The fix happens in the provider (Page admin grants a role) and
		// completes with a reconnect, not by opening the provider post.
		failure.Action = FailureActionReconnect
	}
	failure.Subcode = providerErr.Subcode
	failure.TraceID = providerErr.TraceID
	return failure, true
}

func classifyFailureMessage(lower string) Failure {
	switch {
	case strings.Contains(lower, "quota exceeded"):
		return failureForKind(FailureBillingRequired, "", http.StatusPaymentRequired, 0)
	case strings.Contains(lower, "refresh") || strings.Contains(lower, "auth error") ||
		strings.Contains(lower, "token"):
		return failureForKind(FailureReconnectRequired, "", 0, 0)
	case strings.Contains(lower, "duplicate"):
		return failureForKind(FailureDuplicateContent, "", 0, 0)
	case strings.Contains(lower, "permission") || strings.Contains(lower, "scope"):
		return failureForKind(FailurePermission, "", 0, 0)
	case strings.Contains(lower, "validation") || strings.Contains(lower, "required") ||
		strings.Contains(lower, "unsupported"):
		return failureForKind(FailureValidation, "", 0, 0)
	}
	return failureForKind(FailureUnknown, "", 0, 0)
}

func failureForKind(kind, code string, status int, retryAfter time.Duration) Failure {
	failure := Failure{
		Kind:       kind,
		Code:       code,
		HTTPStatus: status,
		RetryAfter: retryAfter,
	}
	switch kind {
	case FailureValidation:
		failure.Message = "The provider rejected this post. Edit the text, media or destination settings, then publish again."
		failure.Action = FailureActionEdit
	case FailureAuthExpired:
		failure.Message = "The provider session expired. Reconnect this account, then publish again."
		failure.Action = FailureActionReconnect
	case FailureReconnectRequired:
		failure.Message = "Reconnect this account, then publish again."
		failure.Action = FailureActionReconnect
	case FailurePermission:
		failure.Message = "The provider refused this publish. Reconnect the account and approve every permission it asks for, then publish again."
		failure.Action = FailureActionProvider
	case FailureBillingRequired:
		failure.Message = "Your current plan does not allow this publish. Open Billing to upgrade or add capacity, then publish again."
		failure.Action = FailureActionBilling
	case FailureDuplicateContent:
		failure.Message = "The provider rejected this as duplicate content. Change the text or media so it differs from a recent post, then publish again."
		failure.Action = FailureActionEdit
	case FailureRateLimited:
		failure.Message = "The provider is rate limiting this account. OpenPost will retry."
		failure.Action = FailureActionRetry
		failure.Retryable = true
	case FailureNetwork:
		failure.Message = "OpenPost could not reach the provider. It will retry automatically. If this keeps failing, check the provider status page."
		failure.Action = FailureActionRetry
		failure.Retryable = true
	case FailureProviderServer:
		failure.Message = "The provider is temporarily unavailable. OpenPost will retry."
		failure.Action = FailureActionRetry
		failure.Retryable = true
	case FailureProviderProcessing:
		failure.Message = "The provider did not finish processing the media. OpenPost will retry."
		failure.Action = FailureActionRetry
		failure.Retryable = true
	default:
		failure.Kind = FailureUnknown
		failure.Message = "The provider could not publish this destination and gave no usable reason. Review the text and media against the provider limits, then publish again. If it keeps failing, reconnect the account."
		failure.Action = FailureActionEdit
	}
	return failure
}

// RetryDelay returns bounded exponential backoff with caller-supplied jitter.
// jitterFraction is clamped to [-0.2, 0.2] for a predictable retry window.
func RetryDelay(attempt int, retryAfter time.Duration, jitterFraction float64) time.Duration {
	if attempt < 1 {
		attempt = 1
	}
	base := 30 * time.Second * time.Duration(math.Pow(2, float64(attempt-1)))
	if base > 15*time.Minute {
		base = 15 * time.Minute
	}
	if retryAfter > base {
		base = retryAfter
	}
	if base > 30*time.Minute {
		base = 30 * time.Minute
	}
	jitterFraction = max(-0.2, min(0.2, jitterFraction))
	return time.Duration(float64(base) * (1 + jitterFraction))
}

func pendingProviderFailure(err error, retryAfter time.Duration) Failure {
	failure := failureForKind(FailureProviderProcessing, "provider_submission_pending", 0, retryAfter)
	failure.Message = "The provider is still processing this publish. OpenPost will check its status without sending it again."
	var outcome *providerwrite.OutcomeError
	if errors.As(err, &outcome) && outcome.ProviderState == "inbox_delivered" {
		failure.Code = "tiktok_inbox_delivered"
		failure.Action = FailureActionProvider
		failure.Message = "Delivered to your TikTok inbox. Open TikTok to finish publishing. OpenPost will check for the published post."
	}
	return failure
}

func classifyMediaUploadFailure(err error, retryClass platform.MediaRetryClassification) Failure {
	if retryClass != platform.MediaRetryTerminal {
		if failure, ok := classifyProviderHTTPFailure(err); ok {
			return failure
		}
	}
	failure := failureForKind(FailureProviderProcessing, "", 0, 0)
	if retryClass == platform.MediaRetryTerminal {
		failure.Message = "The provider rejected or could not process this media. Replace the media before publishing again."
		failure.Retryable = false
		failure.Action = FailureActionEdit
	}
	return failure
}

// named replaces the generic "the provider" wording with the network's display
// name so a failed post says which network needs attention.
func (f Failure) named(provider string) Failure {
	name := strings.TrimSpace(capabilities.ProviderDisplayName(provider))
	if name == "" {
		return f
	}
	f.Message = strings.NewReplacer("The provider", name, "the provider", name).Replace(f.Message)
	return f
}
