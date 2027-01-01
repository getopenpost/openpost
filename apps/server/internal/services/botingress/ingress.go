package botingress

import (
	"context"
	"crypto/subtle"
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

const (
	MaxEventBodyBytes             = 256 << 10
	maxRetainedProcessingAttempts = 8
)

type SignatureVerifier interface {
	// Verify authenticates an inbound webhook call. Implementations that
	// bind the raw request body (typically an HMAC over the bytes) should
	// also implement BodyVerifier so intake can report body authentication
	// honestly. Verifiers that only check a header must not implement it:
	// unknown verifiers are reported as not body-authenticated.
	Verify(headers http.Header, body []byte) error
}

// BodyVerifier is implemented by SignatureVerifiers that authenticate the
// raw request body, not just a header.
type BodyVerifier interface {
	SignatureVerifier
	AuthenticatesBody() bool
}

// SecretHeaderVerifier supports providers whose webhook authentication is an
// exact shared-secret header. Providers with signed bodies can implement
// SignatureVerifier directly.
type SecretHeaderVerifier struct {
	HeaderName string
	Secret     string
}

func (verifier SecretHeaderVerifier) Verify(headers http.Header, _ []byte) error {
	expected := []byte(strings.TrimSpace(verifier.Secret))
	provided := []byte(strings.TrimSpace(headers.Get(strings.TrimSpace(verifier.HeaderName))))
	if len(expected) == 0 || len(provided) != len(expected) || subtle.ConstantTimeCompare(provided, expected) != 1 {
		return ErrInvalidSignature
	}
	return nil
}

type EventNormalizer interface {
	Normalize(body []byte) (NormalizedEvent, error)
}

type NormalizedEvent struct {
	ProviderEventID      string
	Kind                 string
	WorkspaceID          string
	SocialAccountID      string
	SubjectReference     string
	ParentReference      string
	ActorReference       string
	ActorKind            string
	ContentProfile       string
	ContentText          string
	MetricsJSON          string
	OccurredAt           time.Time
	ConnectionCredential string
}

type AcceptRequest struct {
	Provider   string
	Headers    http.Header
	Body       []byte
	Verifier   SignatureVerifier
	Normalizer EventNormalizer
}

type AcceptResult struct {
	EventID   string `json:"event_id"`
	Duplicate bool   `json:"duplicate"`
	// BodyAuthenticated reports whether the verification performed for the
	// current request covered the raw request body. A shared-secret header
	// proves the sender holds the secret but says nothing about body
	// integrity. For duplicates it describes the current request, not the
	// original acceptance, so it must not promote trust in a stored event.
	BodyAuthenticated bool `json:"body_authenticated"`
}

// Accept ingests a verified non-connection webhook event. Connection
// credentials cannot be redeemed through Accept; callers must use
// RedeemConnection so botingress verifies the actor through the registered
// provider check before consuming the code.
func (s *Service) Accept(ctx context.Context, request AcceptRequest) (AcceptResult, error) {
	event, now, err := s.prepareNonConnectionEvent(request)
	if err != nil {
		return AcceptResult{}, err
	}
	return s.commitAcceptedEvent(ctx, request.Verifier, event, credentialClaims{}, now)
}

// RedeemConnection redeems a signed one-time connection credential in strict
// order: verify webhook signature and event shape, verify credential signature
// and expiry locally, confirm an unused code exists in the database, count the
// attempt for (provider, destination, sender), verify the sender through the
// registered provider administrator check, and only then atomically consume
// the code and enqueue processing.
func (s *Service) RedeemConnection(ctx context.Context, request AcceptRequest) (AcceptResult, error) {
	event, claims, now, err := s.prepareConnectionEvent(ctx, request)
	if err != nil {
		return AcceptResult{}, err
	}
	return s.commitAcceptedEvent(ctx, request.Verifier, event, claims, now)
}

func (s *Service) commitAcceptedEvent(
	ctx context.Context,
	verifier SignatureVerifier,
	event *models.BotIngressEvent,
	claims credentialClaims,
	now time.Time,
) (AcceptResult, error) {
	result, err := s.persistEvent(ctx, event, claims, now)
	if err == nil {
		result.BodyAuthenticated = verifierAuthenticatesBody(verifier)
		return result, nil
	}
	var safe *SafeError
	if errors.As(err, &safe) {
		return AcceptResult{}, safe
	}
	return AcceptResult{}, ErrIngressUnavailable
}

// verifierAuthenticatesBody reports whether verification covers the raw
// request body. It is fail-closed: only verifiers that explicitly opt in
// through BodyVerifier report true.
func verifierAuthenticatesBody(verifier SignatureVerifier) bool {
	if verifier == nil {
		return false
	}
	if bodyVerifier, ok := verifier.(BodyVerifier); ok {
		return bodyVerifier.AuthenticatesBody()
	}
	switch verifier.(type) {
	case SecretHeaderVerifier, *SecretHeaderVerifier:
		return false
	default:
		return false
	}
}

func (s *Service) decodeAndNormalizeRequest(request AcceptRequest) (string, NormalizedEvent, time.Time, error) {
	provider := normalizeProvider(request.Provider)
	if s.db == nil || !validProvider(provider) || request.Verifier == nil || request.Normalizer == nil {
		return "", NormalizedEvent{}, time.Time{}, ErrIngressUnavailable
	}
	if len(request.Body) == 0 {
		return "", NormalizedEvent{}, time.Time{}, ErrInvalidEvent
	}
	if len(request.Body) > MaxEventBodyBytes {
		return "", NormalizedEvent{}, time.Time{}, ErrEventTooLarge
	}
	if err := request.Verifier.Verify(request.Headers, request.Body); err != nil {
		return "", NormalizedEvent{}, time.Time{}, ErrInvalidSignature
	}
	normalized, err := request.Normalizer.Normalize(request.Body)
	if err != nil {
		return "", NormalizedEvent{}, time.Time{}, ErrInvalidEvent
	}
	normalized = normalizeEvent(normalized)
	now := s.now().UTC()
	if normalized.OccurredAt.IsZero() {
		normalized.OccurredAt = now
	}
	if !validNormalizedEvent(normalized) {
		return "", NormalizedEvent{}, time.Time{}, ErrInvalidEvent
	}
	return provider, normalized, now, nil
}

func (s *Service) prepareNonConnectionEvent(request AcceptRequest) (*models.BotIngressEvent, time.Time, error) {
	provider, normalized, now, err := s.decodeAndNormalizeRequest(request)
	if err != nil {
		return nil, time.Time{}, err
	}
	if normalized.ConnectionCredential != "" {
		return nil, time.Time{}, ErrAdminProofRequired
	}
	return buildIngressEvent(provider, normalized, credentialClaims{}, now), now, nil
}

//nolint:gocyclo // Local code check, DB lookup, per-sender rate limit, and registered provider check must stay ordered.
func (s *Service) prepareConnectionEvent(ctx context.Context, request AcceptRequest) (*models.BotIngressEvent, credentialClaims, time.Time, error) {
	provider, normalized, now, err := s.decodeAndNormalizeRequest(request)
	if err != nil {
		return nil, credentialClaims{}, time.Time{}, err
	}
	if normalized.ConnectionCredential == "" {
		return nil, credentialClaims{}, time.Time{}, ErrInvalidEvent
	}
	if !validReference(normalized.SubjectReference, 500, true) ||
		!validReference(normalized.ActorReference, 200, true) ||
		!validKind(normalized.ActorKind) {
		return nil, credentialClaims{}, time.Time{}, ErrNotDestinationAdmin
	}

	connProcessor := s.connectionProcessor(provider)
	if connProcessor == nil {
		return nil, credentialClaims{}, time.Time{}, ErrProcessorMissing
	}

	// 1. Check the code's signature and expiry locally (zero DB or provider calls).
	claims, err := s.connectionClaims(normalized.ConnectionCredential, provider, now)
	if err != nil {
		return nil, credentialClaims{}, time.Time{}, err
	}
	// 2. Confirm an unused, matching code exists in the database (zero provider calls).
	if err := s.checkUnusedNonce(ctx, claims, now, normalized.SubjectReference); err != nil {
		return nil, credentialClaims{}, time.Time{}, err
	}
	// 3. Count the attempt for (provider, destination, sender) before calling the provider.
	if err := s.recordConnectionAttempt(ctx, provider, normalized.SubjectReference, normalized.ActorReference, now); err != nil {
		return nil, credentialClaims{}, time.Time{}, err
	}
	// 4. Verify destination administrator authority with the registered provider.
	proof, err := s.verifyRegisteredAdmin(ctx, connProcessor, DestinationAdminCheckRequest{
		Provider:         provider,
		SubjectReference: normalized.SubjectReference,
		ParentReference:  normalized.ParentReference,
		ActorReference:   normalized.ActorReference,
		ActorKind:        normalized.ActorKind,
	})
	if err != nil {
		return nil, credentialClaims{}, time.Time{}, err
	}
	normalized.ActorReference = proof.ActorReference()
	normalized.ActorKind = proof.ActorKind()
	return buildIngressEvent(provider, normalized, claims, now), claims, now, nil
}

func buildIngressEvent(provider string, normalized NormalizedEvent, claims credentialClaims, now time.Time) *models.BotIngressEvent {
	event := &models.BotIngressEvent{
		ID: uuid.NewString(), Provider: provider, ProviderEventID: normalized.ProviderEventID,
		Kind: normalized.Kind, WorkspaceID: normalized.WorkspaceID,
		SocialAccountID: normalized.SocialAccountID, SubjectReference: normalized.SubjectReference,
		ParentReference: normalized.ParentReference, ActorReference: normalized.ActorReference,
		ActorKind: normalized.ActorKind, ContentProfile: normalized.ContentProfile,
		ContentText: normalized.ContentText, MetricsJSON: normalized.MetricsJSON, OccurredAt: normalized.OccurredAt,
		CreatedAt: now,
	}
	if !claimsEmpty(claims) {
		event.ConnectionNonceID = claims.ID
	}
	return event
}

func (s *Service) connectionClaims(credential, provider string, now time.Time) (credentialClaims, error) {
	if credential == "" {
		return credentialClaims{}, nil
	}
	claims, err := s.decodeCredential(credential, now)
	if err != nil {
		return credentialClaims{}, err
	}
	if claims.Provider != provider {
		return credentialClaims{}, ErrInvalidNonce
	}
	return claims, nil
}

func (s *Service) persistEvent(ctx context.Context, event *models.BotIngressEvent, claims credentialClaims, now time.Time) (AcceptResult, error) {
	var result AcceptResult
	err := s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		accepted, acceptErr := s.acceptOnce(txCtx, tx, event, claims, now)
		result = accepted
		return acceptErr
	})
	return result, err
}

