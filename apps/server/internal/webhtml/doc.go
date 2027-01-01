// Package webhtml reads HTML, feeds and CSS selectors that strangers wrote.
//
// The parsers it uses accept any input, and some small inputs make them use
// memory or time out of all proportion. Every entry point here first works out
// what an input can cost and refuses it with [ErrTooComplex] before paying.
package webhtml

import "errors"

// ErrTooComplex reports an input that would cost too much to read.
var ErrTooComplex = errors.New("content is too complex to read")
