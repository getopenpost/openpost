package botingress

import (
	"context"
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

type adminCheckFunc func(context.Context, DestinationAdminCheckRequest) (DestinationAdminCheckResult, error)

func (fn adminCheckFunc) VerifyDestinationAdmin(ctx context.Context, req DestinationAdminCheckRequest) (DestinationAdminCheckResult, error) {
	return fn(ctx, req)
}

func testConnectionEvent(credential, providerEventID, chatID, actorID string, occurredAt time.Time) NormalizedEvent {
	return NormalizedEvent{
		ProviderEventID: providerEventID, Kind: "connection.requested",
		WorkspaceID: "workspace-1", SubjectReference: chatID,
		ActorReference: actorID, ActorKind: "user",
		OccurredAt: occurredAt, ConnectionCredential: credential,
	}
}

func testAcceptRequest(event NormalizedEvent) AcceptRequest {
	return AcceptRequest{
		Provider: "telegram", Body: []byte(`{"update_id":"` + event.ProviderEventID + `"}`),
		Normalizer: normalizeFunc(func([]byte) (NormalizedEvent, error) { return event, nil }),
		Verifier:   SecretHeaderVerifier{HeaderName: "X-Bot-Secret", Secret: testWebhookSecret},
		Headers:    http.Header{"X-Bot-Secret": []string{testWebhookSecret}},
	}
}

func redeemVerifiedCredential(t *testing.T, service *Service, credential, providerEventID string, occurredAt time.Time) (AcceptResult, error) {
	t.Helper()
	event := testConnectionEvent(credential, providerEventID, "chat-42", "tg-admin-7", occurredAt)
	proof, err := service.VerifyDestinationAdmin(t.Context(), "telegram", event, adminCheckFunc(func(_ context.Context, req DestinationAdminCheckRequest) (DestinationAdminCheckResult, error) {
		return DestinationAdminCheckResult{
			Authorized: true, SubjectReference: req.SubjectReference, ActorReference: req.ActorReference, ActorKind: req.ActorKind,
		}, nil
	}))
	if err != nil {
		return AcceptResult{}, err
	}
	return service.RedeemConnection(t.Context(), testAcceptRequest(event), proof)
}

func TestAcceptRejectsExpiredReplayedAndForeignSignedConnectionCredentials(t *testing.T) {
	web, worker, now := newBotIngressServices(t)
	ctx := t.Context()

	// Control: a fresh credential is redeemed exactly once with verified admin
	// proof, consuming it on the other database handle and storing the actor.
	issued := issueTestNonce(t, web)
	first, err := redeemVerifiedCredential(t, worker, issued.Credential, "provider-connect-1", now)
	require.NoError(t, err)
	require.False(t, first.Duplicate)
	var consumed models.BotConnectionNonce
	require.NoError(t, web.db.NewSelect().Model(&consumed).Where("id = ?", issued.ID).Scan(ctx))
	require.Equal(t, "workspace-1", consumed.WorkspaceID)
	require.False(t, consumed.ConsumedAt.IsZero())
	var storedEvent models.BotIngressEvent
	require.NoError(t, web.db.NewSelect().Model(&storedEvent).Where("id = ?", first.EventID).Scan(ctx))
	require.Equal(t, "tg-admin-7", storedEvent.ActorReference)
	require.Equal(t, "user", storedEvent.ActorKind)

	// Replay: a different provider event carrying the consumed credential is
	// rejected and persists nothing, so event dedupe cannot mask the rejection.
	_, err = redeemVerifiedCredential(t, web, issued.Credential, "provider-connect-2", now)
	require.ErrorIs(t, err, ErrNonceConsumed)
	replayed, err := web.db.NewSelect().Model((*models.BotIngressEvent)(nil)).
		Where("provider = ? AND provider_event_id = ?", "telegram", "provider-connect-2").Count(ctx)
	require.NoError(t, err)
	require.Zero(t, replayed)

	// Expiry: the same credential is rejected once its signed lifetime ends.
	expired := issueTestNonce(t, web)
	worker.SetNowForTest(func() time.Time { return now.Add(ConnectionNonceTTL + time.Second) })
	_, err = redeemVerifiedCredential(t, worker, expired.Credential, "provider-connect-3", now.Add(ConnectionNonceTTL+time.Second))
	require.ErrorIs(t, err, ErrNonceExpired)

	// Foreign signing key: the credential is not authenticatable and neither the
	// error nor the stored row may echo signing or credential material.
	foreign := New(worker.db, []byte("different-private-key"))
	foreign.SetNowForTest(func() time.Time { return now })
	_, err = redeemVerifiedCredential(t, foreign, expired.Credential, "provider-connect-4", now)
	require.ErrorIs(t, err, ErrInvalidNonce)
	require.NotContains(t, err.Error(), testSigningKey)
	require.NotContains(t, err.Error(), expired.Credential)

	require.Len(t, consumed.NonceHash, 64)
	require.NotContains(t, fmt.Sprintf("%+v", consumed), issued.Credential)
	require.NotContains(t, fmt.Sprintf("%+v", consumed), testSigningKey)
}

func TestConnectionCredentialCannotBeRedeemedWithoutVerifiedDestinationAdmin(t *testing.T) {
	web, worker, now := newBotIngressServices(t)
	ctx := t.Context()
	issued := issueTestNonce(t, web)

	// Accept refuses any event that carries a connection credential.
	event := testConnectionEvent(issued.Credential, "evt-accept", "chat-42", "tg-member-1", now)
	_, err := worker.Accept(ctx, testAcceptRequest(event))
	require.ErrorIs(t, err, ErrAdminProofRequired)

	// RedeemConnection refuses a zero-value (unsealed) VerifiedDestinationAdmin.
	_, err = worker.RedeemConnection(ctx, testAcceptRequest(event), VerifiedDestinationAdmin{})
	require.ErrorIs(t, err, ErrAdminProofRequired)

	// RedeemConnection refuses a proof verified for a different chat or event.
	otherEvent := testConnectionEvent(issued.Credential, "evt-other", "chat-99", "tg-admin-7", now)
	otherProof, err := worker.VerifyDestinationAdmin(ctx, "telegram", otherEvent, adminCheckFunc(func(_ context.Context, req DestinationAdminCheckRequest) (DestinationAdminCheckResult, error) {
		return DestinationAdminCheckResult{
			Authorized: true, SubjectReference: req.SubjectReference, ActorReference: req.ActorReference, ActorKind: req.ActorKind,
		}, nil
	}))
	require.NoError(t, err)
	_, err = worker.RedeemConnection(ctx, testAcceptRequest(event), otherProof)
	require.ErrorIs(t, err, ErrAdminProofRequired)

	// Failed admin verification returns ErrNotDestinationAdmin and leaves the nonce unconsumed.
	_, err = worker.VerifyDestinationAdmin(ctx, "telegram", event, adminCheckFunc(func(_ context.Context, req DestinationAdminCheckRequest) (DestinationAdminCheckResult, error) {
		return DestinationAdminCheckResult{Authorized: false, SubjectReference: req.SubjectReference, ActorReference: req.ActorReference, ActorKind: req.ActorKind}, nil
	}))
	require.ErrorIs(t, err, ErrNotDestinationAdmin)

	var nonce models.BotConnectionNonce
	require.NoError(t, web.db.NewSelect().Model(&nonce).Where("id = ?", issued.ID).Scan(ctx))
	require.True(t, nonce.ConsumedAt.IsZero(), "refused redemption attempts must leave the nonce usable")

	// Control: a real verified admin for the matching chat and event succeeds.
	validEvent := testConnectionEvent(issued.Credential, "evt-valid", "chat-42", "tg-admin-7", now)
	validProof, err := worker.VerifyDestinationAdmin(ctx, "telegram", validEvent, adminCheckFunc(func(_ context.Context, req DestinationAdminCheckRequest) (DestinationAdminCheckResult, error) {
		return DestinationAdminCheckResult{
			Authorized: true, SubjectReference: req.SubjectReference, ActorReference: req.ActorReference, ActorKind: req.ActorKind,
		}, nil
	}))
	require.NoError(t, err)
	_, err = worker.RedeemConnection(ctx, testAcceptRequest(validEvent), validProof)
	require.NoError(t, err)
}

func TestPerDestinationConnectionAttemptLimitStopsProbing(t *testing.T) {
	web, worker, now := newBotIngressServices(t)
	ctx := t.Context()
	worker.SetConnectionAttemptLimitForTest(3, 15*time.Minute)

	providerCalls := 0
	deny := adminCheckFunc(func(_ context.Context, req DestinationAdminCheckRequest) (DestinationAdminCheckResult, error) {
		providerCalls++
		return DestinationAdminCheckResult{Authorized: false, SubjectReference: req.SubjectReference, ActorReference: req.ActorReference, ActorKind: req.ActorKind}, nil
	})
	for i := range 3 {
		event := testConnectionEvent("opbn1.bad.sig", fmt.Sprintf("evt-%d", i), "chat-probe", "tg-member-1", now)
		_, err := worker.VerifyDestinationAdmin(ctx, "telegram", event, deny)
		require.ErrorIs(t, err, ErrNotDestinationAdmin)
	}
	require.Equal(t, 3, providerCalls)

	// Fourth attempt in the same window is blocked before calling the provider.
	blockedEvent := testConnectionEvent("opbn1.bad.sig", "evt-blocked", "chat-probe", "tg-admin-7", now)
	_, err := worker.VerifyDestinationAdmin(ctx, "telegram", blockedEvent, deny)
	require.ErrorIs(t, err, ErrTooManyAttempts)
	require.Equal(t, 3, providerCalls)

	// Once the window expires, legitimate redemption works again.
	issued := issueTestNonce(t, web)
	later := now.Add(16 * time.Minute)
	worker.SetNowForTest(func() time.Time { return later })
	resumedEvent := testConnectionEvent(issued.Credential, "evt-resumed", "chat-probe", "tg-admin-7", later)
	proof, err := worker.VerifyDestinationAdmin(ctx, "telegram", resumedEvent, adminCheckFunc(func(_ context.Context, req DestinationAdminCheckRequest) (DestinationAdminCheckResult, error) {
		return DestinationAdminCheckResult{Authorized: true, SubjectReference: req.SubjectReference, ActorReference: req.ActorReference, ActorKind: req.ActorKind}, nil
	}))
	require.NoError(t, err)
	_, err = worker.RedeemConnection(ctx, testAcceptRequest(resumedEvent), proof)
	require.ErrorIs(t, err, ErrNonceExpired) // issued at `now`, expired by `later`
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
