package transactionalmail

import "errors"

// A sender wraps one of these when it knows why a message did not leave. They
// are safe to store: none repeats what the mail service wrote, which can hold
// the message and its links.
var (
	// ErrAccountRefused concerns every message: the credentials, the sender
	// address or the sending quota.
	ErrAccountRefused = errors.New("the mail service refused this server's account")
	// ErrMessageRefused concerns one message, usually its recipient.
	ErrMessageRefused = errors.New("the mail service refused this address or message")
	ErrNoAnswer       = errors.New("the mail service did not answer")
)

// FailureKind returns which of the above err is, or nil.
func FailureKind(err error) error {
	for _, kind := range []error{ErrAccountRefused, ErrMessageRefused, ErrNoAnswer} {
		if errors.Is(err, kind) {
			return kind
		}
	}
	return nil
}
