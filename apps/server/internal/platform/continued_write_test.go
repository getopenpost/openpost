package platform

import (
	"errors"
	"net/http"
	"testing"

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
