package publisher

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/openpost/backend/internal/deliveryfailure"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/lifecycle"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/openpost/backend/internal/services/publishrecovery"
	"github.com/uptrace/bun"
)

// The worker decides whether a publish job runs again. Everything that
// decision means for the job's destinations is stored here, in the same
// transaction, so a destination never waits for a job that will not come.

// decodeDelivery reads a publish job that delivers a post. A reply job never
// owns its rendition's delivery state.
func decodeDelivery(jobType, jobPayload string) (payload publishJobPayload, delivers bool, err error) {
	if jobType != jobregistry.TypePublishPublication {
		return payload, false, nil
	}
	if err := json.Unmarshal([]byte(jobPayload), &payload); err != nil {
		return payload, false, err
	}
	return payload, payload.PublicationID != "" && payload.Action != publicationauth.ActionReply, nil
}

// ownedRenditions returns the destinations a job still owns.
func ownedRenditions(ctx context.Context, db bun.IDB, publicationID, jobID string) ([]models.Rendition, error) {
	receipts, err := publicationauth.JobTargets(ctx, db, publicationID, []string{jobID})
	if err != nil || len(receipts) == 0 {
		return nil, err
	}
	renditionIDs := make([]string, 0, len(receipts))
	for _, receipt := range receipts {
		renditionIDs = append(renditionIDs, receipt.RenditionID)
	}
	var renditions []models.Rendition
	err = db.NewSelect().Model(&renditions).
		Where("publication_id = ? AND id IN (?)", publicationID, bun.List(renditionIDs)).
		Order("position ASC", "id ASC").Scan(ctx)
	return renditions, err
}

// startedWrites returns this job's writes that reached the provider or may have.
func startedWrites(ctx context.Context, db bun.IDB, jobID string) ([]models.ProviderWriteAttempt, error) {
	var writes []models.ProviderWriteAttempt
	err := db.NewSelect().Model(&writes).Column("rendition_id", "status", "submission_state").
		Where("job_id = ? AND rendition_id IS NOT NULL", jobID).
		Where("status IN (?)", bun.List([]string{providerwrite.StatusSending, providerwrite.StatusAccepted, providerwrite.StatusAmbiguous})).
		Scan(ctx)
	return writes, err
}

// mayBeLive reports a destination whose provider never confirmed a write, or
// whose confirmation could not be stored. A thread that stopped after its first
// posts is not in doubt: those are stored as published.
func mayBeLive(rendition *models.Rendition, writes []models.ProviderWriteAttempt) bool {
	return rendition.ErrorCode == codeFinalizationPending || slices.ContainsFunc(writes, func(write models.ProviderWriteAttempt) bool {
		confirmed := write.Status == providerwrite.StatusAccepted && write.SubmissionState == string(platform.PublishSubmissionAccepted)
		return write.RenditionID == rendition.ID && !confirmed
	})
}

// UpdateJobRetryAt keeps the retry time shown for a destination aligned with
// the worker's final bounded and jittered run time. The worker calls it in the
// same transaction as its lease-fenced failure write, so a lost lease cannot
// change the retry time shown for a newer attempt. A job with several
// destinations wakes for the earliest, so they keep their own times.
func (s *Service) UpdateJobRetryAt(ctx context.Context, db bun.IDB, jobID, jobType, jobPayload string, retryAt time.Time) error {
	payload, delivers, err := decodeDelivery(jobType, jobPayload)
	if err != nil || !delivers {
		return err
	}
	renditionID := payload.RenditionID
	if renditionID == "" {
		owned, err := ownedRenditions(ctx, db, payload.PublicationID, jobID)
		if err != nil || len(owned) != 1 {
			return err
		}
		renditionID = owned[0].ID
	}
	for column, model := range map[string]any{"id": (*models.Rendition)(nil), "rendition_id": (*models.RenditionSegment)(nil)} {
		if _, err := db.NewUpdate().Model(model).Set("error_retry_at = ?", retryAt.UTC()).
			Where("? = ?", bun.Ident(column), renditionID).
			Where("status = ? AND error_retryable = ?", models.RenditionStatusFailed, true).
			Exec(ctx); err != nil {
			return err
		}
	}
	return nil
}

