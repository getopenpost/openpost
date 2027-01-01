package botingress

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"strings"
	"time"
)

const (
	DefaultConnectionAttemptLimit  = 10
	DefaultConnectionAttemptWindow = 15 * time.Minute
	adminProofMaxAge               = 2 * time.Minute
)

// DestinationAdminCheck is implemented by a bot provider to verify directly
// with the provider API that the acting person administers the destination
// before a connection code can be redeemed or finalized.
type DestinationAdminCheck interface {
	VerifyDestinationAdmin(ctx context.Context, req DestinationAdminCheckRequest) (DestinationAdminCheckResult, error)
}

type DestinationAdminCheckRequest struct {
	Provider         string
	ProviderEventID  string
	SubjectReference string
	ParentReference  string
	ActorReference   string
	ActorKind        string
}

type DestinationAdminCheckResult struct {
	Authorized       bool
	SubjectReference string
	ActorReference   string
	ActorKind        string
}

// VerifiedDestinationAdmin proves that a provider check confirmed the acting
// person administers a specific destination. Every field is unexported so no
// caller outside botingress can assemble a valid proof without running a
// DestinationAdminCheck through VerifyDestinationAdmin.
type VerifiedDestinationAdmin struct {
	provider         string
	providerEventID  string
	subjectReference string
	actorReference   string
	actorKind        string
	verifiedAt       time.Time
	sealed           bool
}

func (v VerifiedDestinationAdmin) Valid() bool {
	return v.sealed &&
		validProvider(v.provider) &&
		validReference(v.subjectReference, 500, true) &&
		validReference(v.actorReference, 200, true) &&
		validKind(v.actorKind) &&
		!v.verifiedAt.IsZero()
}

func (v VerifiedDestinationAdmin) Provider() string         { return v.provider }
func (v VerifiedDestinationAdmin) ProviderEventID() string  { return v.providerEventID }
func (v VerifiedDestinationAdmin) SubjectReference() string { return v.subjectReference }
func (v VerifiedDestinationAdmin) ActorReference() string   { return v.actorReference }
func (v VerifiedDestinationAdmin) ActorKind() string        { return v.actorKind }
func (v VerifiedDestinationAdmin) VerifiedAt() time.Time    { return v.verifiedAt }

// VerifyDestinationAdmin runs a provider's live administrator check and seals
// the result into a VerifiedDestinationAdmin proof.
func VerifyDestinationAdmin(
	ctx context.Context,
	req DestinationAdminCheckRequest,
	check DestinationAdminCheck,
) (VerifiedDestinationAdmin, error) {
	return verifyDestinationAdminAt(ctx, req, check, time.Now().UTC())
}

// VerifyDestinationAdmin enforces the per-destination attempt limit before
// running the provider's administrator check, recording failed authorization
// attempts so a chat cannot probe connection codes or flood provider checks.
func (s *Service) VerifyDestinationAdmin(
	ctx context.Context,
	provider string,
	event NormalizedEvent,
	check DestinationAdminCheck,
) (VerifiedDestinationAdmin, error) {
	if s == nil || s.db == nil {
		return VerifiedDestinationAdmin{}, ErrIngressUnavailable
	}
	provider = normalizeProvider(provider)
	event = normalizeEvent(event)
	now := s.now().UTC()
	if !validProvider(provider) || !validReference(event.SubjectReference, 500, true) {
		return VerifiedDestinationAdmin{}, ErrInvalidEvent
	}
	blocked, err := s.connectionAttemptsBlocked(ctx, provider, event.SubjectReference, now)
	if err != nil {
		return VerifiedDestinationAdmin{}, ErrIngressUnavailable
	}
	if blocked {
		return VerifiedDestinationAdmin{}, ErrTooManyAttempts
	}

	req := DestinationAdminCheckRequest{
		Provider:         provider,
		ProviderEventID:  event.ProviderEventID,
		SubjectReference: event.SubjectReference,
		ParentReference:  event.ParentReference,
		ActorReference:   event.ActorReference,
		ActorKind:        event.ActorKind,
	}
	proof, err := verifyDestinationAdminAt(ctx, req, check, now)
	if err != nil {
		if isAdminAuthorizationFailure(err) {
			_ = s.recordConnectionAttempt(ctx, provider, event.SubjectReference, now)
		}
		return VerifiedDestinationAdmin{}, err
	}
	return proof, nil
}

