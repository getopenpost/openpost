package dataretention

import (
	"context"
	"fmt"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

// LinkedInNameAge is how long a member's name, handle and picture stay.
// LinkedIn allows 24 hours; the last one is for the sweep that removes them.
const LinkedInNameAge = 23 * time.Hour

// ExpiringNames reports whether a network's names may only be kept for
// LinkedInNameAge. Nothing that outlives the comment may copy such a name.
func ExpiringNames(platform string) bool { return platform == "linkedin" }

// PurgeLinkedInNames blanks the names whose time is over, in one workspace or
// in all. The comments stay, and the Inbox asks for a name again when it shows one.
func PurgeLinkedInNames(ctx context.Context, db bun.IDB, now time.Time, workspaceID string) error {
	query := db.NewUpdate().Model((*models.EngagementItem)(nil)).
		Set("author_name = ''").Set("author_handle = ''").Set("author_avatar_url = ''").Set("author_known_until = NULL").
		Where("platform = 'linkedin' AND (author_name <> '' OR author_handle <> '' OR author_avatar_url <> '')").
		// Releases that did not store the time wrote the name when they saw the comment.
		Where("COALESCE(author_known_until, last_seen_at + ? * interval '1 second') <= ?", int64(LinkedInNameAge.Seconds()), now)
	if workspaceID != "" {
		query = query.Where("workspace_id = ?", workspaceID)
	}
	if _, err := query.Exec(ctx); err != nil {
		return fmt.Errorf("purge LinkedIn names: %w", err)
	}
	return purgeWebhookReceipts(ctx, db, "linkedin", now.Add(-LinkedInNameAge), workspaceID, "")
}
