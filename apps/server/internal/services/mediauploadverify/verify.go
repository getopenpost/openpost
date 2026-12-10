// Package mediauploadverify reads a pending direct upload's stored object and
// records its size, leading bytes and SHA-256. Completion uses the result
// instead of reading a multi-gigabyte object inside an HTTP request.
package mediauploadverify

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"path/filepath"
	"strings"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/uptrace/bun"
)

// PrefixBytes is how much of the object content validation inspects.
const PrefixBytes = 512

// Stable verification failure codes stored on the media row.
const (
	CodeEmpty        = "empty"
	CodeTooLarge     = "too_large"
	CodeSizeMismatch = "size_mismatch"
)

// ValidationError means the stored object can never complete the upload.
type ValidationError struct{ Code string }

func (e *ValidationError) Error() string { return "uploaded media failed verification: " + e.Code }

// Result is what one full read of the stored object established.
type Result struct {
	Prefix   []byte
	Size     int64
	FileHash string
}

// CheckDeclared rejects a reservation before any byte is read.
func CheckDeclared(declaredSize, sizeLimit int64) error {
	if declaredSize <= 0 {
		return &ValidationError{Code: CodeEmpty}
	}
	if declaredSize > sizeLimit {
		return &ValidationError{Code: CodeTooLarge}
	}
	return nil
}

// CheckRead compares the bytes read with the limit and the reservation.
func CheckRead(readSize, declaredSize, sizeLimit int64) error {
	switch {
	case readSize > sizeLimit:
		return &ValidationError{Code: CodeTooLarge}
	case readSize == 0:
		return &ValidationError{Code: CodeEmpty}
	case readSize != declaredSize:
		return &ValidationError{Code: CodeSizeMismatch}
	}
	return nil
}

// Stream reads at most sizeLimit+1 bytes from r, keeping only the prefix and
// the running hash. Read failures are returned unwrapped from validation.
func Stream(r io.Reader, declaredSize, sizeLimit int64) (Result, error) {
	prefix := make([]byte, PrefixBytes)
	prefixBytes, err := io.ReadFull(r, prefix)
	if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, io.ErrUnexpectedEOF) {
		return Result{}, err
	}
	prefix = prefix[:prefixBytes]
	hasher := sha256.New()
	_, _ = hasher.Write(prefix)
	remaining, err := io.Copy(hasher, io.LimitReader(r, sizeLimit-int64(prefixBytes)+1))
	if err != nil {
		return Result{}, err
	}
	result := Result{Prefix: prefix, Size: int64(prefixBytes) + remaining, FileHash: hex.EncodeToString(hasher.Sum(nil))}
	if err := CheckRead(result.Size, declaredSize, sizeLimit); err != nil {
		return Result{}, err
	}
	return result, nil
}

// Enqueue requests verification of a pending upload. It is idempotent while a
// verification job for the upload is active.
func Enqueue(ctx context.Context, db bun.IDB, mediaID string, sizeLimit int64) error {
	payload, err := jobregistry.EncodeMediaUploadVerifyPayload(jobregistry.MediaUploadVerifyPayload{MediaID: mediaID, SizeLimit: sizeLimit})
	if err != nil {
		return err
	}
	_, _, err = jobregistry.Enqueue(ctx, db, jobregistry.Spec{Type: jobregistry.TypeMediaUploadVerify, Payload: payload, Coalesce: true})
	return err
}

var errLeaseLost = errors.New("media upload verification lease is no longer current")

// HandleJob verifies one upload. A read error returns for the registry's retry
// policy; a validation failure is recorded on the row for completion to report.
func HandleJob(ctx context.Context, db *bun.DB, storage mediastore.BlobStorage, job *models.Job) error {
	payload, err := jobregistry.DecodeMediaUploadVerifyPayload(job.Payload)
	if err != nil {
		return err
	}
	var media models.MediaAttachment
	if err := db.NewSelect().Model(&media).Where("id = ?", payload.MediaID).Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return err
	}
	if !awaitingVerification(media) {
		return nil
	}
	result, err := verify(ctx, storage, media, payload.SizeLimit)
	var validation *ValidationError
	switch {
	case errors.As(err, &validation):
		return record(ctx, db, job, media.ID, func(q *bun.UpdateQuery) *bun.UpdateQuery {
			return q.Set("upload_verification_error = ?", validation.Code)
		})
	case err != nil:
		return err
	}
	return record(ctx, db, job, media.ID, func(q *bun.UpdateQuery) *bun.UpdateQuery {
		return q.Set("upload_verified_size = ?", result.Size).
			Set("upload_verified_hash = ?", result.FileHash).
			Set("upload_verified_prefix = ?", result.Prefix)
	})
}

func awaitingVerification(media models.MediaAttachment) bool {
	return strings.HasPrefix(media.FileHash, "pending:") &&
		media.MultipartUploadID == "" &&
		media.UploadVerifiedHash == "" &&
		media.UploadVerificationError == ""
}

func verify(ctx context.Context, storage mediastore.BlobStorage, media models.MediaAttachment, sizeLimit int64) (Result, error) {
	if err := CheckDeclared(media.Size, sizeLimit); err != nil {
		return Result{}, err
	}
	if storage == nil {
		return Result{}, errors.New("media storage is not configured")
	}
	file, err := storage.Open(ctx, filepath.Base(media.FilePath))
	if err != nil {
		return Result{}, fmt.Errorf("open uploaded media: %w", err)
	}
	defer file.Close()
	return Stream(file, media.Size, sizeLimit)
}

// record writes the outcome only while this attempt still holds the job lease,
// and only once per upload.
func record(ctx context.Context, db *bun.DB, job *models.Job, mediaID string, set func(*bun.UpdateQuery) *bun.UpdateQuery) error {
	return db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		fence, err := tx.NewUpdate().Model((*models.Job)(nil)).Set("id = id").
			Where("id = ? AND status = 'processing' AND lease_generation = ?", job.ID, job.LeaseGeneration).
			Exec(ctx)
		if err != nil {
			return err
		}
		if rows, err := fence.RowsAffected(); err != nil {
			return err
		} else if rows != 1 {
			return errLeaseLost
		}
		_, err = set(tx.NewUpdate().Model((*models.MediaAttachment)(nil))).
			Where("id = ? AND file_hash LIKE ? AND multipart_upload_id = '' AND upload_verified_hash = '' AND upload_verification_error = ''", mediaID, "pending:%").
			Exec(ctx)
		return err
	})
}
