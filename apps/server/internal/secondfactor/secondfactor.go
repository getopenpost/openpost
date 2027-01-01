// Package secondfactor owns the question every sign-in has to settle: does this
// person still owe a second factor? A session or token can only be made from an
// Answer, and an Answer can only come from one of the functions here. Ask and
// ByChallenge are the check itself. The others name the sign-ins where OpenPost
// does not ask, and why. TestOnlyReviewedSignInsSettleTheSecondFactor fails when
// a new place uses any of them.
package secondfactor

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

const (
	TOTP    = "totp"
	Passkey = "passkey"

	// LoginChallenge is the type of the challenge a person answers with their
	// second factor to finish signing in.
	LoginChallenge = "login_mfa"
)

// ErrUnanswered means a session was requested without an Answer.
var ErrUnanswered = errors.New("the second factor was not settled for this sign-in")

// Answer says the second factor is settled for one person. The zero value
// settles nothing, and sessions and tokens refuse it.
type Answer struct{ userID string }

// UserID is the person the answer is for.
func (a Answer) UserID() (string, error) {
	if a.userID == "" {
		return "", ErrUnanswered
	}
	return a.userID, nil
}

// Methods lists the second factors the account has set up, as stored now.
func Methods(ctx context.Context, db bun.IDB, userID string) ([]string, error) {
	var stored struct {
		TOTP    bool `bun:"totp"`
		Passkey bool `bun:"passkey"`
	}
	err := db.NewSelect().Model((*models.User)(nil)).
		ColumnExpr("coalesce(length(totp_secret_encrypted), 0) > 0 AS totp").
		ColumnExpr("EXISTS (SELECT 1 FROM user_passkeys AS passkey WHERE passkey.user_id = ?) AS passkey", userID).
		Where("id = ?", userID).
		Scan(ctx, &stored)
	if err != nil {
		return nil, err
	}
	methods := make([]string, 0, 2)
	if stored.TOTP {
		methods = append(methods, TOTP)
	}
	if stored.Passkey {
		methods = append(methods, Passkey)
	}
	return methods, nil
}

// Ask settles the question for an account without a second factor. For any
// other account it returns the methods to ask for and an empty Answer.
func Ask(ctx context.Context, db bun.IDB, userID string) (Answer, []string, error) {
	methods, err := Methods(ctx, db, userID)
	if err != nil || len(methods) > 0 {
		return Answer{}, methods, err
	}
	return Answer{userID: userID}, nil, nil
}

// ByChallenge settles the question by using up the person's login challenge.
// Call it once their code or passkey has been accepted.
func ByChallenge(ctx context.Context, db bun.IDB, challengeID, userID string) (Answer, error) {
	if err := ConsumeChallenge(ctx, db, challengeID, userID, LoginChallenge); err != nil {
		return Answer{}, err
	}
	return Answer{userID: userID}, nil
}

// ByIdentityProvider leaves the second factor to the provider that signed the
// person in, which asks for its own.
func ByIdentityProvider(userID string) Answer { return Answer{userID: userID} }

// ByTrustedProxy leaves the second factor to the proxy the operator trusts to
// sign people in. Its requests never pass a page that could ask.
func ByTrustedProxy(userID string) Answer { return Answer{userID: userID} }

// ByAdministrator lets an instance administrator open someone's account with a
// single-use link. They don't have that person's second factor.
func ByAdministrator(userID string) Answer { return Answer{userID: userID} }

// ConsumeChallenge uses up a challenge, or returns sql.ErrNoRows when it
// expired, was used before, or belongs to someone else.
func ConsumeChallenge(ctx context.Context, db bun.IDB, challengeID, userID, challengeType string) error {
	result, err := db.NewDelete().Model((*models.AuthChallenge)(nil)).
		Where("id = ? AND user_id = ? AND type = ? AND expires_at > ?", challengeID, userID, challengeType, time.Now().UTC()).
		Exec(ctx)
	if err != nil {
		return err
	}
	affected, err := result.RowsAffected()
	if err != nil || affected != 1 {
		return sql.ErrNoRows
	}
	return nil
}
