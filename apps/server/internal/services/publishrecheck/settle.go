package publishrecheck

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/lifecycle"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/services/publishrecovery"
	"github.com/uptrace/bun"
)

// settle stores a post that proved to be live. Everything the record says about
// its destination changes in one transaction, and the post's own status is
// derived from its destinations as after any delivery. Corrected or resent
// copies are posts of their own and stay as they are.
func (s *Service) settle(ctx context.Context, attempt *models.ProviderWriteAttempt, found platform.PublishRecheck) (bool, error) {
	publishedAt := found.WrittenAt
	if publishedAt.IsZero() {
		publishedAt = attempt.SendingStartedAt
	}
	corrected := false
	err := s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if err := publishrecovery.LockPublication(ctx, tx, attempt.PublicationID); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return nil
			}
			return err
		}
		if err := providerwrite.RequireCurrentJobExecution(ctx, tx, ""); err != nil {
			return err
		}
		// The lookup took a while. Somebody may have retried or edited since.
		unchanged, err := s.candidates(tx).ColumnExpr("1").Where("attempt.id = ?", attempt.ID).Exists(ctx)
		if err != nil || !unchanged {
			return err
		}
		if taken, err := belongsToAnotherPost(ctx, tx, attempt, found.Result.ExternalID); err != nil || taken {
			return err
		}
		if err := providerwrite.CorrectRefusal(ctx, tx, attempt.ID, found.Result, s.now()); err != nil {
			return err
		}
		if err := s.publishRendition(ctx, tx, attempt, found.Result, publishedAt); err != nil {
			return err
		}
		corrected = true
		return s.refreshPublication(ctx, tx, attempt)
	})
	if err != nil {
		return false, fmt.Errorf("settle an Instagram post that is live: %w", err)
	}
	return corrected, nil
}

// belongsToAnotherPost catches two posts with one caption sent in the same
// seconds, of which only the other went live.
func belongsToAnotherPost(ctx context.Context, tx bun.Tx, attempt *models.ProviderWriteAttempt, externalID string) (bool, error) {
	if externalID == "" {
		return false, nil
	}
	return tx.NewSelect().Model((*models.Rendition)(nil)).
		Join("JOIN social_accounts AS account ON account.id = rendition.social_account_id").
		Where("account.platform = ? AND rendition.external_id = ? AND rendition.id <> ?", attempt.Provider, externalID, attempt.RenditionID).
		Exists(ctx)
}

// publishRendition shows the destination as published when it was sent. Later
// steps of a delivery, such as first comments and reposts, do not run: they
// would write to the network long after the post.
func (s *Service) publishRendition(ctx context.Context, tx bun.Tx, attempt *models.ProviderWriteAttempt, result platform.PublishResult, publishedAt time.Time) error {
	for column, model := range map[string]any{"id": (*models.Rendition)(nil), "rendition_id": (*models.RenditionSegment)(nil)} {
		if _, err := tx.NewUpdate().Model(model).
			Set("status = ?", models.RenditionStatusPublished).
			Set("external_id = ?", result.ExternalID).
			Set("external_url = ?", result.ExternalURL).
			Set("error_message = '', error_kind = '', error_code = '', error_http_status = 0, error_action = ''").
			Set("error_retryable = ?", false).
			Set("error_retry_at = NULL").
			// Readers take the publish time of a destination from here.
			Set("updated_at = ?", publishedAt).
			Where("? = ?", bun.Ident(column), attempt.RenditionID).
			Exec(ctx); err != nil {
			return err
		}
	}
	_, err := lifecycle.NewService(tx).Record(ctx, lifecycle.EventInput{
		WorkspaceID: attempt.WorkspaceID, PublicationID: attempt.PublicationID, RenditionID: attempt.RenditionID,
		Type: lifecycle.EventPublished, Status: lifecycle.StatusSucceeded, Message: "rendition published", CreatedAt: publishedAt,
		Metadata: map[string]any{"platform": attempt.Provider, "external_id": result.ExternalID, "external_url": result.ExternalURL},
	})
	return err
}

func (s *Service) refreshPublication(ctx context.Context, tx bun.Tx, attempt *models.ProviderWriteAttempt) error {
	state, err := lifecycle.LoadPublicationState(ctx, tx, attempt.PublicationID, "")
	if err != nil {
		return err
	}
	if _, err := tx.NewUpdate().Model((*models.Publication)(nil)).
		Set("status = ?", state.Status).
		Set("updated_at = ?", s.now()).
		Where("id = ?", attempt.PublicationID).
		Exec(ctx); err != nil {
		return err
	}
	// While another destination is still failed, the notice remains true.
	if s.notifications == nil || state.Status != models.PublicationStatusPublished {
		return nil
	}
	var notices []models.UserNotification
	if err := tx.NewSelect().Model(&notices).Column("user_id", "dedup_key").
		Where("workspace_id = ? AND type = ?", attempt.WorkspaceID, notifications.TypePublishFailed).
		Where("starts_with(dedup_key, ?)", "publication:"+attempt.PublicationID+":").
		Scan(ctx); err != nil {
		return err
	}
	for _, notice := range notices {
		if err := s.notifications.ResolveByDedupKeys(ctx, tx, []string{notice.UserID}, []string{notice.DedupKey},
			"Post published", "Instagram had published this post after all. You do not need to send it again."); err != nil {
			return err
		}
	}
	return nil
}
