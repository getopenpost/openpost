package feedback

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

type chatTransport http.HandlerFunc

func (handler chatTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	out := httptest.NewRecorder()
	handler(out, req)
	return out.Result(), nil
}

func testChatDiscord(t *testing.T, handler http.HandlerFunc) *ChatDiscord {
	t.Helper()
	d := NewChatDiscord("private-token", "10", "20")
	d.client.Transport = chatTransport(func(w http.ResponseWriter, req *http.Request) {
		require.Equal(t, "https", req.URL.Scheme)
		require.Equal(t, "discord.com", req.URL.Host)
		require.Equal(t, "Bot private-token", req.Header.Get("Authorization"))
		handler(w, req)
	})
	return d
}

func TestChatDiscordConversation(t *testing.T) {
	d := testChatDiscord(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPut {
			require.Equal(t, "/api/v10/channels/30/thread-members/20", r.URL.Path)
			w.WriteHeader(204)
			return
		}
		require.Equal(t, http.MethodPost, r.Method)
		switch r.URL.Path {
		case "/api/v10/channels/10/messages":
			body, err := io.ReadAll(r.Body)
			require.NoError(t, err)
			require.JSONEq(t, `{"content":"OpenPost · Conversation 42","allowed_mentions":{"parse":[]},"nonce":"starter","enforce_nonce":true}`, string(body))
			fmt.Fprint(w, `{"channel_id":"10","id":"30"}`)
		case "/api/v10/channels/10/messages/30/threads":
			body, err := io.ReadAll(r.Body)
			require.NoError(t, err)
			require.JSONEq(t, `{"name":"Conversation 42"}`, string(body))
			fmt.Fprint(w, `{"type":11,"parent_id":"10","id":"30"}`)
		case "/api/v10/channels/30/messages":
			require.NoError(t, r.ParseMultipartForm(1<<20))
			file, header, err := r.FormFile("files[0]")
			require.NoError(t, err)
			defer file.Close()
			require.Equal(t, "openpost-feedback.jpg", header.Filename)
			data, err := io.ReadAll(file)
			require.NoError(t, err)
			require.Equal(t, "picture", string(data))
			payload := r.FormValue("payload_json")
			for _, expected := range []string{`"nonce":"report"`, `"enforce_nonce":true`, `"allowed_mentions":{"parse":[]}`, "Avery", "Studio", "question", "@everyone", "/planner"} {
				require.Contains(t, payload, expected)
			}
			require.NotContains(t, payload, "example.org")
			fmt.Fprint(w, `{"channel_id":"30","id":"40"}`)
		default:
			t.Fatalf("unexpected call %s", r.URL.Path)
		}
	})
	starter, err := d.Start(t.Context(), "starter", "Conversation 42")
	require.NoError(t, err)
	require.Equal(t, "30", starter)
	require.NoError(t, d.Thread(t.Context(), starter, "Conversation 42"))
	id, err := d.Send(t.Context(), starter, "report", Report{
		Category: "question", Message: "Hello @everyone", sender: sender{name: "Avery", email: "avery@example.org", workspace: "Studio"},
		Diagnostics: &Diagnostics{RoutePath: "/planner"}, Screenshot: &Screenshot{MIMEType: "image/jpeg", Data: "cGljdHVyZQ=="},
	})
	require.NoError(t, err)
	require.Equal(t, "40", id)
}

func TestChatDiscordThreadRetryVerifiesParent(t *testing.T) {
	parent := "10"
	d := testChatDiscord(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPut {
			require.Equal(t, "/api/v10/channels/30/thread-members/20", r.URL.Path)
			w.WriteHeader(204)
			return
		}
		if r.Method == http.MethodPost {
			w.WriteHeader(http.StatusBadRequest)
			fmt.Fprint(w, `{"code":160004}`)
			return
		}
		require.Equal(t, "/api/v10/channels/30", r.URL.Path)
		fmt.Fprintf(w, `{"type":11,"id":"30","parent_id":"%s"}`, parent)
	})
	require.NoError(t, d.Thread(t.Context(), "30", "topic"))
	parent = "11"
	require.Error(t, d.Thread(t.Context(), "30", "topic"))
}