func (s *Service) acceptOnce(ctx context.Context, tx bun.Tx, event *models.BotIngressEvent, claims credentialClaims, now time.Time) (AcceptResult, error) {
	insert, err := tx.NewInsert().Model(event).
		On("CONFLICT (provider, provider_event_id) DO NOTHING").Exec(ctx)
	if err != nil {
		return AcceptResult{}, err
	}
	rows, err := insert.RowsAffected()
	if err != nil {
		return AcceptResult{}, err
	}
	if rows == 0 {
		var existing models.BotIngressEvent
		if err := tx.NewSelect().Model(&existing).
			Where("provider = ? AND provider_event_id = ?", event.Provider, event.ProviderEventID).
			Scan(ctx); err != nil {
			return AcceptResult{}, err
		}
		return AcceptResult{EventID: existing.ID, Duplicate: true}, nil
	}

	if !claimsEmpty(claims) {
		nonce, err := s.consumeClaims(ctx, tx, claims, now, event.SubjectReference)
		if err != nil {
			return AcceptResult{}, err
		}
		if event.WorkspaceID != "" && event.WorkspaceID != nonce.WorkspaceID {
			return AcceptResult{}, ErrInvalidEvent
		}
		event.WorkspaceID = nonce.WorkspaceID
		if _, err := tx.NewUpdate().Model((*models.BotIngressEvent)(nil)).
			Set("workspace_id = ?", nonce.WorkspaceID).
			Where("id = ?", event.ID).Exec(ctx); err != nil {
			return AcceptResult{}, err
		}
	}

	payload, err := jobregistry.EncodeBotIngressPayload(jobregistry.BotIngressPayload{
		EventID: event.ID, WorkspaceID: event.WorkspaceID,
	})
	if err != nil {
		return AcceptResult{}, ErrInvalidEvent
	}
	if _, _, err := jobregistry.Enqueue(ctx, tx, jobregistry.Spec{Type: jobregistry.TypeBotIngress, Payload: payload, RunAt: now}); err != nil {
		if jobregistry.IsInvalidPayload(err) {
			return AcceptResult{}, ErrInvalidEvent
		}
		return AcceptResult{}, err
	}
	return AcceptResult{EventID: event.ID}, nil
}

