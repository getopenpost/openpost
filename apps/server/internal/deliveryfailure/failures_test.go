package deliveryfailure

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/imageprepare"
	"github.com/openpost/backend/internal/inflight"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/stretchr/testify/require"
)

const blockedByInstagram = "meta:media_rejected:2207051"

func unconfirmed(cause error) error {
	return &providerwrite.OutcomeError{
		Kind: providerwrite.StatusAmbiguous,
		Err:  errors.Join(providerwrite.ErrOutcomeAmbiguous, cause),
	}
}

func pending(state string) error {
	return &providerwrite.OutcomeError{
		Kind: string(platform.PublishSubmissionPending), ProviderState: state,
		RetryAfter: time.Minute, Err: providerwrite.ErrOutcomePending,
	}
}

// requireNoInvitationToResend checks what a person reads about a post that may
// be live: it never failed, and looking comes before sending.
func requireNoInvitationToResend(t *testing.T, failure Failure) {
	t.Helper()
	require.Equal(t, ActionProvider, failure.Action)
	message := strings.ToLower(failure.Message)
	for _, claim := range []string{"failed", "did not publish", "rejected", "try again", "change the text", "then publish again"} {
		require.NotContains(t, message, claim)
	}
	if strings.Contains(message, "again") && !strings.Contains(message, "will not send it twice") {
		require.Contains(t, message, "check ")
		require.Contains(t, message, "before you")
	}
}

func TestEveryKnownCodeHasItsOwnMessage(t *testing.T) {
	t.Parallel()
	codes := slices.Concat(
		slices.Collect(maps.Keys(metaFailureSpecs)),
		slices.Collect(maps.Keys(providerFailureOverrides)),
		slices.Collect(maps.Keys(dailyPublishingLimits)),
		[]string{
			"discord:bot_token_invalid", "pinterest:create_timeout:21", "pinterest:temporarily_refused:1",
			"linkedin:duplicate_content",
		},
	)
	for _, code := range []string{
		"2207001", "2207005", "2207009", "2207023", "2207027", "2207042", "2207051", "2207053", "2207077", "36001", "36003",
	} {
		codes = append(codes, "meta:media_rejected:"+code)
	}
	statuses := map[string]int{
		"discord_attach_files_permission_lost": http.StatusForbidden,
		"discord_mention_permission_lost":      http.StatusForbidden,
	}
	generic := map[string]bool{}
	for _, status := range []int{400, 401, 402, 403, 409, 422, 429, 500} {
		generic[Classify(&platform.HTTPError{StatusCode: status}).Message] = true
	}
	for _, code := range codes {
		t.Run(code, func(t *testing.T) {
			status := statuses[code]
			if status == 0 {
				status = http.StatusBadRequest
			}
			failure := Classify(&platform.HTTPError{StatusCode: status, Code: code})
			require.Equal(t, code, failure.Code)
			require.NotEmpty(t, failure.Kind)
			require.NotEmpty(t, failure.Action)
			require.NotEmpty(t, failure.Message)
			if code != "linkedin:duplicate_content" {
				require.False(t, generic[failure.Message], "generic message: %s", failure.Message)
			}
		})
	}
}

func TestUnknownOutcomesAskForACheckBeforeAnythingElse(t *testing.T) {
	t.Parallel()
	for _, test := range []struct {
		name string
		err  error
		code string
	}{
		{"dropped connection", unconfirmed(context.DeadlineExceeded), "ambiguous_provider_write"},
		{"provider outage", unconfirmed(&platform.HTTPError{StatusCode: 502}), "ambiguous_provider_write"},
		{"rate limit on publish", unconfirmed(&platform.HTTPError{StatusCode: 429, Code: "meta:rate_limit:4"}), "ambiguous_provider_write"},
		{"blocked by Instagram", unconfirmed(&platform.HTTPError{StatusCode: 400, Code: blockedByInstagram}), "ambiguous_provider_write"},
		{"conflict without a reason", unconfirmed(&platform.HTTPError{StatusCode: 409}), "ambiguous_provider_write"},
		{"unreadable checkpoint", unconfirmed(platform.ErrUnreadableCheckpoint), "ambiguous_provider_write"},
		{"checks ran out", fmt.Errorf("reconcile: %w", providerwrite.ErrReconciliationExpired), "provider_reconciliation_expired"},
		{"LinkedIn duplicate", unconfirmed(&platform.HTTPError{StatusCode: 422, Code: "linkedin:duplicate_content"}), "duplicate_content"},
		{"Facebook duplicate", unconfirmed(&platform.HTTPError{StatusCode: 400, Code: "meta:506"}), "duplicate_content"},
	} {
		t.Run(test.name, func(t *testing.T) {
			failure := Classify(test.err)
			require.Equal(t, test.code, failure.Code)
			require.False(t, failure.Retryable)
			requireNoInvitationToResend(t, failure)
			require.Equal(t, failure, failure.GaveUp())
		})
	}
}

