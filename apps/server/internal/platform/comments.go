package platform

import (
	"strings"

	"github.com/openpost/backend/internal/textutil"
)

// MergeDuplicateComments collapses comments that share an identity within one
// poll, for example an Instagram reply returned both at top level and nested
// without its author. Ownership and the richer author, threading and capability
// metadata survive. identity maps a trimmed comment ID to its merge key.
func MergeDuplicateComments(comments []Comment, identity func(id string) string) []Comment {
	merged := make([]Comment, 0, len(comments))
	indexByKey := make(map[string]int, len(comments))
	for _, comment := range comments {
		id := strings.TrimSpace(comment.ID)
		if id == "" {
			continue
		}
		comment.ID = id
		key := identity(id)
		if idx, exists := indexByKey[key]; exists {
			merged[idx] = mergeCommentPair(merged[idx], comment)
			continue
		}
		indexByKey[key] = len(merged)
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