func normalizeEvent(event NormalizedEvent) NormalizedEvent {
	event.ProviderEventID = strings.TrimSpace(event.ProviderEventID)
	event.Kind = strings.ToLower(strings.TrimSpace(event.Kind))
	event.WorkspaceID = strings.TrimSpace(event.WorkspaceID)
	event.SocialAccountID = strings.TrimSpace(event.SocialAccountID)
	event.SubjectReference = strings.TrimSpace(event.SubjectReference)
	event.ParentReference = strings.TrimSpace(event.ParentReference)
	event.ActorReference = strings.TrimSpace(event.ActorReference)
	event.ActorKind = strings.ToLower(strings.TrimSpace(event.ActorKind))
	event.ContentProfile = strings.TrimSpace(event.ContentProfile)
	event.ContentText = strings.TrimSpace(event.ContentText)
	event.MetricsJSON = strings.TrimSpace(event.MetricsJSON)
	if event.MetricsJSON == "" {
		event.MetricsJSON = "{}"
	}
	event.ConnectionCredential = strings.TrimSpace(event.ConnectionCredential)
	if !event.OccurredAt.IsZero() {
		event.OccurredAt = event.OccurredAt.UTC()
	}
	return event
}

func validNormalizedEvent(event NormalizedEvent) bool {
	return validReference(event.ProviderEventID, 200, true) && validKind(event.Kind) &&
		validReference(event.WorkspaceID, 200, false) && validReference(event.SocialAccountID, 200, false) &&
		validReference(event.SubjectReference, 500, false) && validReference(event.ParentReference, 500, false) &&
		validReference(event.ActorReference, 200, false) && (event.ActorKind == "" || validKind(event.ActorKind)) &&
		validReference(event.ContentProfile, 64, false) && validReference(event.ContentText, 10000, false) &&
		validReference(event.MetricsJSON, 2000, true)
}

