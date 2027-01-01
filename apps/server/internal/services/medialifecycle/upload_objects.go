package medialifecycle

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"path/filepath"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/uptrace/bun"
)

const uploadObjectCleanupTimeout = 30 * time.Second

// UploadObject is the stored file of an upload in progress. A file that no
// media row names yet belongs to a cleanup job recorded before its first byte
// is written, so a crash at any point leaves nothing behind for good.
type UploadObject struct {
	// Path is the media row's file_path once Adopt commits.
	Path string

	reservation string
	previous    []scheduledDelete
}

type scheduledDelete struct {
	key string
	at  time.Time
}

// ReserveUploadObject names a new object for an upload the server writes.
func ReserveUploadObject(ctx context.Context, db bun.IDB, storage mediastore.BlobStorage, media models.MediaAttachment) (mediastore.SealedKey, *UploadObject, error) {
	key := mediastore.NewSealedKey(media.OriginalFilename)
	reservation, err := deleteObjectAt(ctx, db, key.String(), time.Now().UTC().Add(AbandonedUploadAge))
	if err != nil {
		return key, nil, fmt.Errorf("reserve upload object: %w", err)
	}
	previous := filepath.Base(media.FilePath)
	object := &UploadObject{Path: key.String(), reservation: reservation, previous: []scheduledDelete{{key: previous}}}
	if _, writable := mediastore.NeedsSeal(storage, media); writable {
		// Its signed URL can create the object again until it expires.
		object.previous = append(object.previous, scheduledDelete{key: previous, at: media.CreatedAt.Add(AbandonedUploadAge)})
	}
	return key, object, nil
}

// SealUpload returns an object that only the server can write, copying the
// incoming one if a client may still hold its URL. Check the returned object,
// not the incoming one, and record it with Adopt.
func SealUpload(ctx context.Context, db bun.IDB, storage mediastore.BlobStorage, media models.MediaAttachment) (*UploadObject, error) {
	incoming, writable := mediastore.NeedsSeal(storage, media)
	if !writable {
		return &UploadObject{Path: media.FilePath}, nil
	}
	key, object, err := ReserveUploadObject(ctx, db, storage, media)
	if err != nil {
		return nil, err
	}
	if err := storage.(mediastore.DirectUploadStorage).SealUpload(ctx, incoming, key, media.Size); err != nil {
		// Storage may still finish a copy that timed out here, so the object
		// keeps its full reservation instead of being deleted too early.
		return nil, err
	}
	return object, nil
}

// Adopt gives the object to the media row that the same transaction points at
// Path, and schedules the deletion of the object the row named before. It fails
// when cleanup ever claimed the object, also if that job was requeued since.
func (o *UploadObject) Adopt(ctx context.Context, tx bun.Tx) error {
	if o.reservation == "" {
		return nil
	}
	result, err := tx.NewDelete().Model((*models.Job)(nil)).
		Where("id = ? AND status = ? AND lease_generation = 0", o.reservation, jobregistry.StatusPending).Exec(ctx)
	if err != nil {
		return err
	}
	released, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if released != 1 {
		return errors.New("stored upload was already given up for cleanup")
	}
	for _, previous := range o.previous {
		if _, err := deleteObjectAt(ctx, tx, previous.key, previous.at); err != nil {
			return err
		}
	}
	return nil
}

// Discard deletes an unused object. Its cleanup job stays, due now, in case the
// deletion fails. After Adopt committed there is no cleanup job left, so it is
// always safe to call, also when the outcome of that commit is unknown.
func (o *UploadObject) Discard(ctx context.Context, db bun.IDB, storage mediastore.BlobStorage) {
	if o == nil || o.reservation == "" {
		return
	}
	cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), uploadObjectCleanupTimeout)
	defer cancel()
	result, err := db.NewUpdate().Model((*models.Job)(nil)).Set("run_at = ?", time.Now().UTC()).
		Where("id = ? AND status = ?", o.reservation, jobregistry.StatusPending).Exec(cleanupCtx)
	if err != nil {
		log.Printf("unused upload object stays until its scheduled cleanup: %v", err)
		return
	}
	if unused, err := result.RowsAffected(); err != nil || unused != 1 {
		return
	}
	if err := storage.Delete(cleanupCtx, filepath.Base(o.Path)); err != nil {
		log.Printf("unused upload object is left to its cleanup job: %v", err)
	}
}

// deleteObjectAt schedules one durable deletion; a zero time means now.
func deleteObjectAt(ctx context.Context, db bun.IDB, key string, at time.Time) (string, error) {
	payload, err := json.Marshal(jobregistry.StorageDeletePayload{Keys: []string{key}})
	if err != nil {
		return "", err
	}
	job, _, err := jobregistry.Enqueue(ctx, db, jobregistry.Spec{Type: jobregistry.TypeStorageDelete, Payload: string(payload), RunAt: at})
	if err != nil {
		return "", err
	}
	return job.ID, nil
}
