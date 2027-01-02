package platform

import (
	"errors"
	"net/http"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// A worker can stop between preparing a reply and sending it, or before it read
// the answer. The next one continues that write only while somebody wants it.
func TestAContinuedReplyGoesOutOnlyWhileItIsWanted(t *testing.T) {
	const (
		parent = `{"uri":"at://did:plc:openpost/app.bsky.feed.post/3kparent","cid":"bafyparent"}`
		key    = "3kpostaaaaaaa"
	)
	for name, network := range map[string]struct {
		adapter            PublishResumer
		replyTo, reference string
		// looks answers the reads that come first. None of them finds a post.
		looks      map[string]func(*http.Request) *http.Response
		send, sent string
	}{
		"threads": {
			adapter: NewThreadsAdapter("", "", ""), replyTo: "root-1", reference: "th1:container:container-1",
			looks: map[string]func(*http.Request) *http.Response{
				"/v1.0/container-1": func(r *http.Request) *http.Response { return jsonResponse(r, `{"status":"FINISHED"}`) },
			},
			send: "/v1.0/account-1/threads_publish", sent: `{"id":"reply-1"}`,
		},
		"bluesky": {
			adapter: NewBlueskyAdapter(""), replyTo: parent, reference: key,
			looks: map[string]func(*http.Request) *http.Response{
				"/xrpc/com.atproto.repo.getRecord": func(r *http.Request) *http.Response {
					return jsonResponseWithStatus(r, http.StatusBadRequest, `{"error":"RecordNotFound","message":"Could not locate record"}`)
				},
			},
			send: "/xrpc/com.atproto.repo.createRecord", sent: `{"uri":"at://did:plc:openpost/app.bsky.feed.post/` + key + `","cid":"bafypost"}`,
		},
	} {
		for answer, check := range map[string]struct {
			err   error
			sends int
			state PublishSubmissionState
			proof RefusalProof
		}{
			"wanted":           {nil, 1, PublishSubmissionAccepted, ""},
			"nobody wants it":  {NotSent(errors.New("the run has ended")), 0, PublishSubmissionNotSent, RefusalNotSent},
			"nobody knows now": {errors.New("database unavailable"), 0, PublishSubmissionPending, ""},
		} {
			t.Run(name+"/"+answer, func(t *testing.T) {
				sends := 0
				ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
					if r.URL.Path == network.send {
						sends++
						return jsonResponse(r, network.sent), nil
					}
					look := network.looks[r.URL.Path]
					require.NotNil(t, look, r.URL.Path)
					return look(r), nil
				})})
				req := &PublishRequest{Content: "More detail", ReplyToID: network.replyTo}
				req.SetStillWanted(func() error { return check.err })

				result, err := network.adapter.ResumePublish(t.Context(), "token", "account-1", req, network.reference)
				require.Equal(t, check.err, err)
				require.Equal(t, check.sends, sends)
				require.Equal(t, check.state, result.SubmissionState)
				require.Equal(t, check.proof, result.RefusalProof())
				if check.state == PublishSubmissionPending {
					require.Equal(t, network.reference, result.ProviderReference, "the next look needs it")
				}
			})
		}
	}
}

// What comes before a call can take a while, and so can the wait before a refused
// call is repeated. The run can end in both.
func TestAReplyStopsWhenItsRunEndsRightBeforeACall(t *testing.T) {
	originalBackoff := metaPropagationBackoff
	t.Cleanup(func() { metaPropagationBackoff = originalBackoff })
	metaPropagationBackoff = time.Millisecond
	const key = "3kpostaaaaaaa"
	for name, tc := range map[string]struct {
		adapter   PublishResumer
		request   PublishRequest
		reference string
		answers   map[string]string
		refused   string
		endsAt    string
		send      string
		sends     int
	}{
		"threads, between two calls": {
			adapter: NewThreadsAdapter("", "", ""), reference: "th1:container:container-1",
			request: PublishRequest{Content: "More detail", ReplyToID: "root-1"},
			answers: map[string]string{"/v1.0/container-1": `{"status":"FINISHED"}`},
			send:    "/v1.0/account-1/threads_publish", endsAt: "/v1.0/account-1/threads_publish", sends: 1,
			refused: `{"error":{"message":"The requested resource does not exist","type":"OAuthException","code":24,"error_subcode":4279009}}`,
		},
		"bluesky, while it looks up a mention": {
			adapter: NewBlueskyAdapter(""), reference: key,
			request: PublishRequest{Content: "Thanks @ana.example", ReplyToID: `{"uri":"at://did:plc:openpost/app.bsky.feed.post/3kparent","cid":"bafyparent"}`},
			answers: map[string]string{"/xrpc/com.atproto.identity.resolveHandle": `{"did":"did:plc:ana"}`},
			send:    "/xrpc/com.atproto.repo.createRecord", endsAt: "/xrpc/com.atproto.identity.resolveHandle",
		},
	} {
		t.Run(name, func(t *testing.T) {
			sends, ended := 0, false
			ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				ended = ended || r.URL.Path == tc.endsAt
				switch {
				case r.URL.Path == tc.send:
					sends++
					return jsonResponseWithStatus(r, http.StatusBadRequest, tc.refused), nil
				case r.URL.Path == "/xrpc/com.atproto.repo.getRecord":
					return jsonResponseWithStatus(r, http.StatusBadRequest, `{"error":"RecordNotFound"}`), nil
				}
				require.Contains(t, tc.answers, r.URL.Path)
				return jsonResponse(r, tc.answers[r.URL.Path]), nil
			})})
			req := tc.request
			req.SetStillWanted(func() error {
				if ended {
					return NotSent(errors.New("the run has ended"))
				}
				return nil
			})

			result, err := tc.adapter.ResumePublish(t.Context(), "token", "account-1", &req, tc.reference)
			require.EqualError(t, err, "the run has ended")
			require.True(t, ended)
			require.Equal(t, tc.sends, sends)
			require.Equal(t, RefusalNotSent, result.RefusalProof())
		})
	}
}
