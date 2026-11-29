package botingress

import (
	"crypto/subtle"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

const (
	testSigningKey    = "nonce-signing-key-that-stays-private"
	testWebhookSecret = "webhook-secret-that-stays-private"
)

func openBotIngressTestDB(t *testing.T, url string) *bun.DB {
	t.Helper()
	return testdb.Open(t, url)
}

func newBotIngressServices(t *testing.T) (*Service, *Service, time.Time) {
	t.Helper()
	url := testdb.NewURL(t)
	firstDB := openBotIngressTestDB(t, url)
	secondDB := openBotIngressTestDB(t, url)
	// Nonces and events reference their creator and Workspace.
	for _, statement := range []string{
		`INSERT INTO users (id, email) VALUES ('user-1', 'user-1@example.test')`,
		`INSERT INTO workspaces (id, name) VALUES ('workspace-1', 'Workspace')`,
	} {
		_, err := firstDB.ExecContext(t.Context(), statement)
		require.NoError(t, err)
	}
	now := time.Date(2026, time.August, 20, 12, 0, 0, 0, time.UTC)
	first := New(firstDB, []byte(testSigningKey))
	second := New(secondDB, []byte(testSigningKey))
	first.SetNowForTest(func() time.Time { return now })
	second.SetNowForTest(func() time.Time { return now })
	return first, second, now
}

func issueTestNonce(t *testing.T, service *Service) IssuedNonce {
	t.Helper()
	issued, err := service.IssueNonce(t.Context(), IssueNonceInput{
		Provider: "telegram", WorkspaceID: "workspace-1", CreatedByUserID: "user-1",
	})
	require.NoError(t, err)
	require.NotEmpty(t, issued.Credential)
	return issued
}

type normalizeFunc func([]byte) (NormalizedEvent, error)

func (normalize normalizeFunc) Normalize(body []byte) (NormalizedEvent, error) {
	return normalize(body)
}

// acceptCredential delivers a signed connection request that carries the
// credential through the production ingress path with a distinct provider event
// identity.
func acceptCredential(t *testing.T, service *Service, credential, providerEventID string, occurredAt time.Time) (AcceptResult, error) {
	t.Helper()
	normalizer := normalizeFunc(func([]byte) (NormalizedEvent, error) {
		return NormalizedEvent{
			ProviderEventID: providerEventID, Kind: "connection.requested",
			WorkspaceID: "workspace-1", SubjectReference: "chat-42", OccurredAt: occurredAt,
			ConnectionCredential: credential,
		}, nil
	})
	return service.Accept(t.Context(), AcceptRequest{
		Provider: "telegram", Body: []byte(`{"update_id":"` + providerEventID + `"}`),
		Normalizer: normalizer,
		Verifier:   SecretHeaderVerifier{HeaderName: "X-Bot-Secret", Secret: testWebhookSecret},
		Headers:    http.Header{"X-Bot-Secret": []string{testWebhookSecret}},
	})
}

func TestAcceptRejectsExpiredReplayedAndForeignSignedConnectionCredentials(t *testing.T) {
	web, worker, now := newBotIngressServices(t)
	ctx := t.Context()

	// Control: a fresh credential is accepted exactly once through the real
	// ingress path, consuming it on the other database handle.
	issued := issueTestNonce(t, web)
	first, err := acceptCredential(t, worker, issued.Credential, "provider-connect-1", now)
	require.NoError(t, err)
	require.False(t, first.Duplicate)
	var consumed models.BotConnectionNonce
	require.NoError(t, web.db.NewSelect().Model(&consumed).Where("id = ?", issued.ID).Scan(ctx))
	require.Equal(t, "workspace-1", consumed.WorkspaceID)
	require.False(t, consumed.ConsumedAt.IsZero())

	// Replay: a different provider event carrying the consumed credential is
	// rejected and persists nothing, so event dedupe cannot mask the rejection.
	_, err = acceptCredential(t, web, issued.Credential, "provider-connect-2", now)
	require.ErrorIs(t, err, ErrNonceConsumed)
	replayed, err := web.db.NewSelect().Model((*models.BotIngressEvent)(nil)).
		Where("provider = ? AND provider_event_id = ?", "telegram", "provider-connect-2").Count(ctx)
	require.NoError(t, err)
	require.Zero(t, replayed)

	// Expiry: the same credential is rejected once its signed lifetime ends.
	expired := issueTestNonce(t, web)
	worker.SetNowForTest(func() time.Time { return now.Add(ConnectionNonceTTL + time.Second) })
	_, err = acceptCredential(t, worker, expired.Credential, "provider-connect-3", now.Add(ConnectionNonceTTL+time.Second))
	require.ErrorIs(t, err, ErrNonceExpired)

	// Foreign signing key: the credential is not authenticatable and neither the
	// error nor the stored row may echo signing or credential material.
	foreign := New(worker.db, []byte("different-private-key"))
	foreign.SetNowForTest(func() time.Time { return now })
	_, err = acceptCredential(t, foreign, expired.Credential, "provider-connect-4", now)
	require.ErrorIs(t, err, ErrInvalidNonce)
	require.NotContains(t, err.Error(), testSigningKey)
	require.NotContains(t, err.Error(), expired.Credential)

	require.Len(t, consumed.NonceHash, 64)
	require.NotContains(t, fmt.Sprintf("%+v", consumed), issued.Credential)
	require.NotContains(t, fmt.Sprintf("%+v", consumed), testSigningKey)
}

type bodyCheckingVerifier struct {
	expected string
}

func (verifier bodyCheckingVerifier) Verify(_ http.Header, body []byte) error {
	if subtle.ConstantTimeCompare(body, []byte(verifier.expected)) != 1 {
		return ErrInvalidSignature
	}
	return nil
}

func (verifier bodyCheckingVerifier) AuthenticatesBody() bool { return true }

func TestVerifierAuthenticatesBodyIsFailClosed(t *testing.T) {
	require.False(t, verifierAuthenticatesBody(nil))
	require.False(t, verifierAuthenticatesBody(SecretHeaderVerifier{}))
	require.False(t, verifierAuthenticatesBody(&SecretHeaderVerifier{}))
	require.True(t, verifierAuthenticatesBody(bodyCheckingVerifier{}))
}
