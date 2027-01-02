package passwordmail

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/services/transactionalmail"
	"github.com/stretchr/testify/require"
)

func TestResendSenderUsesBearerAuthAndIdempotency(t *testing.T) {
	t.Parallel()

	var received map[string]any
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		require.Equal(t, "/emails", r.URL.Path)
		require.Equal(t, "Bearer resend-secret", r.Header.Get("Authorization"))
		require.Equal(t, "verify-challenge-1", r.Header.Get("Idempotency-Key"))
		require.NoError(t, json.NewDecoder(r.Body).Decode(&received))
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"id":"email-1"}`))
	}))
	defer server.Close()

	sender, err := NewResendSender(ResendConfig{
		APIKey:  "resend-secret",
		From:    "OpenPost <hello@example.com>",
		BaseURL: server.URL,
		Client:  server.Client(),
	})
	require.NoError(t, err)
	require.NoError(t, sender.SendEmailVerification(context.Background(), VerificationMessage{
		Recipient: "person@example.com", Code: "123456",
		ExpiresAt: time.Now().UTC().Add(10 * time.Minute), IdempotencyKey: "verify-challenge-1",
	}))
	require.Equal(t, "Verify your OpenPost email", received["subject"])
	require.Contains(t, received["text"], "123456")
	require.Contains(t, received["text"], "It expires in 10 minutes.")
}

func TestExpiresInSaysHowLongIsLeft(t *testing.T) {
	t.Parallel()
	for left, want := range map[time.Duration]string{
		-time.Minute:       "1 minute",
		10 * time.Minute:   "10 minutes",
		time.Hour:          "60 minutes",
		24 * time.Hour:     "24 hours",
		7 * 24 * time.Hour: "7 days",
	} {
		require.Equal(t, want, expiresIn(time.Now().Add(left+time.Second)), left)
	}
}

func TestApproverInvitationIncludesRoleAndAcceptanceLink(t *testing.T) {
	content, err := workspaceInvitationContent(transactionalmail.WorkspaceInvitationMessage{WorkspaceName: "Agency client", InviterName: "Agency", Role: "approver", ExpiresAt: time.Now().Add(time.Hour), AcceptURL: "https://openpost.test/invite/example"})
	require.NoError(t, err)
	require.Contains(t, content.Text, "Role: Approver")
	require.Contains(t, content.HTML, "https://openpost.test/invite/example")
}

func TestNotificationContentRejectsUnsafeURLsAndHeaderInjection(t *testing.T) {
	_, err := notificationContent(notificationMessage{
		Title: "Publish failed\r\nBcc: target@example.com", ActionURL: "javascript:alert(1)",
	})
	require.Error(t, err)

	content, err := notificationContent(notificationMessage{Title: "Publish failed\r\nBcc: target@example.com"})
	require.NoError(t, err)
	require.False(t, strings.ContainsAny(content.Subject, "\r\n"))
}

func TestNotificationSubjectNamesOpenPostOnce(t *testing.T) {
	for title, want := range map[string]string{
		"Publish failed": "OpenPost: Publish failed",
		"OpenPost could not deliver alerts to Discord": "OpenPost could not deliver alerts to Discord",
	} {
		content, err := notificationContent(notificationMessage{Title: title})
		require.NoError(t, err)
		require.Equal(t, want, content.Subject)
	}
}