func claimsEmpty(claims credentialClaims) bool { return claims.ID == "" }

type Processor interface {
	Process(context.Context, models.BotIngressEvent) error
}

// ConnectionProcessor pairs a provider's event processor with its destination
// administrator check so botingress itself runs the check and hands a sealed
// VerifiedDestinationAdmin proof to ProcessConnection.
type ConnectionProcessor interface {
	Processor
	DestinationAdminCheck
	ProcessConnection(context.Context, models.BotIngressEvent, VerifiedDestinationAdmin) error
}

type processorRegistry struct {
	mu    sync.RWMutex
	items map[string]Processor
}

func (s *Service) RegisterProcessor(provider string, processor Processor) error {
	provider = normalizeProvider(provider)
	if !validProvider(provider) || processor == nil {
		return ErrInvalidEvent
	}
	s.processors.mu.Lock()
	defer s.processors.mu.Unlock()
	s.processors.items[provider] = processor
	return nil
}

func (s *Service) processor(provider string) Processor {
	s.processors.mu.RLock()
	defer s.processors.mu.RUnlock()
	return s.processors.items[provider]
}

func (s *Service) connectionProcessor(provider string) ConnectionProcessor {
	p := s.processor(provider)
	if cp, ok := p.(ConnectionProcessor); ok {
		return cp
	}
	return nil
}

func (s *Service) HandleJob(ctx context.Context, jobType, payload string) error {
	if s.db == nil || jobType != jobregistry.TypeBotIngress {
		return ErrIngressUnavailable
	}
	decoded, err := jobregistry.DecodeBotIngressPayload(payload)
	if err != nil {
		return ErrProcessingFailed
	}
	var event models.BotIngressEvent
	if err := s.db.NewSelect().Model(&event).Where("id = ?", decoded.EventID).Scan(ctx); err != nil {
		return ErrProcessingFailed
	}
	if !event.ProcessedAt.IsZero() {
		return nil
	}

	var processErr error
	if event.ConnectionNonceID != "" {
		processErr = s.handleConnectionEvent(ctx, event)
	} else {
		processor := s.processor(event.Provider)
		if processor == nil {
			return s.recordProcessingFailure(ctx, event.ID, ErrProcessorMissing, false, false)
		}
		processErr = processor.Process(ctx, event)
	}
	if processErr != nil {
		return s.recordProcessingFailure(
			ctx, event.ID,
			safeProcessorError(processErr),
			isTerminalProcessorError(processErr),
			releasesNonceOnError(processErr),
		)
	}
	now := s.now().UTC()
	if _, err := s.db.NewUpdate().Model((*models.BotIngressEvent)(nil)).
		Set("processed_at = ?", now).Set("safe_error_code = ''").
		Set("content_text = ''").Set("content_profile = ''").Set("metrics_json = '{}'").
		Where("id = ? AND processed_at IS NULL", event.ID).Exec(ctx); err != nil {
		return ErrProcessingFailed
	}
	return nil
}

