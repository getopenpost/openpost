package providerwrite

import (
	"context"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/uptrace/bun"
)

// CorrectRefusal turns a recorded refusal into the acceptance it really was.
// Every other path settles only attempts that still wait for an outcome. Call it
// with proof that the post is live, under the publication's lock.
func CorrectRefusal(ctx context.Context, tx bun.Tx, attemptID string, result platform.PublishResult, now time.Time) error {
	var attempt models.ProviderWriteAttempt
	if err := tx.NewUpdate().Model(&attempt).
		Set("status = ?", StatusAccepted).
		Set("submission_state = ?", result.SubmissionState).
		Set("provider_state = ?", result.ProviderState).
		Set("retry_safety = ?", platform.PublishRetryNever).
		Set("external_id = ?", result.ExternalID).
		Set("external_url = ?", result.ExternalURL).
		Set("safe_error_class = '', safe_error_code = '', error_http_status = 0, media_failure = NULL").
		Set("reconcile_after = NULL").
		Set("completed_at = ?", now).
		Set("updated_at = ?", now).
		Where("id = ? AND status = ?", attemptID, StatusDefiniteFailure).
		Returning("*").Scan(ctx); err != nil {
		return err
	}
	// A later refused send may be the current attempt. The live one replaces
	// it, because it is what the destination now shows.
	_, err := tx.NewUpdate().Model((*models.ProviderDelivery)(nil)).
		Set("state = ?", DeliveryLive).
		Set("terminal_reason = ''").
		Set("current_attempt_id = ?", attempt.ID).
		Set("current_attempt_number = ?", attempt.AttemptNumber).
		Set("current_attempt_created_at = ?", attempt.CreatedAt).
		Set("external_id = ?", attempt.ExternalID).
		Set("external_url = ?", attempt.ExternalURL).
		Set("retry_safety = ?", attempt.RetrySafety).
		Set("safe_error_class = '', safe_error_code = '', error_http_status = 0, media_failure = NULL").
		Set("last_reconciled_at = ?", now).
		Set("next_reconciliation_at = NULL").
		Set("updated_at = ?", now).
		Where("rendition_id = ? AND target_key = ?", attempt.RenditionID, attempt.TargetKey).
		Exec(ctx)
	return err
}