func TestChatDiscordDoesNotSendAnEmailAsTheDisplayName(t *testing.T) {
	d := testChatDiscord(t, func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(r.Body)
		require.NoError(t, err)
		require.NotContains(t, string(body), "example.org")
		require.Contains(t, string(body), "Studio")
		fmt.Fprint(w, `{"channel_id":"30","id":"40"}`)
	})
	_, err := d.Send(t.Context(), "30", "report", Report{
		Category: "idea", Message: "A shortcut",
		sender: sender{name: "Avery@example.org", email: "avery@example.org", workspace: "Studio"},
	})
	require.NoError(t, err)
}

func TestChatDiscordReplies(t *testing.T) {
	d := testChatDiscord(t, func(w http.ResponseWriter, r *http.Request) {
		require.Equal(t, http.MethodGet, r.Method)
		require.Equal(t, "/api/v10/channels/30/messages", r.URL.Path)
		require.Equal(t, "100", r.URL.Query().Get("limit"))
		switch r.URL.Query().Get("after") {
		case "30":
			fmt.Fprint(w, `[
				{"id":"105","channel_id":"30","author":{"id":"99"},"content":"private"},
				{"id":"104","channel_id":"30","author":{"id":"20","bot":true},"content":"private"},
				{"id":"103","channel_id":"30","author":{"id":"20"},"webhook_id":"55","content":"private"},
				{"id":"102","channel_id":"30","author":{"id":"20"},"type":6,"content":"pinned"},
				{"id":"101","channel_id":"30","author":{"id":"20"},"type":19,"content":"two","timestamp":"2026-03-04T00:02:00Z"},
				{"id":"100","channel_id":"30","author":{"id":"20"},"content":"   "},
				{"id":"99","channel_id":"30","author":{"id":"20"},"type":0,"content":"one","timestamp":"2026-03-04T00:01:00Z"}
			]`)
		case "105":
			fmt.Fprint(w, `[{"id":"106","channel_id":"30","author":{"id":"20","system":true},"content":"private"}]`)
		case "106":
			fmt.Fprint(w, `[{"id":"107","channel_id":"31","author":{"id":"20"},"content":"someone else","timestamp":"2026-03-04T00:04:00Z"}]`)
		default:
			t.Fatalf("unexpected cursor %s", r.URL.RawQuery)
		}
	})
	replies, cursor, err := d.Replies(t.Context(), "30", "")
	require.NoError(t, err)
	require.Equal(t, []ChatReply{
		{ID: "99", Text: "one", CreatedAt: time.Date(2026, 3, 4, 0, 1, 0, 0, time.UTC)},
		{ID: "101", Text: "two", CreatedAt: time.Date(2026, 3, 4, 0, 2, 0, 0, time.UTC)},
	}, replies)
	require.Equal(t, "105", cursor)
	replies, cursor, err = d.Replies(t.Context(), "30", cursor)
	require.NoError(t, err)
	require.Empty(t, replies)
	require.Equal(t, "106", cursor)
	replies, cursor, err = d.Replies(t.Context(), "30", cursor)
	require.Error(t, err)
	require.Empty(t, replies)
	require.Equal(t, "106", cursor)
}

func TestChatDiscordRejectsRedirectsAndCrossChannelDuplicates(t *testing.T) {
	d := testChatDiscord(t, func(w http.ResponseWriter, r *http.Request) {
		require.Equal(t, "/api/v10/channels/10/messages", r.URL.Path)
		w.Header().Set("Location", "/do-not-follow")
		w.WriteHeader(http.StatusTemporaryRedirect)
		fmt.Fprint(w, "private-token")
	})
	_, err := d.Start(t.Context(), "key", "topic")
	require.ErrorContains(t, err, "307")
	require.NotContains(t, err.Error(), "private-token")
	d = testChatDiscord(t, func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(w, `{"id":"40","channel_id":"31"}`)
	})
	_, err = d.Send(t.Context(), "30", "key", Report{Category: "bug", Message: "can't publish"})
	require.Error(t, err)
}
