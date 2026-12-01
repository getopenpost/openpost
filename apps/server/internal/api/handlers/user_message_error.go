package handlers

// userMessageError is an error whose text is a full sentence shown to users
// as a problem detail, so it is capitalized and punctuated on purpose.
type userMessageError string

func (e userMessageError) Error() string { return string(e) }
