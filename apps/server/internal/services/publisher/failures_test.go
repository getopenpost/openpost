package publisher

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"testing"
	"time"

	"github.com/openpost/backend/internal/deliveryfailure"
	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

func TestClassifyFailureUsesStableTaxonomyAndRetryPolicy(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name      string
		err       error
		kind      string
		retryable bool
		action    string
		message   string
	}{
		{"validation", &platform.HTTPError{StatusCode: 422, Code: "invalid_media"}, FailureValidation, false, FailureActionEdit, ""},
		{"expired auth", &platform.HTTPError{StatusCode: 401, Code: "token_expired"}, FailureAuthExpired, false, FailureActionReconnect, ""},
		{"reconnect", &platform.HTTPError{StatusCode: 401}, FailureReconnectRequired, false, FailureActionReconnect, ""},
		{"discord bot token invalid", &platform.HTTPError{StatusCode: 401, Code: "discord:bot_token_invalid"}, FailurePermission, false, FailureActionProvider, ""},
		{"permission", &platform.HTTPError{StatusCode: 403}, FailurePermission, false, FailureActionProvider, ""},
		{"youtube thumbnail verification", &platform.HTTPError{StatusCode: 403, Code: "youtube:thumbnail_channel_verification_required"}, FailurePermission, false, FailureActionProvider, "youtube.com/verify"},
		{"billing", &platform.HTTPError{StatusCode: 402}, FailureBillingRequired, false, FailureActionBilling, ""},
		{"duplicate", &platform.HTTPError{StatusCode: 409}, FailureDuplicateContent, false, FailureActionEdit, ""},
		{"TikTok creator cap", &platform.HTTPError{StatusCode: 429, Code: "spam_risk_too_many_posts"}, FailureRateLimited, false, FailureActionEdit, "daily post limit"},
		{"TikTok app cap", &platform.HTTPError{StatusCode: 400, Code: "reached_active_user_cap"}, FailureRateLimited, false, FailureActionEdit, "daily limit on creators"},
		{"rate limit", &platform.HTTPError{StatusCode: 429, RetryAfter: time.Minute}, FailureRateLimited, true, FailureActionRetry, ""},
		{"network", context.DeadlineExceeded, FailureNetwork, true, FailureActionRetry, ""},
		{"provider server", &platform.HTTPError{StatusCode: 503}, FailureProviderServer, true, FailureActionRetry, ""},
		{"provider processing", errors.New("provider processing timeout"), FailureProviderProcessing, true, FailureActionRetry, ""},
		{"media reconcile", &platform.MediaUploadError{RetryClassification: platform.MediaRetryReconcile, Err: errors.New("processing pending")}, FailureProviderProcessing, true, FailureActionRetry, ""},
		{"media terminal", &platform.MediaUploadError{RetryClassification: platform.MediaRetryTerminal, Err: errors.New("processing failed")}, FailureProviderProcessing, false, FailureActionEdit, ""},
		{"Pinterest ambiguous creation", &platform.HTTPError{StatusCode: 400, Code: "pinterest:create_timeout:21"}, FailureProviderProcessing, false, FailureActionProvider, "Check Pinterest"},
		{"Pinterest temporary refusal", &platform.HTTPError{StatusCode: 400, Code: "pinterest:temporarily_refused:1"}, FailureProviderServer, true, FailureActionRetry, ""},
		{"LinkedIn duplicate", &platform.HTTPError{StatusCode: 422, Code: "linkedin:duplicate_content"}, FailureDuplicateContent, false, FailureActionEdit, "Check LinkedIn"},
		{"Threads invalid attachment", &platform.HTTPError{StatusCode: 400, Code: "meta:invalid_link_attachment:4279047", Subcode: "4279047"}, FailureValidation, false, FailureActionEdit, "invalid link attachment"},
		{"Threads carousel media download", fmt.Errorf("threads %w", &platform.MediaItemError{Index: 7, Operation: platform.MediaItemCreateContainer, Err: &platform.HTTPError{StatusCode: 400, Code: "meta:media_download_failed:1:2207052", Subcode: "2207052"}}), FailureProviderProcessing, false, FailureActionRetry, "could not download carousel item 7"},
		{"Facebook blocked media crawler", &platform.HTTPError{StatusCode: 400, Code: "meta:media_url_blocked_by_robots"}, FailureValidation, false, FailureActionEdit, "meta-externalfetcher"},
		{"unknown", errors.New("unexpected adapter failure"), FailureUnknown, false, FailureActionEdit, ""},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			failure := deliveryfailure.Classify(test.err)
			require.Equal(t, test.kind, failure.Kind)
			require.Equal(t, test.retryable, failure.Retryable)
			require.Equal(t, test.action, failure.Action)
			require.NotEmpty(t, failure.Message)
			if test.message != "" {
				require.Contains(t, failure.Message, test.message)
			}
		})
	}
	require.Equal(t, http.StatusTooManyRequests, deliveryfailure.Classify(&platform.HTTPError{StatusCode: 429}).HTTPStatus)
}

