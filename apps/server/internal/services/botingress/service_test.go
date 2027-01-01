package botingress

import (
	"context"
	"crypto/subtle"
	"fmt"
	"net/http"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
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

type stubConnectionProcessor struct {
	mu           sync.Mutex
	verifyFn     func(context.Context, DestinationAdminCheckRequest) (DestinationAdminCheckResult, error)
	processFn    func(context.Context, models.BotIngressEvent, VerifiedDestinationAdmin) error
	verifyCalls  int
	processCalls int
	lastProof    VerifiedDestinationAdmin
}

func (p *stubConnectionProcessor) Process(context.Context, models.BotIngressEvent) error { return nil }

func (p *stubConnectionProcessor) VerifyDestinationAdmin(ctx context.Context, req DestinationAdminCheckRequest) (DestinationAdminCheckResult, error) {
	p.mu.Lock()
	p.verifyCalls++
	fn := p.verifyFn
	p.mu.Unlock()
	if fn != nil {
		return fn(ctx, req)
	}
	return DestinationAdminCheckResult{
		Authorized: true, SubjectReference: req.SubjectReference, ActorReference: req.ActorReference, ActorKind: req.ActorKind,
	}, nil
}

func (p *stubConnectionProcessor) ProcessConnection(ctx context.Context, event models.BotIngressEvent, admin VerifiedDestinationAdmin) error {
	p.mu.Lock()
	p.processCalls++
	p.lastProof = admin
	fn := p.processFn
	p.mu.Unlock()
	if fn != nil {
		return fn(ctx, event, admin)
	}
	return nil
}

type plainProcessor struct{}

func (plainProcessor) Process(context.Context, models.BotIngressEvent) error { return nil }

type recoverableTestError struct{ code string }

func (e recoverableTestError) Error() string       { return e.code }
func (e recoverableTestError) SafeCode() string    { return e.code }
func (e recoverableTestError) Terminal() bool      { return true }
func (e recoverableTestError) ReleasesNonce() bool { return true }

type transientTestError struct{ code string }

func (e transientTestError) Error() string    { return e.code }
func (e transientTestError) SafeCode() string { return e.code }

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
	require.NoError(t, first.RegisterProcessor("telegram", &stubConnectionProcessor{}))
	require.NoError(t, second.RegisterProcessor("telegram", &stubConnectionProcessor{}))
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

func testConnectionEvent(credential, providerEventID, actorID string, occurredAt time.Time) NormalizedEvent {
	return NormalizedEvent{
		ProviderEventID: providerEventID, Kind: "connection.requested",
		WorkspaceID: "workspace-1", SubjectReference: "chat-42",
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

func TestAcceptRejectsExpiredReplayedAndForeignSignedConnectionCredentials(t *testing.T) {
	web, worker, now := newBotIngressServices(t)
	ctx := t.Context()

	// Control: a fresh credential is redeemed once through the registered
	// ConnectionProcessor, consuming it on the other database handle.
	issued := issueTestNonce(t, web)
	first, err := worker.RedeemConnection(ctx, testAcceptRequest(testConnectionEvent(issued.Credential, "provider-connect-1", "tg-admin-7", now)))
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
	_, err = web.RedeemConnection(ctx, testAcceptRequest(testConnectionEvent(issued.Credential, "provider-connect-2", "tg-admin-7", now)))
	require.ErrorIs(t, err, ErrNonceConsumed)
	replayed, err := web.db.NewSelect().Model((*models.BotIngressEvent)(nil)).
		Where("provider = ? AND provider_event_id = ?", "telegram", "provider-connect-2").Count(ctx)
	require.NoError(t, err)
	require.Zero(t, replayed)

	// Expiry: the same credential is rejected once its signed lifetime ends.
	expired := issueTestNonce(t, web)
	worker.SetNowForTest(func() time.Time { return now.Add(ConnectionNonceTTL + time.Second) })
	_, err = worker.RedeemConnection(ctx, testAcceptRequest(testConnectionEvent(expired.Credential, "provider-connect-3", "tg-admin-7", now.Add(ConnectionNonceTTL+time.Second))))
	require.ErrorIs(t, err, ErrNonceExpired)

	// Foreign signing key: the credential is not authenticatable and neither the
	// error nor the stored row may echo signing or credential material.
	foreign := New(worker.db, []byte("different-private-key"))
	foreign.SetNowForTest(func() time.Time { return now })
	require.NoError(t, foreign.RegisterProcessor("telegram", &stubConnectionProcessor{}))
	_, err = foreign.RedeemConnection(ctx, testAcceptRequest(testConnectionEvent(expired.Credential, "provider-connect-4", "tg-admin-7", now)))
	require.ErrorIs(t, err, ErrInvalidNonce)
	require.NotContains(t, err.Error(), testSigningKey)
	require.NotContains(t, err.Error(), expired.Credential)

	require.Len(t, consumed.NonceHash, 64)
	require.NotContains(t, fmt.Sprintf("%+v", consumed), issued.Credential)
	require.NotContains(t, fmt.Sprintf("%+v", consumed), testSigningKey)
}

func TestConnectionRedemptionRequiresRegisteredProviderAndSealedProof(t *testing.T) {
	web, worker, now := newBotIngressServices(t)
	ctx := t.Context()
	issued := issueTestNonce(t, web)

	// Accept refuses any event that carries a connection credential.
	event := testConnectionEvent(issued.Credential, "evt-accept", "tg-member-1", now)
	_, err := worker.Accept(ctx, testAcceptRequest(event))
	require.ErrorIs(t, err, ErrAdminProofRequired)

	// A provider with no ConnectionProcessor registered cannot redeem codes.
	require.NoError(t, worker.RegisterProcessor("telegram", plainProcessor{}))
	_, err = worker.RedeemConnection(ctx, testAcceptRequest(event))
	require.ErrorIs(t, err, ErrProcessorMissing)

	// A registered ConnectionProcessor denying admin authorization leaves the nonce unconsumed.
	stub := &stubConnectionProcessor{
		verifyFn: func(_ context.Context, req DestinationAdminCheckRequest) (DestinationAdminCheckResult, error) {
			return DestinationAdminCheckResult{
				Authorized:       req.ActorReference == "tg-admin-7",
				SubjectReference: req.SubjectReference, ActorReference: req.ActorReference, ActorKind: req.ActorKind,
				Detail: "verified-chat-meta",
			}, nil
		},
	}
	require.NoError(t, worker.RegisterProcessor("telegram", stub))

	_, err = worker.RedeemConnection(ctx, testAcceptRequest(event))
	require.ErrorIs(t, err, ErrNotDestinationAdmin)
	var nonce models.BotConnectionNonce
	require.NoError(t, web.db.NewSelect().Model(&nonce).Where("id = ?", issued.ID).Scan(ctx))
	require.True(t, nonce.ConsumedAt.IsZero(), "refused redemption must leave the nonce usable")

	// Control: verified admin redeems and HandleJob verifies again before handing the sealed proof to ProcessConnection.
	adminEvent := testConnectionEvent(issued.Credential, "evt-valid", "tg-admin-7", now)
	accepted, err := worker.RedeemConnection(ctx, testAcceptRequest(adminEvent))
	require.NoError(t, err)

	payload, err := jobregistry.EncodeBotIngressPayload(jobregistry.BotIngressPayload{EventID: accepted.EventID, WorkspaceID: "workspace-1"})
	require.NoError(t, err)
	require.NoError(t, worker.HandleJob(ctx, jobregistry.TypeBotIngress, payload))

	require.Equal(t, 3, stub.verifyCalls) // 1 denied + 1 intake + 1 job re-check
	require.Equal(t, 1, stub.processCalls)
	require.True(t, stub.lastProof.Valid())
	require.Equal(t, "tg-admin-7", stub.lastProof.ActorReference())
	require.Equal(t, "verified-chat-meta", stub.lastProof.Detail())
}

func TestWrongOrUsedCodeCostsNoProviderCallAndRateLimitIsPerSender(t *testing.T) {
	web, worker, now := newBotIngressServices(t)
	ctx := t.Context()

	stub := &stubConnectionProcessor{
		verifyFn: func(_ context.Context, req DestinationAdminCheckRequest) (DestinationAdminCheckResult, error) {
			return DestinationAdminCheckResult{
				Authorized:       req.ActorReference == "tg-admin-7",
				SubjectReference: req.SubjectReference, ActorReference: req.ActorReference, ActorKind: req.ActorKind,
			}, nil
		},
	}
	require.NoError(t, worker.RegisterProcessor("telegram", stub))

	// Bad signature and unknown/used code must make zero provider calls.
	_, err := worker.RedeemConnection(ctx, testAcceptRequest(testConnectionEvent("opbn1.bad.sig", "evt-bad", "tg-member-1", now)))
	require.ErrorIs(t, err, ErrInvalidNonce)
	require.Zero(t, stub.verifyCalls)

	issued := issueTestNonce(t, web)
	// A member uses up their own attempts.
	for i := range ConnectionAttemptLimit {
		_, err = worker.RedeemConnection(ctx, testAcceptRequest(testConnectionEvent(issued.Credential, fmt.Sprintf("evt-m-%d", i), "tg-member-1", now)))
		require.ErrorIs(t, err, ErrNotDestinationAdmin)
	}
	require.Equal(t, 10, stub.verifyCalls)

	// Their next attempt is refused before it reaches the provider.
	_, err = worker.RedeemConnection(ctx, testAcceptRequest(testConnectionEvent(issued.Credential, "evt-m-blocked", "tg-member-1", now)))
	require.ErrorIs(t, err, ErrTooManyAttempts)
	require.Equal(t, 10, stub.verifyCalls)

	// Another sender (admin) in the same chat is NOT blocked by the member's failures.
	_, err = worker.RedeemConnection(ctx, testAcceptRequest(testConnectionEvent(issued.Credential, "evt-admin", "tg-admin-7", now)))
	require.NoError(t, err)
	require.Equal(t, 11, stub.verifyCalls)

	// Now the code is used: another attempt with the used code costs zero provider calls.
	_, err = worker.RedeemConnection(ctx, testAcceptRequest(testConnectionEvent(issued.Credential, "evt-used", "tg-admin-7", now)))
	require.ErrorIs(t, err, ErrNonceConsumed)
	require.Equal(t, 11, stub.verifyCalls)
}

func TestAnAttemptThatCannotBeCountedIsTriedAgainLater(t *testing.T) {
	web, worker, now := newBotIngressServices(t)
	stub := &stubConnectionProcessor{}
	require.NoError(t, worker.RegisterProcessor("telegram", stub))
	issued := issueTestNonce(t, web)
	_, err := web.db.Exec("DROP TABLE auth_rate_limits")
	require.NoError(t, err)

	_, err = worker.RedeemConnection(t.Context(), testAcceptRequest(testConnectionEvent(issued.Credential, "evt-1", "tg-admin-7", now)))
	require.ErrorIs(t, err, ErrIngressUnavailable)
	require.Zero(t, stub.verifyCalls)
}

func TestRecoverableRefusalReleasesNonceWhileTransientKeepsItReserved(t *testing.T) {
	web, worker, now := newBotIngressServices(t)
	ctx := t.Context()

	var failErr error = transientTestError{code: "provider_unavailable"}
	stub := &stubConnectionProcessor{
		processFn: func(context.Context, models.BotIngressEvent, VerifiedDestinationAdmin) error {
			return failErr
		},
	}
	require.NoError(t, worker.RegisterProcessor("telegram", stub))

	issued := issueTestNonce(t, web)
	accepted, err := worker.RedeemConnection(ctx, testAcceptRequest(testConnectionEvent(issued.Credential, "evt-1", "tg-admin-7", now)))
	require.NoError(t, err)
	payload, err := jobregistry.EncodeBotIngressPayload(jobregistry.BotIngressPayload{EventID: accepted.EventID, WorkspaceID: "workspace-1"})
	require.NoError(t, err)

	// Transient provider failure keeps the code reserved for the retry.
	require.Error(t, worker.HandleJob(ctx, jobregistry.TypeBotIngress, payload))
	var nonce models.BotConnectionNonce
	require.NoError(t, web.db.NewSelect().Model(&nonce).Where("id = ?", issued.ID).Scan(ctx))
	require.False(t, nonce.ConsumedAt.IsZero(), "transient error must keep the nonce reserved")

	// Recoverable refusal releases the code back and seals the refused event.
	failErr = recoverableTestError{code: "bot_missing"}
	require.Error(t, worker.HandleJob(ctx, jobregistry.TypeBotIngress, payload))
	require.NoError(t, web.db.NewSelect().Model(&nonce).Where("id = ?", issued.ID).Scan(ctx))
	require.True(t, nonce.ConsumedAt.IsZero(), "recoverable refusal must release the nonce")

	// After the issue is fixed, the same code succeeds on a new event.
	failErr = nil
	retryAccepted, err := worker.RedeemConnection(ctx, testAcceptRequest(testConnectionEvent(issued.Credential, "evt-2", "tg-admin-7", now)))
	require.NoError(t, err)
	retryPayload, err := jobregistry.EncodeBotIngressPayload(jobregistry.BotIngressPayload{EventID: retryAccepted.EventID, WorkspaceID: "workspace-1"})
	require.NoError(t, err)
	require.NoError(t, worker.HandleJob(ctx, jobregistry.TypeBotIngress, retryPayload))

	require.NoError(t, web.db.NewSelect().Model(&nonce).Where("id = ?", issued.ID).Scan(ctx))
	require.False(t, nonce.ConsumedAt.IsZero())
}

func TestSimultaneousRedemptionsProduceExactlyOneClaim(t *testing.T) {
	web, worker, now := newBotIngressServices(t)
	ctx := t.Context()
	issued := issueTestNonce(t, web)

	const callers = 4
	start := make(chan struct{})
	var succeeded atomic.Int32
	var consumed atomic.Int32
	var wg sync.WaitGroup
	for i := range callers {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			<-start
			_, err := worker.RedeemConnection(ctx, testAcceptRequest(testConnectionEvent(
				issued.Credential, fmt.Sprintf("evt-race-%d", idx), fmt.Sprintf("tg-admin-%d", idx), now,
			)))
			switch err {
			case nil:
				succeeded.Add(1)
			case ErrNonceConsumed:
				consumed.Add(1)
			}
		}(i)
	}
	close(start)
	wg.Wait()

	require.Equal(t, int32(1), succeeded.Load(), "simultaneous redemptions must yield exactly one winner")
	require.Equal(t, int32(callers-1), consumed.Load(), "losers must see ErrNonceConsumed")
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