// LockEndedJob takes the locks SettleEndedJob needs before the worker locks
// the job row.
func (s *Service) LockEndedJob(ctx context.Context, db bun.IDB, jobType, jobPayload string) error {
	payload, delivers, err := decodeDelivery(jobType, jobPayload)
	if err != nil || !delivers {
		// A payload that cannot be read fails its job without a destination.
		return nil
	}
	if err := publishrecovery.LockPublication(ctx, db, payload.PublicationID); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	return nil
}

// SettleEndedJob stores that no automatic attempt follows for the
// destinations a job still owns: one that waited for a retry stops
// announcing it, and one that never got an outcome fails with the reason the
// job ended. The post's status and its author's notice follow from that.
func (s *Service) SettleEndedJob(ctx context.Context, db bun.IDB, jobID, jobType, jobPayload string, cause error) error {
	payload, delivers, err := decodeDelivery(jobType, jobPayload)
	if err != nil || !delivers {
		return nil
	}
	owned, err := ownedRenditions(ctx, db, payload.PublicationID, jobID)
	if err != nil || len(owned) == 0 {
		return err
	}
	writes, err := startedWrites(ctx, db, jobID)
	if err != nil {
		return err
	}
	var publication models.Publication
	if err := db.NewSelect().Model(&publication).Where("id = ?", payload.PublicationID).Scan(ctx); err != nil {
		return err
	}
	settled := false
	for _, rendition := range owned {
		failure, final := finalFailure(&rendition, writes, cause)
		if !final {
			continue
		}
		if rendition.Status != models.RenditionStatusFailed {
			if err := recordFinalFailure(ctx, db, &publication, &rendition, failure); err != nil {
				return err
			}
		}
		if err := storeFinalFailure(ctx, db, rendition.ID, failure.Named(rendition.Platform)); err != nil {
			return err
		}
		settled = true
	}
	if !settled {
		return nil
	}
	_, err = s.finalizePublicationTx(ctx, db, &publication)
	return err
}

// finalFailure is what a destination ends with when its job does. A
// destination that already has its outcome keeps it.
func finalFailure(rendition *models.Rendition, writes []models.ProviderWriteAttempt, cause error) (failure Failure, final bool) {
	switch {
	case rendition.Status == models.RenditionStatusScheduled || rendition.Status == models.RenditionStatusPublishing:
		failure = jobFailure(cause)
	case rendition.Status == models.RenditionStatusFailed && rendition.ErrorRetryable:
		failure = Failure{Kind: rendition.ErrorKind, Code: rendition.ErrorCode, HTTPStatus: rendition.ErrorHTTPStatus, Action: rendition.ErrorAction, Retryable: true}
	default:
		return failure, false
	}
	if mayBeLive(rendition, writes) {
		return deliveryfailure.Unconfirmed(), true
	}
	return failure.GaveUp(), true
}

// jobFailure is the reason a job reports for its end.
func jobFailure(cause error) Failure {
	var directed *RetryableError
	if errors.As(cause, &directed) {
		return directed.Failure
	}
	return deliveryfailure.Classify(cause)
}

func storeFinalFailure(ctx context.Context, db bun.IDB, renditionID string, failure Failure) error {
	now := time.Now().UTC()
	if _, err := setDeliveryFailure(db.NewUpdate().Model((*models.Rendition)(nil)), failure, now).
		Where("id = ?", renditionID).Exec(ctx); err != nil {
		return err
	}
	_, err := setDeliveryFailure(db.NewUpdate().Model((*models.RenditionSegment)(nil)), failure, now).
		Where("rendition_id = ?", renditionID).
		Where("status = ? OR (status = ? AND error_retryable = ?)", models.RenditionStatusPublishing, models.RenditionStatusFailed, true).
		Exec(ctx)
	return err
}

func recordFinalFailure(ctx context.Context, db bun.IDB, publication *models.Publication, rendition *models.Rendition, failure Failure) error {
	_, err := lifecycle.NewService(db).Record(ctx, lifecycle.EventInput{
		WorkspaceID: publication.WorkspaceID, PublicationID: publication.ID, RenditionID: rendition.ID,
		Type: lifecycle.EventFailed, Status: lifecycle.StatusFailed, Message: "rendition publish failed",
		Metadata: map[string]any{"platform": rendition.Platform, "error_kind": failure.Kind, "error_code": failure.Code, "retryable": false},
	})
	return err
}
