package deliveryfailure

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/diagnostics"
	"github.com/openpost/backend/internal/imageprepare"
	"github.com/openpost/backend/internal/inflight"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/posttext"
	"github.com/openpost/backend/internal/providerlimits"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/services/providerwrite"
)

const (
	KindValidation         = "validation"
	KindAuthExpired        = "auth_expired"
	KindReconnectRequired  = "reconnect_required"
	KindPermission         = "permission"
	KindBillingRequired    = "billing_required"
	KindDuplicateContent   = "duplicate_content"
	KindRateLimited        = "rate_limited"
	KindNetwork            = "network"
	KindProviderServer     = "provider_server"
	KindProviderProcessing = "provider_processing"
	KindUnknown            = "unknown"
)

// Codes of deliveries the provider has accepted but not finished. Both are
// checked again on their own and are never sent twice.
const (
	CodeProviderPending = "provider_submission_pending"
	// CodeTikTokInbox waits for the author, who finishes the post in TikTok.
	CodeTikTokInbox = "tiktok_inbox_delivered"
)

// CodeInterrupted is a delivery OpenPost stopped before anything was sent.
const CodeInterrupted = "interrupted"

// CodeUnconfirmed is a delivery that may have reached its provider.
const CodeUnconfirmed = "ambiguous_provider_write"

const unexplainedRejection = " rejected this post and gave no clear reason. Check the text and media, then publish again."

