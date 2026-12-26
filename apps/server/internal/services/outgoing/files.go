package outgoing

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/settingx"
	"github.com/uptrace/bun"
)

// settingFiles are the settings that name another stored file a post sends.
var settingFiles = []string{"caption_media_id", "cover_media_id", "thumbnail_media_id"}

// FileProblem says why a stored file cannot go out, or "" when it can.
func FileProblem(file models.MediaAttachment) string {
	switch {
	case !file.TrashedAt.IsZero():
		return "The " + FileKind(file) + " for this post is in Trash. Restore it in the Media Library before publishing."
	case strings.HasPrefix(file.FileHash, "pending:"):
		return "The " + FileKind(file) + " for this post has not finished uploading. Wait for it or upload it again."
	}
	return ""
}

func FileKind(file models.MediaAttachment) string {
	switch {
	case strings.HasPrefix(file.MimeType, "video/"):
		return "video"
	case strings.HasPrefix(file.MimeType, "image/"):
		return "image"
	}
	return "file"
}

// FileIDs are the stored files the settings of a post name. A cover can also
// be a web address, which no stored file backs.
func FileIDs(settings map[string]any) map[string]string {
	files := map[string]string{}
	for _, key := range settingFiles {
		if id := strings.TrimSpace(settingx.String(settings, key)); id != "" && !strings.HasPrefix(id, "https://") {
			files[key] = id
		}
	}
	return files
}

// FileProblems says what is wrong with the files of a workspace, by ID.
func FileProblems(ctx context.Context, db bun.IDB, workspaceID string, ids []string) (map[string]string, error) {
	problems := map[string]string{}
	if len(ids) == 0 {
		return problems, nil
	}
	for _, id := range ids {
		problems[id] = "A file chosen in this post's settings is missing. Choose another one."
	}
	var files []models.MediaAttachment
	if err := db.NewSelect().Model(&files).Column("id", "mime_type", "file_hash", "trashed_at").
		Where("workspace_id = ?", workspaceID).Where("id IN (?)", bun.List(slices.Compact(slices.Sorted(slices.Values(ids))))).
		Scan(ctx); err != nil {
		return nil, fmt.Errorf("load files chosen in settings: %w", err)
	}
	for _, file := range files {
		problems[file.ID] = FileProblem(file)
	}
	return problems, nil
}
