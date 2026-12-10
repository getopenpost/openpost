package publicationauth

import (
	"context"

	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

// Review scope is what a review-only approver may read in a workspace: the posts
// sent to them for review, whether still waiting or already decided, plus posts
// that are scheduled, being published or published. Drafts, ready and failed
// posts stay private unless they were sent to that client. Every read a
// review-only approver can reach goes through the functions in this file, so the
// rule is stated once.

// reviewScopeStatuses are the statuses anyone confined to review may read.
// Publishing sits between scheduled and published, so a scheduled post does
// not vanish for the minute it is going out.
var reviewScopeStatuses = []string{
	models.PublicationStatusScheduled,
	models.PublicationStatusPublishing,
	models.PublicationStatusPublished,
}

// reviewScopePublicationSQL takes the publication id expression, the visible
// statuses and the reviewer's user id.
const reviewScopePublicationSQL = `EXISTS (
	SELECT 1 FROM publications AS scope_publication
	WHERE scope_publication.id = ?
	AND (
		scope_publication.status IN (?)
		OR EXISTS (
			SELECT 1 FROM publication_reviews AS scope_review
			WHERE scope_review.publication_id = scope_publication.id AND scope_review.reviewer_id = ?
		)
	)
)`

// ScopeToReviewer narrows a query to the publications in the reviewer's review
// scope. publicationID is the SQL expression that names the publication id in
// that query, for example "publication.id".
func ScopeToReviewer(query *bun.SelectQuery, publicationID, reviewerID string) *bun.SelectQuery {
	return query.Where(reviewScopePublicationSQL, bun.Safe(publicationID), bun.List(reviewScopeStatuses), reviewerID)
}

// PublicationInReviewScope reports whether one publication is in the
// reviewer's review scope.
func PublicationInReviewScope(ctx context.Context, db bun.IDB, publicationID, reviewerID string) (bool, error) {
	return ScopeToReviewer(db.NewSelect().TableExpr("publications AS publication").Where("publication.id = ?", publicationID), "publication.id", reviewerID).Exists(ctx)
}

// MediaInReviewScope reports whether a media file is attached to a publication
// in the reviewer's review scope, or appears in a version that was submitted
// to that reviewer. The second case keeps a submitted version viewable after
// the author replaces its media in the live post.
func MediaInReviewScope(ctx context.Context, db bun.IDB, workspaceID, mediaID, reviewerID string) (bool, error) {
	attached := db.NewSelect().TableExpr("publications AS publication").
		Where("publication.workspace_id = ?", workspaceID).
		Where(`publication.id IN (
			SELECT asset.publication_id FROM publication_assets AS asset WHERE asset.media_id = ?
			UNION ALL
			SELECT segment.publication_id FROM publication_segment_media AS segment_media
				JOIN publication_segments AS segment ON segment.id = segment_media.segment_id
				WHERE segment_media.media_id = ?
			UNION ALL
			SELECT rendition.publication_id FROM rendition_media
				JOIN renditions AS rendition ON rendition.id = rendition_media.rendition_id
				WHERE rendition_media.media_id = ?
			UNION ALL
			SELECT rendition.publication_id FROM rendition_segment_media
				JOIN rendition_segments AS rendition_segment ON rendition_segment.id = rendition_segment_media.rendition_segment_id
				JOIN renditions AS rendition ON rendition.id = rendition_segment.rendition_id
				WHERE rendition_segment_media.media_id = ?
		)`, mediaID, mediaID, mediaID, mediaID)
	visible, err := ScopeToReviewer(attached, "publication.id", reviewerID).Exists(ctx)
	if err != nil || visible {
		return visible, err
	}
	// A submitted version names its media by id anywhere in the stored post.
	return db.NewSelect().TableExpr("publication_reviews AS review").
		Where("review.workspace_id = ? AND review.reviewer_id = ?", workspaceID, reviewerID).
		Where("jsonb_path_exists(review.snapshot_json::jsonb, ?::jsonpath, jsonb_build_object('media', ?::text))", "$.**.id ? (@ == $media)", mediaID).
		Exists(ctx)
}