const (
	ActionEdit      = "edit"
	ActionReconnect = "reconnect"
	ActionBilling   = "billing"
	ActionRetry     = "retry"
	ActionProvider  = "open_provider"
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

// ClassifiedError allows domain errors to supply their own Failure without
// coupling this package back to domain packages such as publisher.
type ClassifiedError interface {
	DeliveryFailure() Failure
}

// CredentialCauseError marks a failure to obtain or refresh an account
// credential while exposing the underlying error for transient classification.
type CredentialCauseError interface {
	CredentialCause() error
}

func Classify(err error) Failure {
	if err == nil {
		return Failure{}
	}
	if failure, ok := classifyLocalFailure(err); ok {
		return failure
	}
	if failure, ok := classifyUnsettledWrite(err); ok {
		return failure
	}
	if errors.Is(err, mediastore.ErrObjectChanged) {
		return Failure{
			Kind: KindValidation, Code: "media_file_changed", Action: ActionEdit,
			Message: "A file in this post is no longer the one that was uploaded. Remove it and upload it again before publishing.",
		}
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
		return failureForKind(KindProviderProcessing, "", 0, 0)
	}

	var statusErr huma.StatusError
	if errors.As(err, &statusErr) && statusErr.GetStatus() == http.StatusPaymentRequired {
		return failureForKind(KindBillingRequired, "", http.StatusPaymentRequired, 0)
	}
	if errors.Is(err, context.Canceled) {
		// OpenPost stopped this run itself, at a shutdown or after losing its
		// database. A write that may be out is ambiguous and ended above.
		return Failure{Kind: KindUnknown, Code: CodeInterrupted, Retryable: true, Action: ActionRetry, Message: "OpenPost stopped before it sent this. It will try again by itself."}
	}
	if isNetworkFailure(err) {
		return failureForKind(KindNetwork, "", 0, 0)
	}
	return classifyFailureMessage(lower)
}

// classifyUnsettledWrite covers writes whose result is not known yet. It comes
// before every cause, because what broke a write does not say where it ended.
func classifyUnsettledWrite(err error) (Failure, bool) {
	if retryAfter, pending := providerwrite.IsPending(err); pending {
		return pendingProviderFailure(err, retryAfter), true
	}
	if errors.Is(err, providerwrite.ErrReconciliationExpired) {
		failure := classifyAmbiguousWrite(err)
		failure.Kind = KindProviderProcessing
		failure.Code = "provider_reconciliation_expired"
		return failure, true
	}
	if providerwrite.IsAmbiguous(err) {
		return classifyAmbiguousWrite(err), true
	}
	return Failure{}, false
}

func isNetworkFailure(err error) bool {
	var networkErr net.Error
	return errors.As(err, &networkErr) || errors.Is(err, context.DeadlineExceeded)
}

// classifyCredentialFailure keeps a transient token-endpoint failure retryable.
// Every other failure to obtain a credential requires reconnecting the account.
func classifyCredentialFailure(cause error) Failure {
	if isNetworkFailure(cause) || errors.Is(cause, context.Canceled) {
		return failureForKind(KindNetwork, "", 0, 0)
	}
	if failure, ok := classifyProviderHTTPFailure(cause); ok &&
		(failure.Retryable || failure.Action == ActionReconnect) {
		return failure
	}
	return failureForKind(KindReconnectRequired, "", 0, 0)
}

func classifyLocalFailure(err error) (Failure, bool) {
	var limit platform.TikTokPublishError
	if errors.As(err, &limit) && limit.Valid() {
		action := ActionEdit
		if limit == platform.TikTokPostingUnavailable {
			action = ActionProvider
		}
		return Failure{Kind: KindValidation, Code: string(limit), Action: action, Message: limit.Error()}, true
	}
	if errors.Is(err, posttext.ErrInvalid) || errors.Is(err, posttext.ErrMetadataRequired) {
		failure := failureForKind(KindValidation, "mention_choice_invalid", 0, 0)
		failure.Message = "OpenPost could not use a mention in this post. Choose the mention again, then publish again."
		return failure, true
	}
	var credential CredentialCauseError
	if errors.As(err, &credential) {
		return classifyCredentialFailure(credential.CredentialCause()), true
	}
	var classified ClassifiedError
	if errors.As(err, &classified) {
		return classified.DeliveryFailure(), true
	}
	if errors.Is(err, imageprepare.ErrUnavailable) || errors.Is(err, inflight.ErrBusy) {
		return Failure{
			Kind:      KindProviderProcessing,
			Code:      "image_processing_unavailable",
			Retryable: true,
			Action:    ActionRetry,
			Message:   "Image processing was busy. OpenPost will try again by itself.",
		}, true
	}
	var recovered *diagnostics.PanicError
	if errors.As(err, &recovered) {
		return Failure{
			Kind:    KindUnknown,
			Code:    "publication_panic",
			Action:  ActionEdit,
			Message: "OpenPost had a problem while publishing this. Check the post, then publish again.",
		}, true
	}
	return Failure{}, false
}

func classifyAmbiguousWrite(err error) Failure {
	if retryAfter, retryable := providerwrite.IsRetryable(err); retryable {
		failure := failureForKind(KindProviderProcessing, "idempotent_provider_retry", 0, retryAfter)
		failure.Message = "The connection to the provider dropped. OpenPost will try again without posting twice."
		return failure
	}
	if platform.ReportsDuplicate(err) {
		return unconfirmedDuplicate(err)
	}
	return Unconfirmed()
}

// unconfirmedDuplicate is an unknown outcome whose answer names an identical
// post. That post may be this one, so changing the text is not the first step.
func unconfirmedDuplicate(err error) Failure {
	failure := failureForKind(KindDuplicateContent, KindDuplicateContent, 0, 0)
	failure.Action = ActionProvider
	var providerErr *platform.HTTPError
	if errors.As(err, &providerErr) {
		failure.HTTPStatus = providerErr.StatusCode
	}
	return failure
}

// Unconfirmed is the failure behind CodeUnconfirmed. Only a person may send it
// again.
func Unconfirmed() Failure {
	failure := failureForKind(KindUnknown, CodeUnconfirmed, 0, 0)
	failure.Message = "This may already be live. OpenPost did not send it again. Check the provider before you publish again."
	failure.Action = ActionProvider
	failure.Retryable = false
	return failure
}

func classifyProviderHTTPFailure(err error) (Failure, bool) {
	var providerErr *platform.HTTPError
	if !errors.As(err, &providerErr) {
		return Failure{}, false
	}
	if failure, ok := classifyProviderSpecificFailure(err, providerErr); ok {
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
		action:  ActionProvider,
	},
	"bluesky:unconfirmed_email": {
		message: "Verify your email in Bluesky before publishing videos. Text and image posts remain available.",
		action:  ActionProvider,
	},
	"devnull:signature_rejected": {
		message: "dev/null rejected the commit signature. Reconnect with the SSH key on your GitHub account.",
		action:  ActionReconnect,
	},
	"devnull:key_or_user_unknown": {
		message: "dev/null did not recognize this SSH key or user. Add the key to GitHub, sign in at dev-null.sh, then reconnect.",
		action:  ActionReconnect,
	},
	"devnull:commit_rejected": {
		message: "dev/null rejected the commit. It may exceed 4000 characters, 3 images, or 10 MB per image.",
		action:  ActionEdit,
	},
	"devnull:rate_limited": {
		message: "dev/null allows 10 commits a minute. OpenPost will retry.",
	},
	"google:invalid_rapt": {
		message: "Google requires a new sign-in or approval from your Workspace administrator. Ask the administrator to trust OpenPost, then reconnect this account.",
		action:  ActionReconnect,
	},
	"pinterest:board_permission:29": {
		message: "This Pinterest account cannot publish to the selected board. Choose another board or reconnect the account if its access changed.",
		action:  ActionEdit,
	},
	"youtube:thumbnail_channel_verification_required": {
		message: "YouTube published the video but requires channel phone verification before it accepts a custom thumbnail. Verify the channel at youtube.com/verify, then set the thumbnail manually or retry it.",
		action:  ActionProvider,
	},
	"discord_attach_files_permission_lost": {
		message: "Allow Attach Files for the bot in this Discord channel, or remove the attachments.",
		kind:    KindPermission,
	},
	"discord_mention_permission_lost": {
		message: "Allow the bot to mention those roles, people, or @everyone in this Discord channel, or update the post's mention settings.",
		kind:    KindPermission,
		action:  ActionEdit,
	},
}

var dailyPublishingLimits = map[string]string{
	"youtube:daily_upload_quota_exceeded": "YouTube's daily upload quota for this application is exhausted. Reschedule this post after the daily quota resets.",
	"spam_risk_too_many_posts":            "This TikTok account reached its daily post limit. Reschedule after the limit resets.",
	"reached_active_user_cap":             "This app reached TikTok’s daily limit on creators. Reschedule for tomorrow.",
	"uploadLimitExceeded":                 "This YouTube channel reached its upload limit. Reschedule after the limit resets.",
}

func classifyProviderSpecificFailure(err error, providerErr *platform.HTTPError) (Failure, bool) {
	if message, ok := dailyPublishingLimits[providerErr.Code]; ok {
		failure := failureForKind(KindRateLimited, providerErr.Code, providerErr.StatusCode, 0)
		failure.Message = message
		failure.Retryable = false
		failure.Action = ActionEdit
		return failure, true
	}
	if providerErr.Code == "discord:bot_token_invalid" {
		// The instance-configured bot token is server configuration, not a
		// user credential. Reconnecting the user's Discord OAuth cannot fix
		// it, so the failure must not mark their account for reconnection.
		failure := failureForKind(KindPermission, providerErr.Code, providerErr.StatusCode, 0)
		failure.Message = "The Discord bot token configured for this server was rejected. An administrator must update the Discord bot token in the server settings, then try publishing again."
		return failure, true
	}
	if providerErr.Code == "pinterest:create_timeout:21" {
		// Pinterest timed out creating the Pin without confirming whether it
		// succeeded. Never auto-retry because replaying POST /v5/pins can
		// create a duplicate Pin.
		failure := failureForKind(KindProviderProcessing, providerErr.Code, providerErr.StatusCode, 0)
		failure.Retryable = false
		failure.Action = ActionProvider
		failure.Message = "Pinterest timed out while creating the Pin, so the Pin may already have been published. Check Pinterest before trying again."
		return failure, true
	}
	if providerErr.Code == "pinterest:temporarily_refused:1" {
		failure := failureForKind(KindProviderServer, providerErr.Code, providerErr.StatusCode, 0)
		failure.Retryable = true
		failure.Action = ActionRetry
		failure.Message = "Pinterest temporarily refused this Pin. OpenPost will retry later."
		return failure, true
	}
	if providerErr.Code == "linkedin:duplicate_content" {
		failure := failureForKind(KindDuplicateContent, providerErr.Code, providerErr.StatusCode, 0)
		failure.Retryable = false
		failure.Action = ActionEdit
		failure.Message = "LinkedIn reported this post as a duplicate of an existing post. Check LinkedIn before editing or republishing."
		return failure, true
	}
	return classifyMetaFailure(err, providerErr)
}

func providerFailureKindByStatus(status int, code string) string {
	switch {
	case strings.Contains(code, "duplicate") || status == http.StatusConflict:
		return KindDuplicateContent
	case strings.Contains(code, "expired"):
		return KindAuthExpired
	case status == http.StatusUnauthorized:
		return KindReconnectRequired
	case status == http.StatusForbidden:
		return KindPermission
	case status == http.StatusPaymentRequired:
		return KindBillingRequired
	case status == http.StatusTooManyRequests:
		return KindRateLimited
	case status == http.StatusBadRequest || status == http.StatusUnprocessableEntity:
		return KindValidation
	case status >= 500:
		return KindProviderServer
	default:
		return ""
	}
}

type metaFailureSpec struct {
	kind      string
	retryable bool
}

// metaPublishBlocked is an answer Meta has also given for posts that went live.
const metaPublishBlocked = "meta:media_rejected:2207051"

var metaFailureSpecs = map[string]metaFailureSpec{
	"meta:checkpoint:190:459":                {kind: KindReconnectRequired},
	"meta:checkpoint:instagram":              {kind: KindReconnectRequired},
	"meta:missing_page_role:190:492":         {kind: KindPermission},
	"meta:nonexistent:100:33":                {kind: KindValidation},
	"meta:rate_limit:368:1390008":            {kind: KindRateLimited, retryable: true},
	"meta:trial_reel_limit:2207078":          {kind: KindRateLimited, retryable: true},
	"meta:media_silent_audio:2207082":        {kind: KindProviderProcessing, retryable: true},
	"meta:media_not_ready:9004:2207052":      {kind: KindProviderProcessing},
	"meta:invalid_collaborator:110:2207018":  {kind: KindValidation},
	"meta:first_comment_rejected:20:1772107": {kind: KindValidation},
	"meta:invalid_link_attachment:4279047":   {kind: KindValidation},
	"meta:media_url_blocked_by_robots":       {kind: KindValidation},
	"meta:media_format:2207085":              {kind: KindValidation},
	// The adapter already retried the download within the publish. Offer a
	// retry without editing, but do not repeat it unattended: a URL Threads
	// cannot reach usually needs the operator to fix the media host.
	platform.MetaMediaDownloadFailedCode: {kind: KindProviderProcessing},
}

// classifyMetaFailure maps normalized Meta error codes to failure kinds with
// distinct recovery actions: checkpoint and expired credentials reconnect,
// a lost Page role reconnects after an admin grants it back, terminal media
// or missing objects ask for an edit, and transient outages retry.
func classifyMetaFailure(err error, providerErr *platform.HTTPError) (Failure, bool) {
	spec, ok := metaFailureSpecs[providerErr.Code]
	if !ok && strings.HasPrefix(providerErr.Code, "meta:media_rejected:") {
		spec = metaFailureSpec{kind: KindValidation}
		ok = true
	}
	if !ok {
		return Failure{}, false
	}
	failure := failureForKind(spec.kind, providerErr.Code, providerErr.StatusCode, providerErr.RetryAfter)
	failure.Retryable = spec.retryable
	if message := platform.MetaFailureMessageForItem(providerErr.Code, platform.FailedMediaItem(err)); message != "" {
		failure.Message = message
	}
	switch providerErr.Code {
	case "meta:missing_page_role:190:492":
		// The fix happens in the provider (Page admin grants a role) and
		// completes with a reconnect, not by opening the provider post.
		failure.Action = ActionReconnect
	case metaPublishBlocked:
		failure.Action = ActionProvider
	}
	failure.Subcode = providerErr.Subcode
	failure.TraceID = providerErr.TraceID
	return failure, true
}

func classifyFailureMessage(lower string) Failure {
	switch {
	case strings.Contains(lower, "quota exceeded"):
		return failureForKind(KindBillingRequired, "", http.StatusPaymentRequired, 0)
	case strings.Contains(lower, "refresh") || strings.Contains(lower, "auth error") ||
		strings.Contains(lower, "token"):
		return failureForKind(KindReconnectRequired, "", 0, 0)
	case strings.Contains(lower, "duplicate"):
		return failureForKind(KindDuplicateContent, "", 0, 0)
	case strings.Contains(lower, "permission") || strings.Contains(lower, "scope"):
		return failureForKind(KindPermission, "", 0, 0)
	case strings.Contains(lower, "validation") || strings.Contains(lower, "required") ||
		strings.Contains(lower, "unsupported"):
		return failureForKind(KindValidation, "", 0, 0)
	}
	return failureForKind(KindUnknown, "", 0, 0)
}

func failureForKind(kind, code string, status int, retryAfter time.Duration) Failure {
	failure := Failure{
		Kind:       kind,
		Code:       code,
		HTTPStatus: status,
		RetryAfter: retryAfter,
	}
	switch kind {
	case KindValidation:
		failure.Message = "The provider" + unexplainedRejection
		if status == 0 {
			// OpenPost stopped the post itself, before the provider answered.
			failure.Message = "This post does not fit what the provider accepts. Check the text, media and account settings, then publish again."
		}
		failure.Action = ActionEdit
	case KindAuthExpired:
		failure.Message = "The connection to the provider expired. Reconnect this account, then publish again."
		failure.Action = ActionReconnect
	case KindReconnectRequired:
		failure.Message = "Reconnect this account, then publish again."
		failure.Action = ActionReconnect
	case KindPermission:
		failure.Message = "OpenPost is missing a permission on the provider. Reconnect the account, approve every permission it asks for, then publish again."
		failure.Action = ActionProvider
	case KindBillingRequired:
		failure.Message = "Your plan does not cover this post. Upgrade in Billing, then publish again."
		failure.Action = ActionBilling
	case KindDuplicateContent:
		failure.Message = "The provider says the same post already exists. Check it there before you post again."
		failure.Action = ActionEdit
	case KindRateLimited:
		failure.Message = "The provider is limiting how often this account can post. OpenPost will try again."
		failure.Action = ActionRetry
		failure.Retryable = true
	case KindNetwork:
		failure.Message = "OpenPost could not reach the provider. It will try again by itself."
		failure.Action = ActionRetry
		failure.Retryable = true
	case KindProviderServer:
		failure.Message = "The provider is having problems. OpenPost will try again."
		failure.Action = ActionRetry
		failure.Retryable = true
	case KindProviderProcessing:
		failure.Message = "The provider did not finish processing the media. OpenPost will try again."
		failure.Action = ActionRetry
		failure.Retryable = true
	default:
		failure.Kind = KindUnknown
		failure.Message = "The provider did not publish this and gave no clear reason. Check the text and media, then publish again. If it keeps failing, reconnect the account."
		failure.Action = ActionEdit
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

// GaveUp is this failure once no automatic attempt follows. A retryable
// failure says that OpenPost will try again, which is no longer true.
func (f Failure) GaveUp() Failure {
	if !f.Retryable {
		return f
	}
	f.Retryable, f.RetryAfter = false, 0
	switch f.Kind {
	case KindRateLimited:
		f.Message = "The provider kept limiting how often this account can post. Publish it again later."
	case KindNetwork:
		f.Message = "OpenPost tried several times and could not reach the provider. Publish it again."
	case KindProviderServer:
		f.Message = "The provider kept having problems. Publish it again later."
	case KindProviderProcessing:
		f.Message = "The provider did not finish processing the media, even after several tries. Publish it again."
	default:
		f.Message = "OpenPost tried several times without success. Publish it again."
	}
	return f
}

// AwaitsProvider reports a delivery that is out and only needs checking.
func (f Failure) AwaitsProvider() bool {
	return f.Code == CodeProviderPending || f.Code == CodeTikTokInbox
}

func pendingProviderFailure(err error, retryAfter time.Duration) Failure {
	failure := failureForKind(KindProviderProcessing, CodeProviderPending, 0, retryAfter)
	// Retryable schedules the next look. There is nothing for a person to send.
	failure.Action = ActionProvider
	failure.Message = "The provider has not confirmed this post yet. OpenPost is checking and will not send it twice."
	var outcome *providerwrite.OutcomeError
	if errors.As(err, &outcome) && outcome.ProviderState == "inbox_delivered" {
		failure.Code = CodeTikTokInbox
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
	failure := failureForKind(KindProviderProcessing, "", 0, 0)
	if retryClass == platform.MediaRetryTerminal {
		failure.Message = "The provider could not use this media. Replace it, then publish again."
		failure.Retryable = false
		failure.Action = ActionEdit
	}
	return failure
}

// MayBePictureShape reports a rejected post whose cause is, or could be, a
// picture outside the shapes the provider takes.
func (f Failure) MayBePictureShape() bool {
	return f.refusedPictureShape() || f.unexplained()
}

func (f Failure) refusedPictureShape() bool {
	return f.Code == "meta:media_rejected:36003" || f.Code == "meta:media_rejected:2207009"
}

func (f Failure) unexplained() bool {
	return f.Kind == KindValidation && f.HTTPStatus != 0 &&
		strings.HasSuffix(f.Message, unexplainedRejection)
}

// Picture is one image of a post, in pixels.
type Picture struct{ Width, Height int }

// WithInstagramPictures names the picture Instagram does not take. When
// Instagram gave no reason, the picture is offered as the likeliest cause.
func (f Failure) WithInstagramPictures(pictures []Picture) Failure {
	if !f.MayBePictureShape() {
		return f
	}
	for i, picture := range pictures {
		shape := ""
		switch {
		case providerlimits.InstagramImageTooWide(picture.Width, picture.Height):
			shape = "wide"
		case providerlimits.InstagramImageTooTall(picture.Width, picture.Height):
			shape = "tall"
		default:
			continue
		}
		name := "the picture"
		if len(pictures) > 1 {
			name = fmt.Sprintf("picture %d", i+1)
		}
		opening := fmt.Sprintf("Instagram rejected %s because it is too %s.", name, shape)
		if f.unexplained() {
			opening = fmt.Sprintf("Instagram gave no clear reason. The likeliest one is that %s is too %s.", name, shape)
		}
		f.Message = fmt.Sprintf("%s Instagram takes shapes from %s to %s. Crop it, then publish again.",
			opening, providerlimits.InstagramTallestImage, providerlimits.InstagramWidestImage)
		return f
	}
	return f
}

// Named replaces the generic "the provider" wording with the network's display
// name so a failed post says which network needs attention.
func (f Failure) Named(provider string) Failure {
	name := strings.TrimSpace(capabilities.ProviderDisplayName(provider))
	if name == "" {
		return f
	}
	f.Message = strings.NewReplacer("The provider", name, "the provider", name).Replace(f.Message)
	return f
}
