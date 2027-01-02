package mediastore

import (
	"context"
	"crypto/rand"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const blobCleanupTimeout = 30 * time.Second

// BlobStorage exposes the S3-compatible interface for all media handles.
type BlobStorage interface {
	Driver() string
	Save(context.Context, string, io.Reader) (string, error)
	Delete(context.Context, string) error
	GetURL(id string) string
	Open(context.Context, string) (io.ReadCloser, error)
}

// SeekableBlobStorage opens objects that can answer HTTP byte ranges. Browsers
// need ranges to seek, and Safari does not play video without them.
type SeekableBlobStorage interface {
	OpenSeeker(context.Context, string) (io.ReadSeekCloser, error)
}

// CheckObject verifies availability without reading the body. OpenSeeker uses
// HEAD on S3 and preserves fs.ErrNotExist separately from transport failures.
func CheckObject(ctx context.Context, storage BlobStorage, key string) error {
	if storage == nil {
		return fmt.Errorf("media storage is not configured")
	}
	var file io.Closer
	var err error
	if seekable, ok := storage.(SeekableBlobStorage); ok {
		file, err = seekable.OpenSeeker(ctx, key)
	} else {
		file, err = storage.Open(ctx, key)
	}
	if err != nil {
		return err
	}
	return file.Close()
}

// RangeBlobStorage is an optional extension for provider resumable uploads.
// It avoids downloading or reading bytes that the provider already committed.
type RangeBlobStorage interface {
	OpenRange(context.Context, string, int64) (io.ReadCloser, error)
}

// ReadinessStorage proves that a required remote storage dependency can perform
// the object lifecycle OpenPost relies on. Implementations should cache the
// result so a health poll does not become one remote operation per request.
type ReadinessStorage interface {
	CheckReady(context.Context) error
}

type Config struct {
	Driver string

	// LocalSnapshotMu coordinates local writes and deletions with instance backups.
	LocalSnapshotMu *sync.RWMutex
	LocalPath       string
	BaseURL         string

	S3 S3Config

	// Refused hears that the storage itself failed, not that a file is missing.
	Refused func()
}

func New(ctx context.Context, cfg Config) (BlobStorage, error) {
	switch strings.ToLower(strings.TrimSpace(cfg.Driver)) {
	case "", "local":
		if err := os.MkdirAll(filepath.Clean(cfg.LocalPath), 0755); err != nil {
			return nil, err
		}
		storage := NewLocalStorage(cfg.LocalPath, cfg.BaseURL)
		storage.snapshotMu = cfg.LocalSnapshotMu
		storage.refused = cfg.Refused
		return storage, nil
	case "s3":
		cfg.S3.Refused = cfg.Refused
		return NewS3Storage(ctx, cfg.S3)
	default:
		return nil, fmt.Errorf("unsupported storage driver %q", cfg.Driver)
	}
}

type LocalStorage struct {
	snapshotMu *sync.RWMutex
	baseDir    string
	baseURL    string
	refused    func()
}

func NewLocalStorage(baseDir string, baseURL string) *LocalStorage {
	return &LocalStorage{
		baseDir: baseDir,
		baseURL: baseURL,
	}
}

func (s *LocalStorage) Driver() string {
	return "local"
}

func (s *LocalStorage) Save(ctx context.Context, id string, reader io.Reader) (string, error) {
	if s.snapshotMu != nil {
		s.snapshotMu.RLock()
		defer s.snapshotMu.RUnlock()
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	key, err := localStorageKey(id)
	if err != nil {
		return "", err
	}
	baseDir, err := filepath.Abs(s.baseDir)
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(baseDir, 0755); err != nil {
		return "", err
	}
	root, err := os.OpenRoot(baseDir)
	if err != nil {
		return "", err
	}
	defer root.Close()
	dir := filepath.Dir(key)
	if err := root.MkdirAll(dir, 0755); err != nil {
		return "", err
	}
	temporaryKey := filepath.Join(dir, ".openpost-upload-"+rand.Text())
	outFile, err := root.OpenFile(temporaryKey, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return "", err
	}
	defer func() { _ = root.Remove(temporaryKey) }()

	if _, err := io.Copy(outFile, contextReader{ctx: ctx, reader: reader}); err != nil {
		_ = outFile.Close()
		return "", err
	}
	if err := ctx.Err(); err != nil {
		_ = outFile.Close()
		return "", err
	}
	if err := outFile.Chmod(0o644); err != nil {
		_ = outFile.Close()
		return "", err
	}
	if err := outFile.Close(); err != nil {
		return "", err
	}
	if err := root.Rename(temporaryKey, key); err != nil {
		return "", err
	}

	return filepath.Join(baseDir, key), nil
}

// DeleteForCleanup completes a compensating delete after its request was
// canceled. Cleanup stays bounded and does not change normal Delete semantics.
func DeleteForCleanup(ctx context.Context, storage BlobStorage, id string) error {
	cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), blobCleanupTimeout)
	defer cancel()
	return storage.Delete(cleanupCtx, id)
}

