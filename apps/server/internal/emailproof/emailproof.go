// Package emailproof owns the claim that an account's email address belongs to
// the person using the account. Invitations, administrator lists and mail rely
// on that claim, so it can only be stored from a Proof, and a Proof can only
// come from one of the functions here. TestOnlyProofsVerifyAnAddress fails on
// code that names users.email_verified_at for anything but checking it, or that
// asks for a proof from a place nobody reviewed.
package emailproof

import (
	"context"
	"errors"
	"net/mail"
	"strings"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

var (
	// ErrNotVerified means the provider did not say the address is verified.
	ErrNotVerified = errors.New("the identity provider did not say this email address is verified")
	// ErrDomainNotVerified means an organization's provider named an address
	// outside the domains that organization proved it owns.
	ErrDomainNotVerified = errors.New("the organization has not verified the domain of this email address")
)

// Proof says one address was verified, and when. The zero value proves nothing.
type Proof struct {
	address string
	at      time.Time
}

// newProof proves nothing without a time: an account counts as verified by the
// time stored with it.
func newProof(address string, at time.Time) Proof {
	if at.IsZero() {
		return Proof{}
	}
	return Proof{address: normalize(address), at: at}
}

// ByCode proves an address whose owner returned a code we mailed to it.
func ByCode(address string, at time.Time) Proof { return newProof(address, at) }

// ByOperator proves an address on the word of whoever runs the instance: an
// account they create, a proxy they trust to sign people in, or registration
// with email verification switched off.
func ByOperator(address string, at time.Time) Proof { return newProof(address, at) }

// ByProvider proves an address an identity provider says is verified. The
// operator chose the instance's own providers, so their word is enough. Any
// other provider was added by an organization's administrator and speaks only
// for domains verified for that provider.
//
// ErrNotVerified from an organization's provider still means the domain is
// verified: the domain is checked first.
func ByProvider(
	ctx context.Context,
	db bun.IDB,
	provider models.IdentityProvider,
	address string,
	saysVerified bool,
	at time.Time,
) (Proof, error) {
	address = normalize(address)
	if !ChosenByOperator(provider) {
		owned, err := domainVerified(ctx, db, provider.ID, address)
		if err != nil {
			return Proof{}, err
		}
		if !owned {
			return Proof{}, ErrDomainNotVerified
		}
	}
	if address == "" || !saysVerified {
		return Proof{}, ErrNotVerified
	}
	return newProof(address, at), nil
}

// ChosenByOperator reports whether the instance's configuration names the
// provider, rather than an organization's administrator.
func ChosenByOperator(provider models.IdentityProvider) bool {
	return provider.OrganizationID == "" && (provider.Source == "environment" || provider.Source == "first_party")
}

func domainVerified(ctx context.Context, db bun.IDB, providerID, address string) (bool, error) {
	parsed, err := mail.ParseAddress(address)
	if err != nil || parsed.Address != address || strings.Count(address, "@") != 1 {
		return false, nil
	}
	_, domain, _ := strings.Cut(address, "@")
	return db.NewSelect().Model((*models.IdentityProviderDomain)(nil)).
		Where("provider_id = ? AND domain = ? AND verified_at IS NOT NULL", providerID, domain).
		Exists(ctx)
}

// Address is the proven address, or empty for the zero Proof.
func (p Proof) Address() string { return p.address }

// Apply gives a new account the proven address. The zero Proof changes nothing.
func (p Proof) Apply(user *models.User) {
	if p.address == "" {
		return
	}
	user.Email, user.EmailVerifiedAt = p.address, p.at
}

// Save stores the proven address on an existing account, as long as the account
// still has currentEmail. It reports whether the account was updated.
func (p Proof) Save(ctx context.Context, db bun.IDB, userID, currentEmail string) (bool, error) {
	if p.address == "" {
		return false, nil
	}
	result, err := db.NewUpdate().Model((*models.User)(nil)).
		Set("email = ?", p.address).
		Set("email_verified_at = ?", p.at).
		Where("id = ? AND email = ?", userID, currentEmail).
		Exec(ctx)
	if err != nil {
		return false, err
	}
	updated, err := result.RowsAffected()
	return updated == 1, err
}

func normalize(address string) string { return strings.ToLower(strings.TrimSpace(address)) }
