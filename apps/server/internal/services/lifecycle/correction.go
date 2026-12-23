package lifecycle

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

// Target identifies one place a post goes to: an account and the exact
// destination inside it.
type Target struct {
	SocialAccountID string `bun:"social_account_id"`
	TargetKey       string `bun:"target_key"`
}

// notSafeToSendAgain is true for a destination that is live, partly live, on
// its way, or whose outcome nobody confirmed. A second write there could post twice.
// A queued delivery of a failed destination was prepared but never sent.
const notSafeToSendAgain = `(
	original.status <> 'failed'
	OR EXISTS (SELECT 1 FROM rendition_segments AS segment
		WHERE segment.rendition_id = original.id AND segment.status = 'published')
	OR EXISTS (SELECT 1 FROM provider_deliveries AS delivery
		WHERE delivery.rendition_id = original.id AND delivery.state NOT IN ('queued', 'rejected')))`

// CorrectableTargets returns the failed destinations of a post that a corrected
// copy may send to. A destination OpenPost still retries by itself is not one.
func CorrectableTargets(ctx context.Context, db bun.IDB, publicationID string, now time.Time) (map[Target]bool, error) {
	var targets []Target
	if err := db.NewSelect().TableExpr("renditions AS original").
		Column("original.social_account_id", "original.target_key").
		Where("original.publication_id = ?", publicationID).
		Where("NOT "+notSafeToSendAgain).
		Where("NOT (original.error_retryable AND original.error_retry_at IS NOT NULL AND original.error_retry_at > ?)", now).
		Scan(ctx, &targets); err != nil {
		return nil, fmt.Errorf("load destinations to correct: %w", err)
	}
	result := make(map[Target]bool, len(targets))
	for _, target := range targets {
		result[target] = true
	}
	return result, nil
}

// CorrectedTargets maps each destination of a post to the corrected copy that
// took it over.
func CorrectedTargets(ctx context.Context, db bun.IDB, publicationID string) (map[Target]string, error) {
	var rows []struct {
		Target
		PublicationID string `bun:"publication_id"`
	}
	if err := db.NewSelect().TableExpr("renditions AS corrected").
		Column("corrected.social_account_id", "corrected.target_key", "corrected.publication_id").
		Join("JOIN publications AS correction ON correction.id = corrected.publication_id").
		Where("correction.corrects_publication_id = ?", publicationID).
		Order("correction.created_at ASC", "correction.id ASC").
		Scan(ctx, &rows); err != nil {
		return nil, fmt.Errorf("load corrected destinations: %w", err)
	}
	result := make(map[Target]string, len(rows))
	for _, row := range rows {
		result[row.Target] = row.PublicationID
	}
	return result, nil
}

// AlreadySentError names the networks a corrected copy must leave alone.
type AlreadySentError struct{ Platforms []string }

func (e *AlreadySentError) Error() string {
	return "this post corrects one that already went to " + strings.Join(e.Platforms, ", ")
}

// RequireNotAlreadySent refuses a corrected copy that would send to a destination
// any earlier version of the post reached or may have reached.
func RequireNotAlreadySent(ctx context.Context, db bun.IDB, publicationID string) error {
	var platforms []string
	if err := db.NewRaw(`WITH RECURSIVE source (id) AS (
			SELECT corrects_publication_id FROM publications
			WHERE id = ? AND corrects_publication_id IS NOT NULL
			UNION
			SELECT earlier.corrects_publication_id FROM publications AS earlier
			JOIN source ON source.id = earlier.id
			WHERE earlier.corrects_publication_id IS NOT NULL
		)
		SELECT DISTINCT original.platform FROM renditions AS original
		JOIN source ON source.id = original.publication_id
		JOIN renditions AS corrected ON corrected.publication_id = ?
			AND corrected.social_account_id = original.social_account_id
			AND corrected.target_key = original.target_key
			AND corrected.status <> 'published'
		WHERE `+notSafeToSendAgain+` ORDER BY original.platform`,
		publicationID, publicationID).Scan(ctx, &platforms); err != nil {
		return fmt.Errorf("check destinations already sent: %w", err)
	}
	if len(platforms) > 0 {
		return &AlreadySentError{Platforms: platforms}
	}
	return nil
}

// SettleCorrectedFailure takes the original out of the failed list once a corrected
// copy is on its way to every destination that failed.
func SettleCorrectedFailure(ctx context.Context, db bun.IDB, correctionID string, now time.Time) error {
	if _, err := db.NewUpdate().Model((*models.Publication)(nil)).ModelTableExpr("publications AS original").
		Set("failure_dismissed_at = COALESCE(original.failure_dismissed_at, ?)", now).
		Where("original.id = (SELECT corrects_publication_id FROM publications WHERE id = ?)", correctionID).
		Where("original.status = ?", models.PublicationStatusFailed).
		Where(`NOT EXISTS (SELECT 1 FROM renditions AS failed
			WHERE failed.publication_id = original.id AND failed.status = 'failed'
			AND NOT EXISTS (SELECT 1 FROM renditions AS corrected
				JOIN publications AS correction ON correction.id = corrected.publication_id
				WHERE correction.corrects_publication_id = original.id
				AND corrected.social_account_id = failed.social_account_id
				AND corrected.target_key = failed.target_key))`).
		Exec(ctx); err != nil {
		return fmt.Errorf("settle corrected failure: %w", err)
	}
	return nil
}
