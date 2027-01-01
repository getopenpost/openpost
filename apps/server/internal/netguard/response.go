package netguard

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"

	"github.com/openpost/backend/internal/bounded"
)

// ErrResponseTooLarge reports a response body that exceeded the caller's byte limit.
var ErrResponseTooLarge = errors.New("response body exceeds size limit")

// ReadBounded reads at most maxBytes from r. If more than maxBytes are
// available, it stops immediately and returns an error wrapping ErrResponseTooLarge.
func ReadBounded(r io.Reader, maxBytes int64) ([]byte, error) {
	if r == nil {
		return nil, nil
	}
	if maxBytes <= 0 {
		return nil, fmt.Errorf("invalid response size limit %d", maxBytes)
	}
	data, err := bounded.Prefix(r, maxBytes+1)
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > maxBytes {
		return nil, fmt.Errorf("%w (%d bytes)", ErrResponseTooLarge, maxBytes)
	}
	return data, nil
}

// DecodeJSON reads at most maxBytes from r and decodes JSON into dst.
// Responses larger than maxBytes fail with ErrResponseTooLarge.
func DecodeJSON(r io.Reader, maxBytes int64, dst any) error {
	data, err := ReadBounded(r, maxBytes)
	if err != nil {
		return err
	}
	return json.Unmarshal(data, dst)
}