func TestPendingOutcomesSayOpenPostIsChecking(t *testing.T) {
	t.Parallel()
	for state, code := range map[string]string{"": CodeProviderPending, "inbox_delivered": CodeTikTokInbox} {
		failure := Classify(pending(state))
		require.Equal(t, code, failure.Code)
		require.True(t, failure.AwaitsProvider())
		// The worker uses this to look again. It never sends again.
		require.True(t, failure.Retryable)
		require.Contains(t, failure.Message, "OpenPost")
		requireNoInvitationToResend(t, failure)
	}
	// A rate limit or block also leaves a post pending, and nothing is being
	// processed then.
	require.NotContains(t, Classify(pending("")).Message, "processing")
}

func TestUnconfirmedDuplicateNamesTheNetworkThatHasThePost(t *testing.T) {
	t.Parallel()
	failure := Classify(unconfirmed(&platform.HTTPError{StatusCode: 422, Code: "linkedin:duplicate_content"})).Named("linkedin")
	require.Equal(t, KindDuplicateContent, failure.Kind)
	require.Equal(t, "LinkedIn says the same post already exists. Check it there before you post again.", failure.Message)
}

func TestInstagramBlockNeverInvitesAResendBeforeChecking(t *testing.T) {
	t.Parallel()
	// A stored attempt is rebuilt as this error, so it covers old failures too.
	failure := Classify(&platform.HTTPError{StatusCode: 400, Code: blockedByInstagram})
	require.Contains(t, failure.Message, "may")
	requireNoInvitationToResend(t, failure)
}

func TestDuplicateWithoutAnOutcomeStillAsksForACheck(t *testing.T) {
	t.Parallel()
	for _, err := range []error{
		&platform.HTTPError{StatusCode: 409},
		&platform.HTTPError{StatusCode: 422, Code: "linkedin:duplicate_content"},
		errors.New("duplicate status"),
	} {
		failure := Classify(err)
		require.Equal(t, KindDuplicateContent, failure.Kind)
		require.False(t, failure.Retryable)
		require.Contains(t, failure.Message, "Check")
		require.NotContains(t, failure.Message, "then publish again")
	}
}

func TestIdempotentProviderRetryIsOpenPostsOwn(t *testing.T) {
	t.Parallel()
	failure := Classify(&providerwrite.OutcomeError{
		Kind: providerwrite.StatusAmbiguous, Retryable: true, RetryAfter: 30 * time.Second,
		Err: providerwrite.ErrOutcomeAmbiguous,
	})
	require.True(t, failure.Retryable)
	require.Equal(t, 30*time.Second, failure.RetryAfter)
	require.Contains(t, failure.Message, "without posting twice")
}

func TestXDuplicateNamedOnlyInItsMessageIsADuplicate(t *testing.T) {
	answer := platform.NewHTTPError(403, nil, []byte(`{"detail":"You are not allowed to create a Tweet with duplicate content.","title":"Forbidden","status":403}`))
	require.True(t, platform.ReportsDuplicate(answer))
	require.False(t, platform.ReportsDuplicate(platform.NewHTTPError(403, nil, []byte(`{"detail":"Not permitted","status":403}`))))

	failure := Classify(unconfirmed(answer))
	require.Equal(t, KindDuplicateContent, failure.Kind)
	require.Equal(t, ActionProvider, failure.Action)
}

func TestTemporaryImageWorkerFailureIsRetryable(t *testing.T) {
	t.Parallel()
	for _, err := range []error{imageprepare.ErrUnavailable, inflight.ErrBusy} {
		failure := Classify(fmt.Errorf("bluesky gallery preflight: %w", err))
		require.True(t, failure.Retryable, "%v must be retryable", err)
		require.Equal(t, ActionRetry, failure.Action)
	}
}
