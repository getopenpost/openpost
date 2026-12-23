package engagement

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/uptrace/bun"
)

type postMedia struct {
	OwnerID            string `bun:"owner_id"`
	MediaID            string `bun:"media_id"`
	MimeType           string `bun:"mime_type"`
	ThumbnailsJSON     string `bun:"thumbnails"`
	ThumbnailObjectKey string `bun:"thumbnail_object_key"`
}

// loadPostThumbnails returns the first picture of each rendition and publication, keyed by owner.
// A rendition only has its own media when an account overrides the shared post.
func (s *Service) loadPostThumbnails(ctx context.Context, renditionIDs, publicationIDs []string) (map[string]string, error) {
	result := map[string]string{}
	if len(publicationIDs) == 0 {
		return result, nil
	}
	for _, source := range []struct {
		owner, segments, media, segmentColumn string
		ids                                   []string
	}{
		{"publication_id", "publication_segments", "publication_segment_media", "segment_id", publicationIDs},
		{"rendition_id", "rendition_segments", "rendition_segment_media", "rendition_segment_id", renditionIDs},
	} {
		var rows []postMedia
		err := s.db.NewSelect().
			TableExpr("? AS seg", bun.Ident(source.segments)).
			Join("JOIN ? AS sm ON sm.? = seg.id", bun.Ident(source.media), bun.Ident(source.segmentColumn)).
			Join("JOIN media_attachments AS m ON m.id = sm.media_id AND m.trashed_at IS NULL").
			DistinctOn("seg.?", bun.Ident(source.owner)).
			ColumnExpr("seg.? AS owner_id, m.id AS media_id, m.mime_type, COALESCE(m.thumbnails::text, '') AS thumbnails, m.thumbnail_object_key", bun.Ident(source.owner)).
			Where("seg.? IN (?)", bun.Ident(source.owner), bun.List(source.ids)).
			OrderExpr("seg.?, seg.position, sm.display_order", bun.Ident(source.owner)).
			Scan(ctx, &rows)
		if err != nil {
			return nil, fmt.Errorf("load engagement post pictures: %w", err)
		}
		for _, row := range rows {
			if url := row.thumbnailURL(); url != "" {
				result[row.OwnerID] = url
			}
		}
	}
	return result, nil
}

func (m postMedia) thumbnailURL() string {
	var sizes struct {
		SM string `json:"sm"`
	}
	switch {
	case json.Unmarshal([]byte(m.ThumbnailsJSON), &sizes) == nil && sizes.SM != "":
		return "/media/" + m.MediaID + "/thumb/sm"
	case m.ThumbnailObjectKey != "":
		return "/media/" + m.MediaID + "/poster"
	case strings.HasPrefix(m.MimeType, "image/"):
		return "/media/" + m.MediaID
	default:
		return ""
	}
}
