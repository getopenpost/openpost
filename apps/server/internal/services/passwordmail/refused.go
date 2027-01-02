package passwordmail

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/textproto"

	"github.com/openpost/backend/internal/services/transactionalmail"
)

// told passes err on after telling the operator when it concerns the account.
func told(refused func(), err error) error {
	if refused != nil && errors.Is(err, transactionalmail.ErrAccountRefused) {
		refused()
	}
	return err
}

// answerKind sorts an HTTP answer. 401 and 403 cover the key, its permissions,
// a suspended account and a sender that is not verified.
// https://resend.com/docs/api-reference/errors
// https://developers.cloudflare.com/email-service/api/send-emails/rest-api/
func answerKind(status int, body []byte) error {
	switch status {
	case http.StatusUnauthorized, http.StatusForbidden:
		return transactionalmail.ErrAccountRefused
	case http.StatusBadRequest, http.StatusUnprocessableEntity:
		return transactionalmail.ErrMessageRefused
	case http.StatusTooManyRequests:
		var answer struct{ Name string }
		if json.Unmarshal(body, &answer) == nil && (answer.Name == "daily_quota_exceeded" || answer.Name == "monthly_quota_exceeded") {
			return transactionalmail.ErrAccountRefused
		}
	}
	return nil
}

// smtpFailure adds kind when the server refused for good. 530 always asks for a
// sign-in, whichever command got it.
func smtpFailure(kind, err error) error {
	var answer *textproto.Error
	switch {
	case !errors.As(err, &answer):
		return errors.Join(transactionalmail.ErrNoAnswer, err)
	case answer.Code == 530:
		return errors.Join(transactionalmail.ErrAccountRefused, err)
	case answer.Code >= 500:
		return errors.Join(kind, err)
	}
	return err
}