func verifyDestinationAdminAt(
	ctx context.Context,
	req DestinationAdminCheckRequest,
	check DestinationAdminCheck,
	now time.Time,
) (VerifiedDestinationAdmin, error) {
	if check == nil {
		return VerifiedDestinationAdmin{}, ErrAdminProofRequired
	}
	req.Provider = normalizeProvider(req.Provider)
	req.ProviderEventID = strings.TrimSpace(req.ProviderEventID)
	req.SubjectReference = strings.TrimSpace(req.SubjectReference)
	req.ParentReference = strings.TrimSpace(req.ParentReference)
	req.ActorReference = strings.TrimSpace(req.ActorReference)
	req.ActorKind = strings.ToLower(strings.TrimSpace(req.ActorKind))
	if !validProvider(req.Provider) ||
		!validReference(req.ProviderEventID, 200, false) ||
		!validReference(req.SubjectReference, 500, true) ||
		!validReference(req.ParentReference, 500, false) {
		return VerifiedDestinationAdmin{}, ErrInvalidEvent
	}
	if !validReference(req.ActorReference, 200, true) || !validKind(req.ActorKind) {
		return VerifiedDestinationAdmin{}, ErrNotDestinationAdmin
	}

	result, err := check.VerifyDestinationAdmin(ctx, req)
	if err != nil {
		return VerifiedDestinationAdmin{}, err
	}
	subject := strings.TrimSpace(result.SubjectReference)
	actor := strings.TrimSpace(result.ActorReference)
	actorKind := strings.ToLower(strings.TrimSpace(result.ActorKind))
	if !result.Authorized || subject != req.SubjectReference ||
		!validReference(actor, 200, true) || !validKind(actorKind) {
		return VerifiedDestinationAdmin{}, ErrNotDestinationAdmin
	}
	return VerifiedDestinationAdmin{
		provider:         req.Provider,
		providerEventID:  req.ProviderEventID,
		subjectReference: subject,
		actorReference:   actor,
		actorKind:        actorKind,
		verifiedAt:       now.UTC(),
		sealed:           true,
	}, nil
}

func isAdminAuthorizationFailure(err error) bool {
	if errors.Is(err, ErrNotDestinationAdmin) || errors.Is(err, ErrAdminProofRequired) {
		return true
	}
	var coded safeCodedError
	if errors.As(err, &coded) {
		code := strings.TrimSpace(coded.SafeCode())
		return strings.HasSuffix(code, "_not_chat_admin") || strings.HasSuffix(code, "_unsupported_chat")
	}
	return false
}

func (s *Service) SetConnectionAttemptLimitForTest(limit int, window time.Duration) {
	if limit > 0 {
		s.attemptLimit = limit
	}
	if window > 0 {
		s.attemptWindow = window
	}
}

func (s *Service) connectionAttemptConfig() (int, time.Duration) {
	limit := s.attemptLimit
	if limit <= 0 {
		limit = DefaultConnectionAttemptLimit
	}
	window := s.attemptWindow
	if window <= 0 {
		window = DefaultConnectionAttemptWindow
	}
	return limit, window
}

func connectionAttemptKeyHash(provider, subjectReference string) string {
	digest := sha256.Sum256([]byte("botingress:connect:" + provider + ":" + subjectReference))
	return hex.EncodeToString(digest[:])
}

func (s *Service) connectionAttemptsBlocked(ctx context.Context, provider, subjectReference string, now time.Time) (bool, error) {
	if s.db == nil {
		return true, ErrIngressUnavailable
	}
	limit, _ := s.connectionAttemptConfig()
	hashed := connectionAttemptKeyHash(provider, subjectReference)
	var row struct {
		ExpiresAt int64 `bun:"expires_at"`
		Attempts  int   `bun:"attempts"`
	}
	err := s.db.NewRaw(
		`SELECT expires_at, attempts FROM auth_rate_limits WHERE key_hash = ?`,
		hashed,
	).Scan(ctx, &row)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return true, err
	}
	if row.ExpiresAt <= now.UnixMilli() {
		return false, nil
	}
	return row.Attempts >= limit, nil
}

func (s *Service) recordConnectionAttempt(ctx context.Context, provider, subjectReference string, now time.Time) error {
	if s.db == nil {
		return ErrIngressUnavailable
	}
	limit, window := s.connectionAttemptConfig()
	hashed := connectionAttemptKeyHash(provider, subjectReference)
	nowMS := now.UnixMilli()
	expiresMS := now.Add(window).UnixMilli()
	result, err := s.db.NewRaw(`INSERT INTO auth_rate_limits (key_hash, expires_at, attempts) VALUES (?, ?, 1)
ON CONFLICT (key_hash) DO UPDATE SET
attempts = CASE WHEN auth_rate_limits.expires_at <= ? THEN 1 ELSE auth_rate_limits.attempts + 1 END,
expires_at = CASE WHEN auth_rate_limits.expires_at <= ? THEN excluded.expires_at ELSE auth_rate_limits.expires_at END
WHERE auth_rate_limits.expires_at <= ? OR auth_rate_limits.attempts < ?`,
		hashed, expiresMS, nowMS, nowMS, nowMS, limit,
	).Exec(ctx)
	if err != nil {
		return ErrIngressUnavailable
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return ErrIngressUnavailable
	}
	if affected != 1 {
		return ErrTooManyAttempts
	}
	return nil
}

func (v VerifiedDestinationAdmin) matchesEvent(provider string, event NormalizedEvent, now time.Time) bool {
	if !v.Valid() {
		return false
	}
	if v.provider != provider || v.subjectReference != event.SubjectReference {
		return false
	}
	if event.ActorReference != "" && v.actorReference != event.ActorReference {
		return false
	}
	if v.providerEventID != "" && v.providerEventID != event.ProviderEventID {
		return false
	}
	if v.verifiedAt.After(now.Add(time.Minute)) || now.Sub(v.verifiedAt) > adminProofMaxAge {
		return false
	}
	return true
}
