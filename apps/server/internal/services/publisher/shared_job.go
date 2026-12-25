package publisher

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/deliveryfailure"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/uptrace/bun"
)

// Releases up to 9.35 queued one job for all destinations of a post. Such a
// job names no rendition. When a worker claims one, it keeps a single
// destination, the one its provider already holds if there is one, because a
// started delivery is tied to the job of its receipt. Every other destination
// moves to its own job.

// publishSharedJob splits a shared job and delivers what it keeps. Only a job
// with several destinations at their providers keeps more than one.
func (s *Service) publishSharedJob(ctx context.Context, payload publishJobPayload) error {
	kept, err := s.splitSharedJob(ctx, payload)
	if err != nil {
		return err
	}
	if len(kept) == 0 {
		// Either everything is settled and only the post's status is left, or
		// the authorization is missing, which the preflight explains.
		return s.publishDestination(ctx, payload)
	}
	results := make([]error, 0, len(kept))
	for _, rendition := range kept {
		payload.RenditionID = rendition.ID
		results = append(results, s.publishDestination(ctx, payload))
	}
	return soonestContinuation(results)
}

// splitSharedJob gives destinations their own jobs and returns the ones this
// job keeps. A job left with one destination names it in the same commit, so
// neither this release nor an older one can send a moved destination again.
func (s *Service) splitSharedJob(ctx context.Context, payload publishJobPayload) (kept []models.Rendition, err error) {
	execution, ok := providerwrite.JobExecutionFromContext(ctx)
	if !ok || payload.PublicationID == "" {
		return nil, nil
	}
	err = s.publicationTx(ctx, payload.PublicationID, func(ctx context.Context, tx bun.Tx) error {
		receipts, err := publicationauth.JobTargets(ctx, tx, payload.PublicationID, []string{execution.ID})
		if err != nil {
			return err
		}
		renditionIDs := make([]string, 0, len(receipts))
		for _, receipt := range receipts {
			renditionIDs = append(renditionIDs, receipt.RenditionID)
		}
		renditions, err := loadDeliverableRenditions(ctx, tx, payload.PublicationID, renditionIDs)
		if err != nil || len(renditions) == 0 {
			return err
		}
		started, err := startedWrites(ctx, tx, execution.ID)
		if err != nil {
			return err
		}
		var moving []models.Rendition
		kept, moving = chooseKept(renditions, started)
		if len(kept) == 1 {
			if err := nameDestination(ctx, tx, execution.ID, payload, kept[0].ID); err != nil {
				return err
			}
		}
		return moveDestinations(ctx, tx, payload, moving, receipts)
	})
	return kept, err
}

func chooseKept(renditions []models.Rendition, started []models.ProviderWriteAttempt) (kept, moving []models.Rendition) {
	for _, rendition := range renditions {
		if slices.ContainsFunc(started, func(write models.ProviderWriteAttempt) bool { return write.RenditionID == rendition.ID }) {
			kept = append(kept, rendition)
		} else {
			moving = append(moving, rendition)
		}
	}
	if len(kept) == 0 {
		// The job runs now, so it keeps the destination that is due first.
		slices.SortStableFunc(moving, func(a, b models.Rendition) int { return a.ErrorRetryAt.Compare(b.ErrorRetryAt) })
		return moving[:1], moving[1:]
	}
	return kept, moving
}

// moveDestinations gives each destination its own job and authorizes that job
// for what the author already confirmed.
func moveDestinations(ctx context.Context, tx bun.Tx, payload publishJobPayload, moving []models.Rendition, receipts []models.PublicationAuthorization) error {
	if len(moving) == 0 {
		return nil
	}
	batchID := uuid.NewString()
	jobIDs := make(map[string]string, len(moving))
	for _, rendition := range moving {
		jobID, err := enqueueSplitDestination(ctx, tx, payload, rendition, batchID)
		if err != nil {
			return err
		}
		jobIDs[rendition.ID] = jobID
	}
	return publicationauth.Reassign(ctx, tx, receipts, batchID, jobIDs)
}

// nameDestination turns a shared job into the job of one destination.
func nameDestination(ctx context.Context, tx bun.Tx, jobID string, payload publishJobPayload, renditionID string) error {
	encoded, err := splitPayload(payload, renditionID, payload.AuthorizationBatchID)
	if err != nil {
		return err
	}
	return jobregistry.ReplacePayload(ctx, tx, jobID, jobregistry.TypePublishPublication, encoded)
}

func splitPayload(payload publishJobPayload, renditionID, batchID string) (string, error) {
	encoded, err := json.Marshal(map[string]string{
		"publication_id":             payload.PublicationID,
		"rendition_id":               renditionID,
		"authorization_batch_id":     batchID,
		"authorization_scheduled_at": payload.AuthorizationScheduledAt,
		"readiness_intent":           payload.ReadinessIntent,
	})
	return string(encoded), err
}

func enqueueSplitDestination(ctx context.Context, tx bun.Tx, payload publishJobPayload, rendition models.Rendition, batchID string) (string, error) {
	encoded, err := splitPayload(payload, rendition.ID, batchID)
	if err != nil {
		return "", err
	}
	runAt := time.Now().UTC()
	if rendition.ErrorRetryAt.After(runAt) {
		runAt = rendition.ErrorRetryAt
	}
	job, _, err := jobregistry.Enqueue(ctx, tx, jobregistry.Spec{Type: jobregistry.TypePublishPublication, Payload: encoded, RunAt: runAt})
	if err != nil {
		return "", err
	}
	return job.ID, nil
}

// soonestContinuation combines what several destinations report into the
// result of the one job they share. The job wakes for the earliest of them. A
// delivery the provider still holds comes first, because checking it does not
// use up the job's attempts.
func soonestContinuation(results []error) error {
	var waiting []*RetryableError
	var others []error
	for _, result := range results {
		var directed *RetryableError
		if errors.As(result, &directed) {
			waiting = append(waiting, directed)
		} else {
			others = append(others, result)
		}
	}
	if len(waiting) == 0 {
		return errors.Join(others...)
	}
	delay := func(result *RetryableError) time.Duration {
		if result.Failure.RetryAfter > 0 {
			return result.Failure.RetryAfter
		}
		return deliveryfailure.RetryDelay(1, 0, 0)
	}
	soonest := delay(slices.MinFunc(waiting, func(a, b *RetryableError) int { return cmp.Compare(delay(a), delay(b)) }))
	next := waiting[0]
	if index := slices.IndexFunc(waiting, func(result *RetryableError) bool { return result.Failure.AwaitsProvider() }); index >= 0 {
		next = waiting[index]
	}
	next.Failure.RetryAfter = soonest
	return errors.Join(append([]error{next}, others...)...)
}
