package botingress

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/openpost/backend/internal/services/ratelimit"
)

// ConnectionAttemptLimit is how many connection codes one sender may try in one
// chat before they have to wait.
const ConnectionAttemptLimit = 10

var connectionAttempts = ratelimit.Per("bot-connection", ConnectionAttemptLimit, 15*time.Minute)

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

// countConnectionAttempt counts for one sender in one chat, so one person's
// failures can never lock out an administrator of the same chat. A count that
// cannot be stored is a failure of ours: the provider delivers the event again.
func (s *Service) countConnectionAttempt(ctx context.Context, provider, chat, sender string) error {
	err := s.attempts.Take(ctx, connectionAttempts, ratelimit.ProviderUser(provider, chat, sender))
	switch {
	case err == nil:
		return nil
	case errors.Is(err, ratelimit.ErrLimited):
		return ErrTooManyAttempts
	default:
		return ErrIngressUnavailable
	}
}
