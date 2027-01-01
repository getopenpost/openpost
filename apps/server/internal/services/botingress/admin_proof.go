package botingress

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"strings"
	"time"
)

const (
	DefaultConnectionAttemptLimit  = 10
	DefaultConnectionAttemptWindow = 15 * time.Minute
)

// DestinationAdminCheck is implemented by a bot provider to verify directly
// with the provider API that the acting person administers the destination
// before a connection code can be redeemed or finalized.
type DestinationAdminCheck interface {
	VerifyDestinationAdmin(ctx context.Context, req DestinationAdminCheckRequest) (DestinationAdminCheckResult, error)
}

type DestinationAdminCheckRequest struct {
	Provider         string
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
	// Detail carries optional provider-specific destination metadata (such as
	// the verified chat object) from VerifyDestinationAdmin into
	// ProcessConnection so the provider does not need to fetch it twice.
	Detail any
}

// VerifiedDestinationAdmin proves that the registered provider's live
// administrator check confirmed the acting person administers a specific
// destination. Every field is unexported and only botingress constructs sealed
// proofs from a registered ConnectionProcessor.
type VerifiedDestinationAdmin struct {
	provider         string
	subjectReference string
	actorReference   string
	actorKind        string
	detail           any
	sealed           bool
}

func (v VerifiedDestinationAdmin) Valid() bool {
	return v.sealed &&
		validProvider(v.provider) &&
		validReference(v.subjectReference, 500, true) &&
		validReference(v.actorReference, 200, true) &&
		validKind(v.actorKind)
}

func (v VerifiedDestinationAdmin) Provider() string         { return v.provider }
func (v VerifiedDestinationAdmin) SubjectReference() string { return v.subjectReference }
func (v VerifiedDestinationAdmin) ActorReference() string   { return v.actorReference }
func (v VerifiedDestinationAdmin) ActorKind() string        { return v.actorKind }
func (v VerifiedDestinationAdmin) Detail() any              { return v.detail }

func (s *Service) verifyRegisteredAdmin(
	ctx context.Context,
	check DestinationAdminCheck,
	req DestinationAdminCheckRequest,
) (VerifiedDestinationAdmin, error) {
	if check == nil {
		return VerifiedDestinationAdmin{}, ErrProcessorMissing
	}
	req.Provider = normalizeProvider(req.Provider)
	req.SubjectReference = strings.TrimSpace(req.SubjectReference)
	req.ParentReference = strings.TrimSpace(req.ParentReference)
	req.ActorReference = strings.TrimSpace(req.ActorReference)
	req.ActorKind = strings.ToLower(strings.TrimSpace(req.ActorKind))
	if !validProvider(req.Provider) ||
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
		subjectReference: subject,
		actorReference:   actor,
		actorKind:        actorKind,
		detail:           result.Detail,
		sealed:           true,
	}, nil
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

// connectionAttemptKeyHash scopes rate limiting to (provider, chat, sender)
// so one sender's failures can never lock out an administrator in the same chat.
func connectionAttemptKeyHash(provider, subjectReference, actorReference string) string {
	digest := sha256.Sum256([]byte("botingress:connect:" + provider + "\x00" + subjectReference + "\x00" + actorReference))
	return hex.EncodeToString(digest[:])
}

func (s *Service) recordConnectionAttempt(ctx context.Context, provider, subjectReference, actorReference string, now time.Time) error {
	if s.db == nil {
		return ErrIngressUnavailable
	}
	limit, window := s.connectionAttemptConfig()
	hashed := connectionAttemptKeyHash(provider, subjectReference, actorReference)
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
