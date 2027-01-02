package platform

import (
	"fmt"
	"io"
	"net/http"
	"net/url"
	"testing"

	"github.com/openpost/backend/internal/inboxactivity"
	"github.com/stretchr/testify/require"
)

// stubFediverseComment serves comment 55 and returns the replies posted to it.
func stubFediverseComment(t *testing.T, visibility, acct, authorID string) *[]url.Values {
	t.Helper()
	posted := &[]url.Values{}
	ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		require.Equal(t, "Bearer token", req.Header.Get("Authorization"))
		if req.Method == http.MethodGet {
			require.Equal(t, "https://social.example/api/v1/statuses/55", req.URL.String())
			return jsonResponse(req, fmt.Sprintf(`{"id":"55","visibility":%q,"account":{"id":%q,"acct":%q}}`, visibility, authorID, acct)), nil
		}
		require.Equal(t, "https://social.example/api/v1/statuses", req.URL.String())
		body, err := io.ReadAll(req.Body)
		require.NoError(t, err)
		form, err := url.ParseQuery(string(body))
		require.NoError(t, err)
		*posted = append(*posted, form)
		return jsonResponse(req, `{"id":"90","url":"https://social.example/@maker/90"}`), nil
	})})
	return posted
}

// A private comment answered in public shows everyone that it exists, and what
// it was about.
func TestFediverseRepliesStayWithThePeopleWhoCanReadTheComment(t *testing.T) {
	for name, adapter := range map[string]CommentAdapter{
		"mastodon": NewMastodonAdapter("", "", "", "https://social.example"),
		"pixelfed": NewPixelfedAdapter("", "", "", "https://social.example"),
	} {
		// Pixelfed also has circles.
		for _, visibility := range []string{"public", "unlisted", "private", "direct", "circle"} {
			t.Run(name+" "+visibility, func(t *testing.T) {
				posted := stubFediverseComment(t, visibility, "ana@remote.example", "7")
				id, err := adapter.ReplyToComment(t.Context(), "token", "42", "55", "Your refund is on its way.")
				require.NoError(t, err)
				require.Equal(t, "90", id)
				require.Len(t, *posted, 1)
				require.Equal(t, visibility, (*posted)[0].Get("visibility"))
				require.Equal(t, "55", (*posted)[0].Get("in_reply_to_id"))
			})
		}
	}
}

// Mastodon tells only the people a post mentions about it.
func TestMastodonRepliesMentionTheAuthorOfTheComment(t *testing.T) {
	adapter := NewMastodonAdapter("", "", "", "https://social.example")
	for name, tc := range map[string]struct{ acct, authorID, message, want string }{
		"another server":        {"ana@remote.example", "7", "Thanks!", "@ana@remote.example Thanks!"},
		"same server":           {"ana", "7", "Thanks!", "@ana Thanks!"},
		"already mentioned":     {"ana@remote.example", "7", "Thanks @Ana@Remote.example, done.", "Thanks @Ana@Remote.example, done."},
		"ends a sentence":       {"ana", "7", "Thanks @ana.", "Thanks @ana."},
		"someone alike":         {"ana", "7", "Ask @anabel", "@ana Ask @anabel"},
		"namesake on a server":  {"ana", "7", "Ask @ana@remote.example", "@ana Ask @ana@remote.example"},
		"comment by the author": {"maker", "42", "One more thing.", "One more thing."},
	} {
		t.Run(name, func(t *testing.T) {
			posted := stubFediverseComment(t, "public", tc.acct, tc.authorID)
			_, err := adapter.ReplyToComment(t.Context(), "token", "42", "55", tc.message)
			require.NoError(t, err)
			require.Len(t, *posted, 1)
			require.Equal(t, tc.want, (*posted)[0].Get("status"))
		})
	}
}

func TestMastodonMentionsAreAnsweredLikeComments(t *testing.T) {
	posted := stubFediverseComment(t, "private", "ana@remote.example", "7")
	_, err := NewMastodonAdapter("", "", "", "https://social.example").ReplyToAccountActivity(t.Context(), "token", "42", "55",
		inboxactivity.EngagementSubject{Kind: "post", RemoteID: "55", Visibility: "private"}, "Glad you like it.")
	require.NoError(t, err)
	require.Len(t, *posted, 1)
	require.Equal(t, "private", (*posted)[0].Get("visibility"))
	require.Equal(t, "@ana@remote.example Glad you like it.", (*posted)[0].Get("status"))
}

// Without the comment nobody knows who may read the answer, so nothing goes
// out, and the person hears that it was not sent instead of "maybe".
func TestFediverseReplyIsNotSentWhenTheCommentCannotBeRead(t *testing.T) {
	for name, answer := range map[string]struct {
		status int
		body   string
	}{
		"server trouble":    {http.StatusBadGateway, `{}`},
		"comment gone":      {http.StatusNotFound, `{"error":"Record not found"}`},
		"audience unknown":  {http.StatusOK, `{"id":"55","account":{"id":"7","acct":"ana"}}`},
		"unreadable answer": {http.StatusOK, `<html>gateway</html>`},
	} {
		t.Run(name, func(t *testing.T) {
			ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
				require.Equal(t, http.MethodGet, req.Method, "nothing may be published")
				return jsonResponseWithStatus(req, answer.status, answer.body), nil
			})})
			_, err := NewMastodonAdapter("", "", "", "https://social.example").ReplyToComment(t.Context(), "token", "42", "55", "Thanks!")
			require.Error(t, err)
			require.True(t, ErrorProvesRefusal(err))
		})
	}
}

// Two accounts can share the start of a name. Without the right mention a
// direct message reaches the other person only.
func TestMastodonMessageMentionsExactlyThePersonItIsFor(t *testing.T) {
	var sent url.Values
	ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		require.Equal(t, http.MethodPost, req.Method)
		body, err := io.ReadAll(req.Body)
		require.NoError(t, err)
		sent, err = url.ParseQuery(string(body))
		require.NoError(t, err)
		return jsonResponse(req, `{"id":"90"}`), nil
	})})
	_, err := NewMastodonAdapter("", "", "", "https://social.example").SendMessage(t.Context(), "token", SendMessageRequest{
		AccountID: "42", CounterpartHandle: "@ana", ReplyToRemoteID: "55", Body: "Please ask @anabel for the invoice.",
	})
	require.NoError(t, err)
	require.Equal(t, "@ana Please ask @anabel for the invoice.", sent.Get("status"))
	require.Equal(t, "direct", sent.Get("visibility"))
}
