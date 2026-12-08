package platform

import (
	"errors"
	"net/http"
	"strings"

	"github.com/openpost/backend/internal/textutil"
)

// Comment reads retain Meta recovery codes and treat unavailable targets as missing.
func metaCommentReadError(requestErr error) error {
	err := normalizeMetaPublishError(requestErr)
	var providerErr *HTTPError
	if errors.As(err, &providerErr) && providerErr.Code == metaUnavailableTargetCode {
		// A read cannot distinguish a missing target from one hidden by the provider.
		// Use unavailable-target backoff without changing publish rejection behavior.
		providerErr.StatusCode = http.StatusNotFound
	}
	return err
}

// mergeCollectedComments collapses duplicate provider comment IDs within a single
// poll (for example when Instagram returns a reply both at top level with `from`
// and nested under its parent's `replies` edge without `from` or `username`).
// Ownership and richer author/threading metadata are always preserved.
func mergeCollectedComments(comments []Comment) []Comment {
	merged := make([]Comment, 0, len(comments))
	indexByID := make(map[string]int, len(comments))
	for _, comment := range comments {
		id := strings.TrimSpace(comment.ID)
		if id == "" {
			continue
		}
		comment.ID = id
		if idx, exists := indexByID[id]; exists {
			merged[idx] = mergeCommentPair(merged[idx], comment)
			continue
		}
		indexByID[id] = len(merged)
		merged = append(merged, comment)
	}
	return merged
}

func mergeCommentPair(existing, candidate Comment) Comment {
	existing.ParentID = textutil.FirstNonEmpty(existing.ParentID, candidate.ParentID)
	existing.ConversationID = textutil.FirstNonEmpty(existing.ConversationID, candidate.ConversationID)
	existing.AuthorID = textutil.FirstNonEmpty(existing.AuthorID, candidate.AuthorID)
	existing.AuthorName = textutil.FirstNonEmpty(existing.AuthorName, candidate.AuthorName)
	existing.AuthorHandle = textutil.FirstNonEmpty(existing.AuthorHandle, candidate.AuthorHandle)
	existing.AuthorAvatarURL = textutil.FirstNonEmpty(existing.AuthorAvatarURL, candidate.AuthorAvatarURL)
	existing.Text = textutil.FirstNonEmpty(existing.Text, candidate.Text)
	existing.CreatedAt = textutil.FirstNonEmpty(existing.CreatedAt, candidate.CreatedAt)
	existing.UpdatedAt = textutil.FirstNonEmpty(existing.UpdatedAt, candidate.UpdatedAt)
	existing.IsOurs = existing.IsOurs || candidate.IsOurs
	existing.Hidden = existing.Hidden || candidate.Hidden
	existing.Deleted = existing.Deleted || candidate.Deleted
	existing.CanReply = existing.CanReply || candidate.CanReply
	existing.CanHide = existing.CanHide || candidate.CanHide
	existing.CanDelete = existing.CanDelete || candidate.CanDelete
	existing.CanLike = existing.CanLike || candidate.CanLike
	existing.CanUnlike = existing.CanUnlike || candidate.CanUnlike
	if !existing.LikeStateKnown && candidate.LikeStateKnown {
		existing.LikeStateKnown = true
		existing.Liked = candidate.Liked
	}
	if len(existing.Attachments) == 0 && len(candidate.Attachments) > 0 {
		existing.Attachments = candidate.Attachments
	}
	return existing
}
