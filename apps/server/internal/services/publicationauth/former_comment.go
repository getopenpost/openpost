package publicationauth

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"slices"

	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

// authoredSegment is one post of a destination. Posts that nobody edited
// since first comments became a setting carry the rows they had before, so
// what someone approved or scheduled then keeps its fingerprint.
type authoredSegment struct {
	models.RenditionSegment `bun:",extend"`

	FormerSettings string `bun:"former_settings,scanonly"`
	FormerComment  string `bun:"former_comment,scanonly"`
	FormerMedia    string `bun:"former_media,scanonly"`
}

type formerComment struct {
	Position    int             `json:"position"`
	Body        string          `json:"body"`
	Title       string          `json:"title"`
	Description string          `json:"description"`
	URL         string          `json:"url"`
	Settings    json.RawMessage `json:"settings"`
}

func loadAuthoredSegments(ctx context.Context, db bun.IDB, renditionIDs []string) ([]authoredSegment, error) {
	var segments []authoredSegment
	if err := db.NewSelect().Model(&segments).
		ColumnExpr("?TableColumns").
		ColumnExpr("COALESCE(former.settings_json::text, '') AS former_settings, COALESCE(former.comment_json::text, '') AS former_comment, COALESCE(former.media_json::text, '') AS former_media").
		Join("LEFT JOIN former_first_comments AS former ON former.rendition_segment_id = ?TableAlias.id").
		Where("?TableAlias.rendition_id IN (?)", bun.List(renditionIDs)).
		OrderExpr("?TableAlias.rendition_id ASC, ?TableAlias.position ASC, ?TableAlias.id ASC").
		Scan(ctx); err != nil {
		return nil, fmt.Errorf("load authorization segments: %w", err)
	}
	return segments, nil
}

// withFormerComments puts moved first comments back where they were.
func withFormerComments(segments []authoredSegment, media map[string][]renditionMediaRow) ([]authoredSegment, map[string][]renditionMediaRow, error) {
	if !slices.ContainsFunc(segments, func(segment authoredSegment) bool { return segment.FormerComment != "" }) {
		return segments, media, nil
	}
	former, formerMedia := slices.Clone(segments), maps.Clone(media)
	for i, segment := range segments {
		if segment.FormerComment == "" {
			continue
		}
		var comment formerComment
		var files []renditionMediaRow
		if err := json.Unmarshal([]byte(segment.FormerComment), &comment); err != nil {
			return nil, nil, fmt.Errorf("decode former first comment: %w", err)
		}
		if err := json.Unmarshal([]byte(segment.FormerMedia), &files); err != nil {
			return nil, nil, fmt.Errorf("decode former first comment media: %w", err)
		}
		former[i].SettingsJSON = segment.FormerSettings
		id := segment.ID + ":first_comment"
		formerMedia[id] = files
		former = append(former, authoredSegment{RenditionSegment: models.RenditionSegment{
			ID: id, Position: comment.Position, Body: comment.Body, Title: comment.Title,
			Description: comment.Description, URL: comment.URL, SettingsJSON: string(comment.Settings),
		}})
	}
	slices.SortStableFunc(former, func(a, b authoredSegment) int { return cmp.Compare(a.Position, b.Position) })
	return former, formerMedia, nil
}
