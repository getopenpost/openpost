package medialifecycle

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/uptrace/bun"
)

// OpenReviewRef describes an open review snapshot that still displays a file.
type OpenReviewRef struct {
	ReviewID      string
	PublicationID string
	Label         string
}

type openReviewRow struct {
	ID            string `bun:"id"`
	PublicationID string `bun:"publication_id"`
	Label         string `bun:"label"`
	SnapshotJSON  string `bun:"snapshot_json"`
}

type reviewSnapshotDocument struct {
	Media      []reviewSnapshotMedia     `json:"media"`
	Segments   []reviewSnapshotSegment   `json:"segments"`
	Renditions []reviewSnapshotRendition `json:"renditions"`
}

type reviewSnapshotRendition struct {
	Settings map[string]any          `json:"settings"`
	Media    []reviewSnapshotMedia   `json:"media"`
	Segments []reviewSnapshotSegment `json:"segments"`
}

type reviewSnapshotSegment struct {
	Settings    map[string]any        `json:"settings"`
	Media       []reviewSnapshotMedia `json:"media"`
	OutputMedia []reviewSnapshotMedia `json:"output_media"`
}

type reviewSnapshotMedia struct {
	ID       string         `json:"id"`
	Settings map[string]any `json:"settings"`
}

// OpenReviewMediaReferences returns the open review snapshots in workspaceID
// that still reference each candidate media ID. A review snapshot stays
// protected while its review link can still be opened (not revoked, completed,
// or expired, and still the post's current non-updating version) or while a
// named-reviewer request is still pending.
func OpenReviewMediaReferences(
	ctx context.Context,
	db bun.IDB,
	workspaceID string,
	candidateIDs []string,
	now time.Time,
) (map[string][]OpenReviewRef, error) {
	candidateIDs = uniqueIDs(candidateIDs)
	out := make(map[string][]OpenReviewRef)
	if len(candidateIDs) == 0 {
		return out, nil
	}
	var rows []openReviewRow
	err := db.NewRaw(`
		SELECT pr.id, pr.publication_id, LEFT(COALESCE(NULLIF(BTRIM(p.source_text), ''), p.title), 100) AS label, pr.snapshot_json
		FROM publication_reviews pr
		JOIN publications p ON p.review_id = pr.id
		LEFT JOIN review_links rl ON rl.id = pr.link_id
		WHERE pr.workspace_id = ?
		  AND pr.snapshot_json <> '{}'::jsonb
		  AND p.review_epoch = pr.epoch
		  AND (
			(pr.link_id IS NOT NULL AND p.review_state <> 'needs_review'
				AND rl.revoked_at IS NULL AND rl.completed_at IS NULL AND rl.expires_at > ?)
			OR (pr.link_id IS NULL AND pr.decision = '' AND p.review_state = 'pending')
		  )
	`, workspaceID, now.UTC()).Scan(ctx, &rows)
	if err != nil {
		return nil, fmt.Errorf("load open review snapshots: %w", err)
	}
	if len(rows) == 0 {
		return out, nil
	}
	candidateSet := make(map[string]struct{}, len(candidateIDs))
	for _, id := range candidateIDs {
		candidateSet[id] = struct{}{}
	}
	for _, row := range rows {
		ids, err := reviewSnapshotMediaIDs(row.SnapshotJSON)
		if err != nil {
			return nil, fmt.Errorf("decode review snapshot %s media references: %w", row.ID, err)
		}
		for _, id := range ids {
			if _, wanted := candidateSet[id]; wanted {
				out[id] = append(out[id], OpenReviewRef{
					ReviewID:      row.ID,
					PublicationID: row.PublicationID,
					Label:         row.Label,
				})
			}
		}
	}
	return out, nil
}

func (snapshot *protectionSnapshot) loadOpenReviews(
	ctx context.Context,
	tx bun.Tx,
	workspaceID string,
	candidateIDs []string,
	now time.Time,
) error {
	refs, err := OpenReviewMediaReferences(ctx, tx, workspaceID, candidateIDs, now)
	if err != nil {
		return err
	}
	for id := range refs {
		snapshot.referenced[id] = struct{}{}
	}
	return nil
}

func reviewSnapshotMediaIDs(raw string) ([]string, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, nil
	}
	var doc reviewSnapshotDocument
	if err := json.Unmarshal([]byte(raw), &doc); err != nil {
		return nil, err
	}
	ids := make([]string, 0)
	addID := func(id string) {
		if trimmed := strings.TrimSpace(id); trimmed != "" {
			ids = append(ids, trimmed)
		}
	}
	if err := collectReviewMedia(doc.Media, addID); err != nil {
		return nil, err
	}
	if err := collectReviewSegments(doc.Segments, addID); err != nil {
		return nil, err
	}
	for _, rendition := range doc.Renditions {
		if err := walkSettingMedia(rendition.Settings, addID); err != nil {
			return nil, err
		}
		if err := collectReviewMedia(rendition.Media, addID); err != nil {
			return nil, err
		}
		if err := collectReviewSegments(rendition.Segments, addID); err != nil {
			return nil, err
		}
	}
	return uniqueIDs(ids), nil
}

func collectReviewSegments(segments []reviewSnapshotSegment, visit func(string)) error {
	for _, segment := range segments {
		if err := walkSettingMedia(segment.Settings, visit); err != nil {
			return err
		}
		if err := collectReviewMedia(segment.Media, visit); err != nil {
			return err
		}
		if err := collectReviewMedia(segment.OutputMedia, visit); err != nil {
			return err
		}
	}
	return nil
}

func collectReviewMedia(items []reviewSnapshotMedia, visit func(string)) error {
	for _, item := range items {
		visit(item.ID)
		if err := walkSettingMedia(item.Settings, visit); err != nil {
			return err
		}
	}
	return nil
}
