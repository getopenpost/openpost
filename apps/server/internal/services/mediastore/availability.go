package mediastore

import (
	"errors"
	"io/fs"

	"github.com/aws/smithy-go"
)

// IsUnavailable reports that the storage failed to hand over an object it may
// well have: the bucket refused or did not answer, or the disk could not be
// read. A missing object is not that.
func IsUnavailable(err error) bool {
	if err == nil || errors.Is(err, fs.ErrNotExist) {
		return false
	}
	var bucket *smithy.OperationError
	var disk *fs.PathError
	return errors.As(err, &bucket) || errors.As(err, &disk)
}
