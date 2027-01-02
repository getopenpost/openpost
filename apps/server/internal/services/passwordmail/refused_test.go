package passwordmail

import (
	"bufio"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/transactionalmail"
	"github.com/stretchr/testify/require"
)

func note() notifications.EmailMessage {
	return notifications.EmailMessage{Recipient: "person@example.com", Title: "Hello", Body: "There"}
}

func TestMailServicesTellARefusedAccountFromARefusedAddress(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		cloudflare bool
		status     int
		body       string
		kind       error
	}{
		"Resend key":             {status: 401, body: `{"statusCode":401,"name":"validation_error","message":"API key is invalid"}`, kind: transactionalmail.ErrAccountRefused},
		"Resend domain":          {status: 403, body: `{"statusCode":403,"name":"validation_error","message":"The example.com domain is not verified."}`, kind: transactionalmail.ErrAccountRefused},
		"Resend quota":           {status: 429, body: `{"statusCode":429,"name":"monthly_quota_exceeded"}`, kind: transactionalmail.ErrAccountRefused},
		"Resend rate limit":      {status: 429, body: `{"statusCode":429,"name":"rate_limit_exceeded"}`},
		"Resend recipient":       {status: 422, body: `{"statusCode":422,"name":"invalid_parameter","message":"Invalid to field"}`, kind: transactionalmail.ErrMessageRefused},
		"Resend outage":          {status: 503, body: `{"statusCode":503,"name":"service_unavailable"}`},
		"Cloudflare token":       {cloudflare: true, status: 401, body: `{"success":false,"errors":[{"code":10101}]}`, kind: transactionalmail.ErrAccountRefused},
		"Cloudflare sender":      {cloudflare: true, status: 403, body: `{"success":false,"errors":[{"code":10204}]}`, kind: transactionalmail.ErrAccountRefused},
		"Cloudflare recipient":   {cloudflare: true, status: 400, body: `{"success":false,"errors":[{"code":10205}]}`, kind: transactionalmail.ErrMessageRefused},
		"Cloudflare rate limits": {cloudflare: true, status: 429, body: `{"success":false,"errors":[{"code":10004}]}`},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(tc.status)
				_, _ = io.WriteString(w, tc.body)
			}))
			defer server.Close()
			told := 0
			refused := func() { told++ }
			var sender Sender
			var err error
			if tc.cloudflare {
				sender, err = NewCloudflareSender(CloudflareConfig{AccountID: "a", APIToken: "t", From: "hello@example.com", BaseURL: server.URL, Client: server.Client(), Refused: refused})
			} else {
				sender, err = NewResendSender(ResendConfig{APIKey: "k", From: "hello@example.com", BaseURL: server.URL, Client: server.Client(), Refused: refused})
			}
			require.NoError(t, err)
			err = sender.DeliverNotificationEmail(t.Context(), note())
			require.Error(t, err)
			require.Equal(t, tc.kind, transactionalmail.FailureKind(err))
			require.Equal(t, tc.kind == transactionalmail.ErrAccountRefused, told == 1)
		})
	}
}

// smtpServer accepts everything except the command it refuses.
func smtpServer(t *testing.T, command, answer string) int {
	t.Helper()
	listener, err := (&net.ListenConfig{}).Listen(t.Context(), "tcp", "127.0.0.1:0")
	require.NoError(t, err)
	t.Cleanup(func() { _ = listener.Close() })
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		say := func(line string) { fmt.Fprint(conn, line+"\r\n") }
		say("220 test ESMTP")
		lines := bufio.NewScanner(conn)
		data := false
		for lines.Scan() {
			line := lines.Text()
			switch {
			case data && line != ".":
			case strings.HasPrefix(line, command):
				say(answer)
			case strings.HasPrefix(line, "EHLO"):
				say("250-test\r\n250 AUTH PLAIN")
			case strings.HasPrefix(line, "AUTH"):
				say("235 ok")
			case line == "DATA":
				data = true
				say("354 go on")
			default:
				data = false
				say("250 ok")
			}
		}
	}()
	return listener.Addr().(*net.TCPAddr).Port
}

func TestSMTPTellsARefusedSignInFromARefusedAddress(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		command, answer string
		kind            error
	}{
		"password":      {"AUTH", "535 5.7.8 Authentication failed", transactionalmail.ErrAccountRefused},
		"busy sign-in":  {"AUTH", "454 4.7.0 Temporary failure", nil},
		"sender":        {"MAIL", "553 5.7.1 Sender address rejected", transactionalmail.ErrAccountRefused},
		"recipient":     {"RCPT", "550 5.1.1 No such user", transactionalmail.ErrMessageRefused},
		"greylisted":    {"RCPT", "451 4.7.1 Try again later", nil},
		"sign-in first": {"RCPT", "530 5.7.0 Authentication required", transactionalmail.ErrAccountRefused},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			told := 0
			sender, err := NewSMTPSender(SMTPConfig{
				Host: "127.0.0.1", Port: smtpServer(t, tc.command, tc.answer), Username: "u", Password: "p",
				From: "hello@example.com", TLSMode: "none", Timeout: 5 * time.Second, Refused: func() { told++ },
			})
			require.NoError(t, err)
			err = sender.DeliverNotificationEmail(t.Context(), note())
			require.Error(t, err)
			require.Equal(t, tc.kind, transactionalmail.FailureKind(err))
			require.Equal(t, tc.kind == transactionalmail.ErrAccountRefused, told == 1)
		})
	}
}
