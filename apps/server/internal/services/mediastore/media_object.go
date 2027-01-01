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
	"sync"

	"github.com/openpost/backend/internal/models"
)

var (
	// ErrObjectChanged means a stored file is not the one the server checked
	// when its upload finished.
	ErrObjectChanged = errors.New("stored media differs from the file that was uploaded")
	// ErrUnfinished reads as a missing file: an upload the server has not
	// accepted has no media to show.
	ErrUnfinished = fmt.Errorf("media upload is not finished: %w", fs.ErrNotExist)
)

// ReadableKey names the object behind a media row. It refuses an unfinished
// upload, whose object a client may still be writing.
func ReadableKey(media models.MediaAttachment) (string, error) {
	if Unfinished(media) {
		return "", ErrUnfinished
	}
	return filepath.Base(media.FilePath), nil
}

// OpenMedia reads a media row's file from the start. See MediaSource.
func OpenMedia(ctx context.Context, storage BlobStorage, media models.MediaAttachment) (io.ReadCloser, error) {
	return NewMediaSource(storage, media).OpenAt(ctx, 0)
}

// CheckMedia reports whether a media row's file can be read, without reading it.
func CheckMedia(ctx context.Context, storage BlobStorage, media models.MediaAttachment) error {
	key, err := ReadableKey(media)
	if err != nil {
		return err
	}
	return CheckObject(ctx, storage, key)
}

// MediaSource reads one media file, in one go or in consecutive pieces. For a
// sealed upload it compares the bytes with the recorded SHA-256 and withholds
// the last of them on a mismatch, so a changed file is never read or sent
// whole. Files stored before uploads were sealed are read as they are.
type MediaSource struct {
	storage BlobStorage
	media   models.MediaAttachment

	mu      sync.Mutex
	digest  hash.Hash
	hashed  int64 // digest covers the file up to here
	changed bool
}

func NewMediaSource(storage BlobStorage, media models.MediaAttachment) *MediaSource {
	return &MediaSource{storage: storage, media: media, digest: sha256.New()}
}

// OpenAt reads from an exact byte offset. Pieces that follow each other cost
// nothing extra. Starting further on, as a resumed upload does, first reads
// the part it skips so the whole file is still compared.
func (s *MediaSource) OpenAt(ctx context.Context, offset int64) (io.ReadCloser, error) {
	if offset < 0 {
		return nil, fmt.Errorf("invalid media offset %d", offset)
	}
	if s.storage == nil {
		return nil, errors.New("media storage is not configured")
	}
	key, err := ReadableKey(s.media)
	if err != nil {
		return nil, err
	}
	if !isSealed(key) {
		return openAt(ctx, s.storage, key, offset)
	}
	s.mu.Lock()
	hashed := s.hashed
	s.mu.Unlock()
	if offset > hashed {
		skipped, err := s.openChecked(ctx, key, hashed)
		if err != nil {
			return nil, err
		}
		_, err = io.CopyN(io.Discard, skipped, offset-hashed)
		_ = skipped.Close()
		if err != nil {
			return nil, err
		}
	}
	return s.openChecked(ctx, key, offset)
}

func (s *MediaSource) openChecked(ctx context.Context, key string, offset int64) (io.ReadCloser, error) {
	reader, err := openAt(ctx, s.storage, key, offset)
	if err != nil {
		return nil, err
	}
	return &checkedReader{ReadCloser: reader, source: s, position: offset}, nil
}

func (s *MediaSource) check(start int64, data []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	end := start + int64(len(data))
	if end > s.media.Size {
		s.changed = true
	}
	if !s.changed && start <= s.hashed && end > s.hashed {
		_, _ = s.digest.Write(data[s.hashed-start:])
		s.hashed = end
		s.changed = end == s.media.Size && hex.EncodeToString(s.digest.Sum(nil)) != s.media.FileHash
	}
	if s.changed {
		return ErrObjectChanged
	}
	return nil
}

type checkedReader struct {
	io.ReadCloser
	source   *MediaSource
	position int64
}

func (r *checkedReader) Read(buffer []byte) (int, error) {
	read, err := r.ReadCloser.Read(buffer)
	if checkErr := r.source.check(r.position, buffer[:read]); checkErr != nil {
		return 0, checkErr
	}
	r.position += int64(read)
	if errors.Is(err, io.EOF) && r.position < r.source.media.Size {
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