func (s *Service) handleConnectionEvent(ctx context.Context, event models.BotIngressEvent) error {
	connProcessor := s.connectionProcessor(event.Provider)
	if connProcessor == nil {
		return ErrProcessorMissing
	}
	proof, err := s.verifyRegisteredAdmin(ctx, connProcessor, DestinationAdminCheckRequest{
		Provider:         event.Provider,
		SubjectReference: event.SubjectReference,
		ParentReference:  event.ParentReference,
		ActorReference:   event.ActorReference,
		ActorKind:        event.ActorKind,
	})
	if err != nil {
		return err
	}
	return connProcessor.ProcessConnection(ctx, event, proof)
}

type safeCodedError interface {
	SafeCode() string
}

type terminalProcessorError interface {
	Terminal() bool
}

type nonceReleasingError interface {
	ReleasesNonce() bool
}

func isTerminalProcessorError(err error) bool {
	if errors.Is(err, ErrNotDestinationAdmin) || errors.Is(err, ErrAdminProofRequired) {
		return true
	}
	var terminal terminalProcessorError
	return errors.As(err, &terminal) && terminal.Terminal()
}

func releasesNonceOnError(err error) bool {
	if errors.Is(err, ErrNotDestinationAdmin) {
		return true
	}
	var releasing nonceReleasingError
	return errors.As(err, &releasing) && releasing.ReleasesNonce()
}

func safeProcessorError(err error) *SafeError {
	var safe *SafeError
	if errors.As(err, &safe) {
		return safe
	}
	var coded safeCodedError
	if errors.As(err, &coded) {
		code := strings.TrimSpace(coded.SafeCode())
		if validSafeCode(code) && code != "" {
			return &SafeError{code: ErrorCode(code)}
		}
	}
	return ErrProcessingFailed
}

func (s *Service) recordProcessingFailure(ctx context.Context, eventID string, safe *SafeError, terminal, releaseNonce bool) error {
	now := s.now().UTC()
	if terminal && releaseNonce {
		// One atomic statement fenced by the event that claimed the nonce:
		// seal the refused event and release its code only if it still owns it.
		if _, err := s.db.NewRaw(`WITH sealed AS (
	UPDATE bot_ingress_events
	SET safe_error_code = ?,
		processing_attempts = processing_attempts + 1,
		processed_at = ?,
		content_text = '',
		content_profile = '',
		metrics_json = '{}'
	WHERE id = ? AND processed_at IS NULL
	RETURNING connection_nonce_id, created_at
)
UPDATE bot_connection_nonces AS n
SET consumed_at = NULL
FROM sealed
WHERE n.id = sealed.connection_nonce_id
  AND n.consumed_at = sealed.created_at`, safe.Code(), now, eventID).Exec(ctx); err != nil {
			return ErrProcessingFailed
		}
		return safe
	}
	update := s.db.NewUpdate().Model((*models.BotIngressEvent)(nil)).
		Set("safe_error_code = ?", safe.Code()).
		Set("processing_attempts = processing_attempts + 1").
		Where("id = ?", eventID)
	if terminal {
		// Terminal non-recoverable refusals seal the event so retries cannot
		// replay a rejected attempt after chat ownership or disconnects change.
		update = update.Set("processed_at = ?", now).
			Set("content_text = ''").Set("content_profile = ''").Set("metrics_json = '{}'")
	}
	if _, err := update.Exec(ctx); err != nil {
		return ErrProcessingFailed
	}
	if terminal {
		return safe
	}
	var attempts int
	if err := s.db.NewSelect().Model((*models.BotIngressEvent)(nil)).Column("processing_attempts").Where("id = ?", eventID).Scan(ctx, &attempts); err != nil {
		return ErrProcessingFailed
	}
	if attempts >= maxRetainedProcessingAttempts {
		if _, err := s.db.NewUpdate().Model((*models.BotIngressEvent)(nil)).
			Set("content_text = ''").Set("content_profile = ''").Set("metrics_json = '{}'").Where("id = ?", eventID).Exec(ctx); err != nil {
			return ErrProcessingFailed
		}
	}
	return safe
}