func TestClassifyMetaFailuresPreserveBoundedDiagnostics(t *testing.T) {
	t.Parallel()
	failure := deliveryfailure.Classify(&platform.HTTPError{
		StatusCode: 401,
		Code:       "meta:checkpoint:190:459",
		Subcode:    "459",
		TraceID:    "A1b2C3d4",
	})
	require.Equal(t, "459", failure.Subcode)
	require.Equal(t, "A1b2C3d4", failure.TraceID)
}

func TestDiscordAttachmentPermissionFailureExplainsHowToPublish(t *testing.T) {
	t.Parallel()
	failure := deliveryfailure.Classify(&platform.HTTPError{
		StatusCode: http.StatusForbidden,
		Code:       "discord_attach_files_permission_lost",
	})
	require.Equal(t, FailurePermission, failure.Kind)
	require.False(t, failure.Retryable)
	require.Equal(t, FailureActionProvider, failure.Action)
	require.Contains(t, failure.Message, "Attach Files")
	require.Contains(t, failure.Message, "remove the attachments")
}

func TestDiscordMentionPermissionFailureExplainsHowToFix(t *testing.T) {
	t.Parallel()
	failure := deliveryfailure.Classify(&platform.HTTPError{
		StatusCode: http.StatusForbidden,
		Code:       "discord_mention_permission_lost",
	})
	require.Equal(t, FailurePermission, failure.Kind)
	require.False(t, failure.Retryable)
	require.Equal(t, FailureActionEdit, failure.Action)
	require.Contains(t, failure.Message, "@everyone")
}

func TestProviderPrerequisiteFailuresGiveProviderGuidance(t *testing.T) {
	t.Parallel()
	for _, test := range []struct {
		code    string
		status  int
		message string
	}{{"x:credits_depleted", 402, "X developer account"}, {"bluesky:unconfirmed_email", 403, "Verify your email"}, {"google:invalid_rapt", 401, "Workspace administrator"}, {"devnull:signature_rejected", 401, "SSH key on your GitHub account"}, {"devnull:commit_rejected", 422, "exceed 4000 characters"}} {
		failure := deliveryfailure.Classify(&platform.HTTPError{StatusCode: test.status, Code: test.code})
		require.Contains(t, failure.Message, test.message)
		require.False(t, failure.Retryable)
		require.NotEqual(t, FailureActionBilling, failure.Action)
	}
}

func TestCredentialFailuresRequireReconnectOnlyWhenNotTransient(t *testing.T) {
	t.Parallel()
	timeout := &net.OpError{Op: "dial", Err: &timeoutError{}}
	for _, test := range []struct {
		name      string
		cause     error
		kind      string
		retryable bool
	}{
		{"token endpoint timeout", timeout, FailureNetwork, true},
		{"deadline", context.DeadlineExceeded, FailureNetwork, true},
		{"token endpoint outage", &platform.HTTPError{StatusCode: 503}, FailureProviderServer, true},
		{"token endpoint rate limit", &platform.HTTPError{StatusCode: 429}, FailureRateLimited, true},
		{"revoked refresh token", fmt.Errorf("failed to refresh token: %w", &platform.HTTPError{StatusCode: 400, Code: "invalid_grant"}), FailureReconnectRequired, false},
		{"missing refresh support", errors.New("token expired for account a and provider does not support refresh"), FailureReconnectRequired, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			failure := deliveryfailure.Classify(fmt.Errorf("media upload failed for m: %w", &credentialError{operation: "auth error", cause: test.cause}))
			require.Equal(t, test.kind, failure.Kind)
			require.Equal(t, test.retryable, failure.Retryable)
			require.Equal(t, !test.retryable, failure.Action == FailureActionReconnect)
		})
	}
}

type timeoutError struct{}

func (*timeoutError) Error() string   { return "i/o timeout" }
func (*timeoutError) Timeout() bool   { return true }
func (*timeoutError) Temporary() bool { return true }

func TestTypedProviderRejectionOutranksProcessingWording(t *testing.T) {
	t.Parallel()
	rejected := deliveryfailure.Classify(fmt.Errorf("video processing failed: %w", &platform.HTTPError{StatusCode: 400, Code: "invalid_video"}))
	require.Equal(t, FailureValidation, rejected.Kind)
	require.False(t, rejected.Retryable)
	require.Equal(t, "invalid_video", rejected.Code)

	untyped := deliveryfailure.Classify(errors.New("video processing failed"))
	require.Equal(t, FailureProviderProcessing, untyped.Kind)
	require.True(t, untyped.Retryable)
}
