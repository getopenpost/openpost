package mediastore

import (
	"context"
	"fmt"
	"io"
	"strings"
	"time"
)

type DirectUploadInput struct {
	Key         IncomingKey
	ContentType string
	Size        int64
	ExpiresIn   time.Duration
}

type DirectUploadSession struct {
	Method    string
	URL       string
	Headers   map[string]string
	Key       string
	ExpiresAt time.Time
}

// DirectUploadStorage signs URLs that let a client write an object itself. A
// signed URL can be used again until it expires, so storage that hands them out
// must also be able to copy the result to a key no client can write.
type DirectUploadStorage interface {
	BlobStorage
	CreateDirectUploadSession(context.Context, DirectUploadInput) (*DirectUploadSession, error)
	// SealUpload copies an incoming object of exactly size bytes. It returns an
	// UploadSizeError for any other size and fs.ErrNotExist for no object.
	SealUpload(ctx context.Context, incoming IncomingKey, sealed SealedKey, size int64) error
}

// UploadSizeError reports an incoming object that is not as large as reserved.
type UploadSizeError struct{ Stored int64 }

func (e *UploadSizeError) Error() string {
	return fmt.Sprintf("uploaded object has %d bytes", e.Stored)
}

type ContentTypeStorage interface {
	BlobStorage
	SaveWithContentType(context.Context, string, io.Reader, string) (string, error)
}

func SaveWithContentType(ctx context.Context, storage BlobStorage, id string, reader io.Reader, contentType string) (string, error) {
	if typedStorage, ok := storage.(ContentTypeStorage); ok && strings.TrimSpace(contentType) != "" {
		return typedStorage.SaveWithContentType(ctx, id, reader, contentType)
	}
	return storage.Save(ctx, id, reader)
}
