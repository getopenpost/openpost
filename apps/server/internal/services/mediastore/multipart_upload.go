package mediastore

import (
	"context"
	"errors"
	"fmt"
	"time"
)

// S3-compatible multipart limits. R2 additionally requires every part except
// the last to have the same size, so a layout always uses one fixed part size.
const (
	MultipartMinPartSize     int64 = 5 * 1024 * 1024
	MultipartMaxPartSize     int64 = 5 * 1024 * 1024 * 1024
	MultipartMaxParts              = 10_000
	DefaultMultipartPartSize int64 = 16 * 1024 * 1024
	multipartPartSizeStep    int64 = 1024 * 1024
)

var (
	// ErrMultipartUploadIncomplete means storage does not hold every part of
	// the layout at its exact size. The client may still upload missing parts.
	ErrMultipartUploadIncomplete = errors.New("multipart upload is missing parts or has parts of the wrong size")
	// ErrMultipartUploadNotFound means storage no longer knows the upload ID,
	// because it was completed or aborted.
	ErrMultipartUploadNotFound = errors.New("multipart upload was not found")
)

// MultipartLayout is the fixed part layout of one upload. Part n covers bytes
// [(n-1)*PartSize, min(n*PartSize, Size)).
type MultipartLayout struct {
	Size     int64
	PartSize int64
}

// NewMultipartLayout picks the smallest part size, from 16 MiB in 1 MiB steps,
// that fits size into at most 10,000 parts.
func NewMultipartLayout(size int64) (MultipartLayout, error) {
	if size <= 0 {
		return MultipartLayout{}, fmt.Errorf("multipart upload size must be positive")
	}
	partSize := DefaultMultipartPartSize
	if minimum := (size + MultipartMaxParts - 1) / MultipartMaxParts; minimum > partSize {
		partSize = (minimum + multipartPartSizeStep - 1) / multipartPartSizeStep * multipartPartSizeStep
	}
	if partSize > MultipartMaxPartSize {
		return MultipartLayout{}, fmt.Errorf("multipart upload size %d exceeds the storage limit", size)
	}
	return MultipartLayout{Size: size, PartSize: partSize}, nil
}

func (l MultipartLayout) PartCount() int {
	return int((l.Size + l.PartSize - 1) / l.PartSize)
}

// PartLength returns the exact byte length of a part, or false when the part
// number is outside the layout.
func (l MultipartLayout) PartLength(partNumber int32) (int64, bool) {
	if partNumber < 1 || int(partNumber) > l.PartCount() {
		return 0, false
	}
	start := int64(partNumber-1) * l.PartSize
	return min(l.PartSize, l.Size-start), true
}

// MultipartUploadStorage lets clients upload large objects in parts directly
// to storage. The server owns the upload ID and completes the upload from the
// parts storage reports, so clients never supply ETags.
//
// The parts go straight to a sealed key. A part URL names one upload ID and can
// only add parts to it: the object appears when the server completes the
// upload, from the exact part ETags it listed, and completing or aborting ends
// the ID, after which storage refuses the URL with NoSuchUpload. A copy would
// add nothing, and above MaxSinglePutBytes storage cannot make one in a single
// request.
type MultipartUploadStorage interface {
	BlobStorage
	CreateMultipartUpload(ctx context.Context, key SealedKey, contentType string) (string, error)
	PresignUploadPart(ctx context.Context, input PresignUploadPartInput) (*DirectUploadSession, error)
	CompleteMultipartUpload(ctx context.Context, key, uploadID string, layout MultipartLayout) error
	AbortMultipartUpload(ctx context.Context, key, uploadID string) error
}

type PresignUploadPartInput struct {
	Key        string
	UploadID   string
	PartNumber int32
	Size       int64
	ExpiresIn  time.Duration
}

// MultipartUploadRef names an incomplete upload that cleanup must abort.
type MultipartUploadRef struct {
	Key      string `json:"key"`
	UploadID string `json:"upload_id"`
}
