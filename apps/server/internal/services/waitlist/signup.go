package waitlist

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"strings"
)

type signupAccessKey struct{}

// SetSignupLinkHash configures a revocable invitation shared by early testers.
// The server stores only the digest. Missing or malformed settings fail closed.
func (s *Service) SetSignupLinkHash(digest string) {
	s.signupLinkHash = nil
	if hash, err := hex.DecodeString(strings.TrimSpace(digest)); err == nil && len(hash) == sha256.Size {
		s.signupLinkHash = hash
	}
}

// WithSignupAccess grants only admission past the waitlist for this request.
// Purchase choice, legal acceptance and email verification still apply.
func (s *Service) WithSignupAccess(ctx context.Context, code string) context.Context {
	if s == nil || len(code) != 64 || len(s.signupLinkHash) != sha256.Size {
		return ctx
	}
	hash := sha256.Sum256([]byte(code))
	if subtle.ConstantTimeCompare(hash[:], s.signupLinkHash) != 1 {
		return ctx
	}
	return context.WithValue(ctx, signupAccessKey{}, true)
}

// BlocksSignup checks the configured waitlist against this request’s invitation.
func BlocksSignup(ctx context.Context, enabled bool) bool {
	return enabled && ctx.Value(signupAccessKey{}) != true
}
