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
	"github.com/openpost/backend/internal/services/credentialguard"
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
type Answer struct {
	userID string
	// passwordHash is the password the account had when the person signed in.
	passwordHash string
}

// UserID is the person the answer is for.
func (a Answer) UserID() (string, error) {
	if a.userID == "" {
		return "", ErrUnanswered
	}
	return a.userID, nil
}

// Hold locks the person for tx and refuses the answer once their password
// changed, so a sign-in never outlasts the password it began with.
func (a Answer) Hold(ctx context.Context, tx bun.Tx) error {
	if a.userID == "" {
		return ErrUnanswered
	}
	return credentialguard.HoldPassword(ctx, tx, a.userID, a.passwordHash)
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
// other account it returns the methods to ask for and an empty Answer. Pass the
// user as it was when they proved the account is theirs.
func Ask(ctx context.Context, db bun.IDB, user *models.User) (Answer, []string, error) {
	methods, err := Methods(ctx, db, user.ID)
	if err != nil || len(methods) > 0 {
		return Answer{}, methods, err
	}
	return answerFor(user), nil, nil
}

// ByChallenge settles the question by using up the person's login challenge.
// Call it once their code or passkey has been accepted.
func ByChallenge(ctx context.Context, db bun.IDB, challengeID, userID string) (Answer, error) {
	// One statement, so the password is the one the challenge was good for.
	var passwordHash string
	err := db.NewRaw(`DELETE FROM auth_challenges AS challenge USING users
WHERE users.id = challenge.user_id AND challenge.id = ? AND challenge.user_id = ? AND challenge.type = ? AND challenge.expires_at > ?
RETURNING coalesce(users.password_hash, '')`, challengeID, userID, LoginChallenge, time.Now().UTC()).Scan(ctx, &passwordHash)
	if err != nil {
		return Answer{}, err
	}
	return Answer{userID: userID, passwordHash: passwordHash}, nil
}

func answerFor(user *models.User) Answer {
	return Answer{userID: user.ID, passwordHash: user.PasswordHash}
}

// ByIdentityProvider leaves the second factor to the provider that signed the
// person in, which asks for its own.
func ByIdentityProvider(user *models.User) Answer { return answerFor(user) }

// ByTrustedProxy leaves the second factor to the proxy the operator trusts to
// sign people in. Its requests never pass a page that could ask.
func ByTrustedProxy(user *models.User) Answer { return answerFor(user) }

// ByAdministrator lets an instance administrator open someone's account with a
// single-use link. They don't have that person's second factor.
func ByAdministrator(user *models.User) Answer { return answerFor(user) }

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
