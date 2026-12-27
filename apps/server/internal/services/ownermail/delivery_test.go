package ownermail_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/openpost/backend/internal/services/ownermail"
	"github.com/openpost/backend/internal/services/passwordmail"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

const payload = `{"id":"abc"}`

func queued(t *testing.T) *bun.DB {
	t.Helper()
	db := testdb.New(t)
	_, err := db.ExecContext(t.Context(), `INSERT INTO users (id,email,email_verified_at) VALUES ('customer','ana@example.org',now())`)
	require.NoError(t, err)
	_, err = db.ExecContext(t.Context(), `INSERT INTO owner_emails (id,actor_id,user_id,recipient,subject,message,unsubscribe_token)
  VALUES ('abc','owner','customer','ana@example.org','Getting started','Hey Ana!
Could you try <drafts> & reply?','ABCDEFGHIJKLMNOPQRSTUVWXYZ')`)
	require.NoError(t, err)
	return db
}

func checkReceipt(t *testing.T, db *bun.DB, status string) {
	t.Helper()
	var row struct{ Status, Subject, Message string }
	require.NoError(t, db.NewRaw("SELECT status,subject,message FROM owner_emails WHERE id='abc'").Scan(t.Context(), &row))
	require.Equal(t, status, row.Status)
	require.Equal(t, "Getting started", row.Subject)
	if status == "queued" {
		require.Contains(t, row.Message, "Hey Ana!")
	} else {
		require.Empty(t, row.Message)
	}
}

func TestOwnerEmailRetriesWithSameEnvelopeAndClearsMessage(t *testing.T) {
	t.Parallel()
	db := queued(t)
	type request struct {
		From, Subject, Text, HTML string
		To                        []string
		ReplyTo                   string `json:"reply_to"`
		Headers                   map[string]string
		Key, Path, Auth           string
	}
	attempts := make(chan request, 3)
	mock := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req request
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		req.Key = r.Header.Get("Idempotency-Key")
		req.Path = r.URL.Path
		req.Auth = r.Header.Get("Authorization")
		attempts <- req
		if len(attempts) == 1 {
			http.Error(w, req.Text, http.StatusServiceUnavailable)
			return
		}
		_, _ = w.Write([]byte(`{"id":"resend-id"}`))
	}))
	t.Cleanup(mock.Close)
	sender, err := passwordmail.NewResendSender(passwordmail.ResendConfig{APIKey: "test-secret", BaseURL: mock.URL, Client: mock.Client(), From: "hello@example.org"})
	require.NoError(t, err)
	service := ownermail.New(sender, db, "https://app.example.org/")
	err = service.Deliver(t.Context(), payload, false)
	require.Error(t, err)
	require.NotContains(t, err.Error(), "Hey Ana!")
	require.NotContains(t, err.Error(), "ABCDEFGHIJKLMNOPQRSTUVWXYZ")
	checkReceipt(t, db, "queued")
	require.NoError(t, service.Deliver(t.Context(), payload, true))
	checkReceipt(t, db, "accepted")
	require.NoError(t, service.Deliver(t.Context(), payload, true))
	require.Len(t, attempts, 2)
	first := <-attempts
	require.Equal(t, first, <-attempts)
	require.Equal(t, "/emails", first.Path)
	require.Equal(t, "Bearer test-secret", first.Auth)
	require.Equal(t, "owner-email-abc", first.Key)
	require.Equal(t, "Rodrigo <rodrigo@openpo.st>", first.From)
	require.Equal(t, "rodrigo@openpo.st", first.ReplyTo)
	require.Equal(t, []string{"ana@example.org"}, first.To)
	require.Equal(t, "Getting started", first.Subject)
	require.Contains(t, first.Text, "Hey Ana!\nCould you try <drafts> & reply?")
	require.Contains(t, first.HTML, "Hey Ana!<br>Could you try &lt;drafts&gt; &amp; reply?")
	const stop = "https://app.example.org/api/v1/owner-email/unsubscribe/ABCDEFGHIJKLMNOPQRSTUVWXYZ"
	require.Contains(t, first.Text, stop)
	require.Contains(t, first.HTML, `href="`+stop+`"`)
	require.Equal(t, "<"+stop+">", first.Headers["List-Unsubscribe"])
	require.Equal(t, "List-Unsubscribe=One-Click", first.Headers["List-Unsubscribe-Post"])
}

type unexpectedSender struct{ t *testing.T }

func (s unexpectedSender) SendOwnerEmail(context.Context, string, string, string, string, string) error {
	s.t.Fatal("sent despite changed recipient, expired delivery or invalid configuration")
	return nil
}

func TestOwnerEmailRechecksEligibilityAtDelivery(t *testing.T) {
	t.Parallel()
	for name, change := range map[string]string{
		"opted out":       "INSERT INTO owner_email_optouts(user_id) VALUES ('customer')",
		"unverified":      "UPDATE users SET email_verified_at=NULL",
		"address changed": "UPDATE users SET email='bea@example.org'",
		"break glass":     "UPDATE users SET is_break_glass=true",
		"administrator":   "UPDATE users SET is_admin=true",
		"owner":           "UPDATE owner_emails SET actor_id=user_id",
	} {
		t.Run(name, func(t *testing.T) {
			db := queued(t)
			_, err := db.ExecContext(t.Context(), change)
			require.NoError(t, err)
			service := ownermail.New(unexpectedSender{t}, db, "https://app.example.org")
			require.NoError(t, service.Deliver(t.Context(), payload, false))
			checkReceipt(t, db, "skipped")
		})
	}
}

func TestOwnerEmailNeverRetriesOutsideProviderWindow(t *testing.T) {
	db := queued(t)
	_, err := db.ExecContext(t.Context(), "UPDATE owner_emails SET created_at=now()-interval '24 hours'")
	require.NoError(t, err)
	service := ownermail.New(unexpectedSender{t}, db, "https://app.example.org")
	require.NoError(t, service.Deliver(t.Context(), payload, false))
	checkReceipt(t, db, "failed")
}

func TestOwnerEmailConfigurationFailureSettlesOnLastAttempt(t *testing.T) {
	db := queued(t)
	service := ownermail.New(unexpectedSender{t}, db, "http://app.example.org")
	require.Error(t, service.Deliver(t.Context(), payload, false))
	checkReceipt(t, db, "queued")
	require.Error(t, service.Deliver(t.Context(), payload, true))
	checkReceipt(t, db, "failed")
}