func (s *LocalStorage) Delete(ctx context.Context, id string) error {
	if s.snapshotMu != nil {
		s.snapshotMu.RLock()
		defer s.snapshotMu.RUnlock()
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	key, err := localStorageKey(id)
	if err != nil {
		return err
	}
	root, err := os.OpenRoot(filepath.Clean(s.baseDir))
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	defer root.Close()
	if err := root.Remove(key); !os.IsNotExist(err) {
		return err
	}
	return nil
}

// GetURL returns the accessible URL for the media asset.
// Example: baseURL could be "/media" mapping to a static Echo route.
func (s *LocalStorage) GetURL(id string) string {
	return s.baseURL + "/" + id
}

func (s *LocalStorage) Open(ctx context.Context, id string) (io.ReadCloser, error) {
	file, err := s.openFile(ctx, id)
	if err != nil {
		return nil, err
	}
	return file, nil
}

func (s *LocalStorage) openFile(ctx context.Context, id string) (_ *contextFile, err error) {
	defer func() {
		if s.refused != nil && IsUnavailable(err) {
			s.refused()
		}
	}()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	key, err := localStorageKey(id)
	if err != nil {
		return nil, err
	}
	root, err := os.OpenRoot(filepath.Clean(s.baseDir))
	if err != nil {
		return nil, err
	}
	defer root.Close()
	file, err := root.Open(key)
	if err != nil {
		return nil, err
	}
	return &contextFile{File: file, ctx: ctx}, nil
}

func (s *LocalStorage) OpenSeeker(ctx context.Context, id string) (io.ReadSeekCloser, error) {
	file, err := s.openFile(ctx, id)
	if err != nil {
		return nil, err
	}
	return file, nil
}

func (s *LocalStorage) OpenRange(ctx context.Context, id string, offset int64) (io.ReadCloser, error) {
	if offset < 0 {
		return nil, fmt.Errorf("invalid media offset %d", offset)
	}
	file, err := s.openFile(ctx, id)
	if err != nil {
		return nil, err
	}
	if _, err := file.Seek(offset, io.SeekStart); err != nil {
		_ = file.Close()
		return nil, err
	}
	return file, nil
}

type contextFile struct {
	*os.File
	ctx context.Context
}

func (f *contextFile) Read(buffer []byte) (int, error) {
	if err := f.ctx.Err(); err != nil {
		return 0, err
	}
	return f.File.Read(buffer)
}

// WriteTo keeps io.Copy from using os.File's context-blind fast path.
func (f *contextFile) WriteTo(writer io.Writer) (int64, error) {
	return io.Copy(writer, contextReader{ctx: f.ctx, reader: f.File})
}

type contextReader struct {
	ctx    context.Context
	reader io.Reader
}

func (r contextReader) Read(buffer []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.reader.Read(buffer)
}

func localStorageKey(id string) (string, error) {
	if strings.TrimSpace(id) == "" || filepath.IsAbs(id) {
		return "", fmt.Errorf("invalid local storage key %q", id)
	}
	cleaned := filepath.Clean(filepath.FromSlash(id))
	if cleaned == "." || !filepath.IsLocal(cleaned) {
		return "", fmt.Errorf("invalid local storage key %q", id)
	}
	return cleaned, nil
}
