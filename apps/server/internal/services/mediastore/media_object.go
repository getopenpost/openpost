package mediastore

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"hash"
	"io"
	"io/fs"
	"path/filepath"
	"strings"

	"github.com/openpost/backend/internal/models"
)

var (
	// ErrObjectChanged means a stored file is not the one the server checked
	// when its upload finished.
	ErrObjectChanged = errors.New("stored media differs from the file that was uploaded")
	// ErrUnfinished reads as a missing file: an upload the server has not
	// accepted has no media to show.
	ErrUnfinished = fmt.Errorf("media upload is not finished: %w", fs.ErrNotExist)
	// ErrIncompleteRow is a mistake in the caller: every sealed file has a
	// recorded hash and size, so the query did not select them.
	ErrIncompleteRow = errors.New("media row was loaded without its file_hash and size")
)

// ReadableKey names the object behind a media row. It refuses an unfinished
// upload, whose object a client may still be writing.
func ReadableKey(media models.MediaAttachment) (string, error) {
	if Unfinished(media) {
		return "", ErrUnfinished
	}
	if strings.TrimSpace(media.FilePath) == "" {
		return "", errors.New("media row has no stored file")
	}
	key := filepath.Base(media.FilePath)
	if isSealed(key) && (media.FileHash == "" || media.Size <= 0) {
		return "", fmt.Errorf("media %s: %w", media.ID, ErrIncompleteRow)
	}
	return key, nil
}

// Filename is the name a person gave the file, or the stored one.
func Filename(media models.MediaAttachment) string {
	if media.OriginalFilename != "" {
		return media.OriginalFilename
	}
	return filepath.Base(media.FilePath)
}

// CheckMedia reports whether a media row's file can be read, without reading it.
func CheckMedia(ctx context.Context, storage BlobStorage, media models.MediaAttachment) error {
	key, err := ReadableKey(media)
	if err != nil {
		return err
	}
	return CheckObject(ctx, storage, key)
}

// OpenMedia reads a media row's file from the start. For a sealed upload it
// compares the bytes with the recorded SHA-256 and withholds the last of them
// on a mismatch, so a changed file is never handed over whole. Files stored
// before uploads were sealed are read as they are.
func OpenMedia(ctx context.Context, storage BlobStorage, media models.MediaAttachment) (io.ReadCloser, error) {
	return OpenMediaAt(ctx, storage, media, 0)
}

// OpenMediaAt reads from an exact byte offset, for uploads that continue where
// they stopped. Only a read from the start is compared with the recorded hash.
// What keeps a file unchanged is its sealed key, which no client can write.
func OpenMediaAt(ctx context.Context, storage BlobStorage, media models.MediaAttachment, offset int64) (io.ReadCloser, error) {
	if offset < 0 {
		return nil, fmt.Errorf("invalid media offset %d", offset)
	}
	if storage == nil {
		return nil, errors.New("media storage is not configured")
	}
	key, err := ReadableKey(media)
	if err != nil {
		return nil, err
	}
	reader, err := openAt(ctx, storage, key, offset)
	if err != nil || offset > 0 || !isSealed(key) {
		return reader, err
	}
	return &checkedReader{ReadCloser: reader, media: media, digest: sha256.New()}, nil
}

type checkedReader struct {
	io.ReadCloser
	media  models.MediaAttachment
	digest hash.Hash
	read   int64
}

func (r *checkedReader) Read(buffer []byte) (int, error) {
	read, err := r.ReadCloser.Read(buffer)
	_, _ = r.digest.Write(buffer[:read])
	r.read += int64(read)
	ended := errors.Is(err, io.EOF)
	switch {
	case r.read > r.media.Size, ended && r.read < r.media.Size:
		return 0, ErrObjectChanged
	case r.read == r.media.Size && hex.EncodeToString(r.digest.Sum(nil)) != r.media.FileHash:
		return 0, ErrObjectChanged
	}
	return read, err
}

// openAt avoids reading the skipped bytes when the storage can.
func openAt(ctx context.Context, storage BlobStorage, key string, offset int64) (io.ReadCloser, error) {
	if ranged, ok := storage.(RangeBlobStorage); ok && offset > 0 {
		return ranged.OpenRange(ctx, key, offset)
	}
	reader, err := storage.Open(ctx, key)
	if err != nil || offset == 0 {
		return reader, err
	}
	if _, err := io.CopyN(io.Discard, reader, offset); err != nil {
		_ = reader.Close()
		return nil, fmt.Errorf("positioning media reader at byte %d: %w", offset, err)
	}
	return reader, nil
}
