package telegram

type ErrorCode string

const (
	CodeProviderUnavailable     ErrorCode = "telegram_provider_unavailable"
	CodeInvalidUpdate           ErrorCode = "telegram_invalid_update"
	CodeUnsupportedChat         ErrorCode = "telegram_unsupported_chat"
	CodeChatIdentityMismatch    ErrorCode = "telegram_chat_identity_mismatch"
	CodeBotNotMember            ErrorCode = "telegram_bot_not_member"
	CodeNotChatAdmin            ErrorCode = "telegram_not_chat_admin"
	CodeInsufficientPermissions ErrorCode = "telegram_insufficient_permissions"
	CodeChatAlreadyConnected    ErrorCode = "telegram_chat_already_connected"
	CodeConnectionSuperseded    ErrorCode = "telegram_connection_superseded"
	CodePersistenceFailed       ErrorCode = "telegram_connection_failed"
	CodePublishAmbiguous        ErrorCode = "telegram_publish_ambiguous"
	CodeInvalidPublish          ErrorCode = "telegram_invalid_publish"
)

type SafeError struct {
	code          ErrorCode
	terminal      bool
	releasesNonce bool
}

func (err *SafeError) Error() string       { return string(err.code) }
func (err *SafeError) SafeCode() string    { return string(err.code) }
func (err *SafeError) Terminal() bool      { return err.terminal }
func (err *SafeError) ReleasesNonce() bool { return err.releasesNonce }

var (
	ErrProviderUnavailable     = &SafeError{code: CodeProviderUnavailable}
	ErrInvalidUpdate           = &SafeError{code: CodeInvalidUpdate, terminal: true}
	ErrUnsupportedChat         = &SafeError{code: CodeUnsupportedChat, terminal: true, releasesNonce: true}
	ErrChatIdentityMismatch    = &SafeError{code: CodeChatIdentityMismatch, terminal: true, releasesNonce: true}
	ErrBotNotMember            = &SafeError{code: CodeBotNotMember, terminal: true, releasesNonce: true}
	ErrNotChatAdmin            = &SafeError{code: CodeNotChatAdmin, terminal: true, releasesNonce: true}
	ErrInsufficientPermissions = &SafeError{code: CodeInsufficientPermissions, terminal: true, releasesNonce: true}
	ErrChatAlreadyConnected    = &SafeError{code: CodeChatAlreadyConnected, terminal: true}
	ErrConnectionSuperseded    = &SafeError{code: CodeConnectionSuperseded, terminal: true}
	ErrPersistenceFailed       = &SafeError{code: CodePersistenceFailed}
	ErrPublishAmbiguous        = &SafeError{code: CodePublishAmbiguous}
	ErrInvalidPublish          = &SafeError{code: CodeInvalidPublish, terminal: true}
)
