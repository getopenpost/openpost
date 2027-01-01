package platform

import (
	"errors"
	"fmt"
	"net/http"
	"testing"

	"github.com/stretchr/testify/require"
)

// Adapters classify the same error more than once. Every pass must agree with
// the first, for every code and subcode the tables know.
func TestMetaClassificationGivesTheSameResultOnEveryPass(t *testing.T) {
	codes := map[string]bool{"": true, "9": true, "99": true, "OAuthException": true}
	subcodes := map[string]bool{"": true, "99": true}
	for key := range metaExactMappings {
		codes[key.code], subcodes[key.subcode] = true, true
	}
	for code := range metaCodeMappings {
		codes[code], subcodes[code] = true, true
	}
	for subcode := range metaSubcodeMappings {
		codes[subcode], subcodes[subcode] = true, true
	}
	for _, code := range []string{"2207001", "2207005", "2207009", "2207023", "2207027", "2207042", "2207051", "2207053", "2207077", "36001", "36003"} {
		require.True(t, isMetaTerminalMediaCode(code))
		codes[code], subcodes[code] = true, true
	}
	wraps := []func(error) error{
		func(err error) error { return err },
		func(err error) error { return fmt.Errorf("instagram media publish: %w", err) },
		func(err error) error { return &MediaItemError{Operation: MediaItemPublishContainer, Err: err} },
	}
	checked := 0
	for code := range codes {
		for subcode := range subcodes {
			for _, status := range []int{400, 403, 429, 500, 408} {
				body := fmt.Sprintf(`{"error":{"code":%q,"error_subcode":%q}}`, code, subcode)
				for _, build := range []func() error{
					func() error { return NewHTTPError(status, nil, []byte(body)) },
					func() error { return &HTTPError{StatusCode: status, Code: code, Subcode: subcode} },
				} {
					err := build()
					first := classified(t, normalizeMetaPublishError(err))
					require.Equal(t, status, first.providerHTTPStatus())
					provesOnPublish := ErrorProvesRefusal(wraps[2](err))
					for _, wrap := range wraps {
						err = normalizeMetaPublishError(wrap(err))
						if again := classified(t, err); *again != *first {
							t.Fatalf("code %q subcode %q status %d: first %+v, then %+v", code, subcode, status, first, again)
						}
					}
					require.Equal(t, provesOnPublish, ErrorProvesRefusal(err))
					// Threads keeps a server status through any later pass.
					threads := classified(t, normalizeThreadsPublishError(err))
					require.Equal(t, threads, classified(t, normalizeMetaPublishError(normalizeThreadsPublishError(err))))
					checked++
				}
			}
		}
	}
	require.Greater(t, checked, 5000)
}

// classified returns a copy, so later passes cannot change it.
func classified(t *testing.T, err error) *HTTPError {
	t.Helper()
	var answer *HTTPError
	require.ErrorAs(t, err, &answer)
	snapshot := *answer
	return &snapshot
}

func TestErrorProvesRefusal(t *testing.T) {
	answer := func(status int, body string) error {
		return normalizeMetaPublishError(NewHTTPError(status, nil, []byte(body)))
	}
	publish := func(err error) error {
		return fmt.Errorf("publish: %w", &MediaItemError{Operation: MediaItemPublishContainer, Err: err})
	}
	const blocked = `{"error":{"code":4,"error_subcode":2207051}}`
	for _, tc := range []struct {
		name string
		err  error
		want bool
	}{
		{"bad request", answer(400, `{}`), true},
		{"unauthorized", answer(401, `{}`), true},
		{"forbidden", answer(403, `{}`), true},
		{"not found", answer(404, `{}`), true},
		{"unprocessable", answer(422, `{}`), true},
		{"rate limit on an ordinary call", answer(429, `{"error":{"code":4}}`), true},
		{"invalid parameter on publish", publish(answer(400, `{"error":{"code":100}}`)), true},
		{"image format on publish", publish(answer(400, `{"error":{"code":9004,"error_subcode":2207005}}`)), true},

		{"rate limit status on publish", publish(answer(429, `{}`)), false},
		{"rate limit status with a media code on publish", publish(answer(429, `{"error":{"code":9,"error_subcode":2207042}}`)), false},
		{"rate limit code on publish", publish(answer(400, `{"error":{"code":4}}`)), false},
		{"blocked subcode on publish", publish(answer(429, blocked)), false},
		{"blocked subcode with another code", publish(answer(400, `{"error":{"code":9,"error_subcode":2207051}}`)), false},
		{"blocked code on publish", publish(answer(400, `{"error":{"code":2207051}}`)), false},
		{"timeout", answer(408, `{"error":{"code":190}}`), false},
		{"server error with a client code", answer(500, `{"error":{"code":190}}`), false},
		{"temporary service code", answer(400, `{"error":{"code":2}}`), false},
		{"conflict", answer(409, `{}`), false},
		{"Facebook duplicate post", answer(400, `{"error":{"code":506}}`), false},
		{"duplicate named only in the message", NewHTTPError(403, nil, []byte(`{"title":"Forbidden","detail":"You are not allowed to create a Tweet with duplicate content."}`)), false},
		{"LinkedIn duplicate", &HTTPError{StatusCode: 422, Code: "linkedin:duplicate_content"}, false},
		{"Pinterest timeout", &HTTPError{StatusCode: 400, Code: "pinterest:create_timeout:21"}, false},
		{"lookup", NotAboutWrite(answer(403, `{}`)), false},
		{"wrapped lookup", fmt.Errorf("status: %w", NotAboutWrite(answer(404, `{}`))), false},
		{"transport", errors.New("connection reset"), false},
		{"none", nil, false},
	} {
		t.Run(tc.name, func(t *testing.T) { require.Equal(t, tc.want, ErrorProvesRefusal(tc.err)) })
	}
	require.NoError(t, NotAboutWrite(nil))
}

func TestRefusedResultsCarryTheirProof(t *testing.T) {
	base := PublishResult{SubmissionState: PublishSubmissionPending, ProviderState: "state", ProviderReference: "reference", RetrySafety: PublishRetryReconcileOnly}
	require.Empty(t, base.RefusalProof())
	for _, tc := range []struct {
		result PublishResult
		proof  RefusalProof
		state  PublishSubmissionState
		retry  PublishRetrySafety
	}{
		{NotSentResult(base), RefusalNotSent, PublishSubmissionNotSent, PublishRetrySafe},
		{RefusedResult(base), RefusalAnswered, PublishSubmissionRejected, PublishRetrySafe},
		{ReportedFailureResult(base), RefusalReported, PublishSubmissionRejected, PublishRetryNever},
	} {
		require.Equal(t, tc.proof, tc.result.RefusalProof())
		require.Equal(t, tc.state, tc.result.SubmissionState)
		require.Equal(t, tc.retry, tc.result.RetrySafety)
		require.Equal(t, "state", tc.result.ProviderState)
		require.Equal(t, "reference", tc.result.ProviderReference)
	}
}

func TestMetaCommentReadErrorLeavesTheProviderErrorUnchanged(t *testing.T) {
	original := NewHTTPError(http.StatusBadRequest, nil, []byte(`{"error":{"code":100,"error_subcode":33}}`))
	missing := metaCommentReadError(fmt.Errorf("instagram comments: %w", original))
	require.Equal(t, http.StatusNotFound, classified(t, missing).StatusCode)
	require.ErrorContains(t, missing, "instagram comments")
	require.Equal(t, http.StatusBadRequest, classified(t, original).StatusCode)
}
