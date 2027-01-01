// Package bounded limits in-memory reads, even when a caller supplies a
// size from an untrusted header. Uploads use inflight.ReadUpload instead.
package bounded

import (
	"errors"
	"io"
)

// Prefix reads at most n bytes. Include a probe byte and check the returned
// length when truncation would change the meaning of the document.
func Prefix(r io.Reader, n int64) ([]byte, error) {
	if n < 0 || n > (16<<20)+1 {
		return nil, errors.New("document exceeds read limit")
	}
	return io.ReadAll(io.LimitReader(r, n))
}

// AssetPrefix is for already stored assets and bounded decoder inputs
// whose format limits exceed the provider document ceiling.
func AssetPrefix(r io.Reader, n int64) ([]byte, error) {
	if n < 0 || n > (50<<20)+1 {
		return nil, errors.New("asset exceeds read limit")
	}
	return io.ReadAll(io.LimitReader(r, n))
}
