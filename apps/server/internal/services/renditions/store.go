package renditions

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/posttext"
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/openpost/backend/internal/services/publications"
	"github.com/uptrace/bun"
)

// Load reads a post with its shared content and every account's version.
func Load(ctx context.Context, db bun.IDB, publication *models.Publication) (*Post, error) {
	post := &Post{Publication: *publication}
	var sources []models.PublicationSegment
	if err := db.NewSelect().Model(&sources).Where("publication_id = ?", publication.ID).Order("position ASC").Scan(ctx); err != nil {
		return nil, fmt.Errorf("load post content: %w", err)
	}
	var sourceMedia []models.PublicationSegmentMedia
	if len(sources) > 0 {
		if err := db.NewSelect().Model(&sourceMedia).
			Where("segment_id IN (?)", bun.List(ids(sources, func(row models.PublicationSegment) string { return row.ID }))).
			Order("display_order ASC").Scan(ctx); err != nil {
			return nil, fmt.Errorf("load post media: %w", err)
		}
	}
	mediaBySource := groupBy(sourceMedia, func(row models.PublicationSegmentMedia) string { return row.SegmentID })
	for _, source := range sources {
		post.Sources = append(post.Sources, Source{PublicationSegment: source, Media: mediaBySource[source.ID]})
	}
	var variants []models.Rendition
	if err := db.NewSelect().Model(&variants).Where("publication_id = ?", publication.ID).Order("position ASC", "id ASC").Scan(ctx); err != nil {
		return nil, fmt.Errorf("load account versions: %w", err)
	}
	if len(variants) == 0 {
		return post, nil
	}
	var outputs []models.RenditionSegment
	if err := db.NewSelect().Model(&outputs).
		Where("rendition_id IN (?)", bun.List(ids(variants, func(row models.Rendition) string { return row.ID }))).
		Order("position ASC").Scan(ctx); err != nil {
		return nil, fmt.Errorf("load account posts: %w", err)
	}
	var outputMedia []models.RenditionSegmentMedia
	if len(outputs) > 0 {
		if err := db.NewSelect().Model(&outputMedia).
			Where("rendition_segment_id IN (?)", bun.List(ids(outputs, func(row models.RenditionSegment) string { return row.ID }))).
			Order("display_order ASC").Scan(ctx); err != nil {
			return nil, fmt.Errorf("load account media: %w", err)
		}
	}
	mediaByOutput := groupBy(outputMedia, func(row models.RenditionSegmentMedia) string { return row.RenditionSegmentID })
	outputsByVariant := groupBy(outputs, func(row models.RenditionSegment) string { return row.RenditionID })
	for _, row := range variants {
		variant := Variant{Rendition: row}
		for _, output := range outputsByVariant[row.ID] {
			variant.Outputs = append(variant.Outputs, Output{RenditionSegment: output, Media: mediaByOutput[output.ID]})
		}
		post.Variants = append(post.Variants, variant)
	}
	return post, nil
}

func ids[T any](rows []T, id func(T) string) []string {
	values := make([]string, len(rows))
	for i, row := range rows {
		values[i] = id(row)
	}
	return values
}

func groupBy[T any](rows []T, key func(T) string) map[string][]T {
	groups := make(map[string][]T)
	for _, row := range rows {
		groups[key(row)] = append(groups[key(row)], row)
	}
	return groups
}

// Find returns the stored version for a destination. Versions from before
// destinations had a key belong to the account's own destination.
func (post *Post) Find(target Target, accounts map[string]models.SocialAccount) (int, bool) {
	index := slices.IndexFunc(post.Variants, func(variant Variant) bool {
		return variant.SocialAccountID == target.SocialAccountID &&
			publicationauth.RenditionTargetKey(variant.Rendition, accounts[variant.SocialAccountID]) == target.Key
	})
	return index, index >= 0
}

// Adopt gives a new version the identity of the stored one. Jobs, automations
// and analytics point at these IDs. Everything equal stays exactly as stored,
// because an approval covers the stored bytes.
func (variant *Variant) Adopt(stored Variant) {
	variant.ID, variant.CreatedAt = stored.ID, stored.CreatedAt
	variant.SettingsJSON = keepJSON(stored.SettingsJSON, variant.SettingsJSON)
	used := make([]bool, len(stored.Outputs))
	for i := range variant.Outputs {
		output := &variant.Outputs[i]
		index := -1
		for candidate, old := range stored.Outputs {
			if !used[candidate] && old.PublicationSegmentID == output.PublicationSegmentID {
				index, used[candidate] = candidate, true
				break
			}
		}
		if index < 0 {
			continue
		}
		previous := stored.Outputs[index]
		output.ID, output.CreatedAt = previous.ID, previous.CreatedAt
		output.SettingsJSON = keepJSON(previous.SettingsJSON, output.SettingsJSON)
		output.SourceOverridesJSON = keepJSON(previous.SourceOverridesJSON, output.SourceOverridesJSON)
		// Cards are redrawn only when what they show changes.
		output.Media = append(previous.Cards(), output.Media...)
		for m := range output.Media {
			item := &output.Media[m]
			if old := slices.IndexFunc(previous.Media, func(candidate models.RenditionSegmentMedia) bool { return candidate.MediaID == item.MediaID }); old >= 0 {
				item.SettingsJSON = keepJSON(previous.Media[old].SettingsJSON, item.SettingsJSON)
			}
		}
	}
}

// keepJSON returns the stored document when the new one means the same.
func keepJSON(stored, next string) string {
	if stored != "" && (isEmptyJSON(stored) && isEmptyJSON(next) || database.SameJSON(stored, next)) {
		return stored
	}
	return next
}

func isEmptyJSON(value string) bool {
	var decoded any
	if json.Unmarshal([]byte(value), &decoded) != nil {
		return false
	}
	switch decoded := decoded.(type) {
	case nil:
		return true
	case map[string]any:
		return len(decoded) == 0
	case []any:
		return len(decoded) == 0
	default:
		return false
	}
}

var (
	// ErrDeliveredRemoved is returned when an edit tries to remove a version that
	// has already been published or is currently being delivered.
	ErrDeliveredRemoved = errors.New("One account has already published this post, so it has to stay. Duplicate the post to make a different version.")             //nolint:staticcheck,revive // Shown to people as written.
	errDeliveredSource  = errors.New("One account has already published this part of the post, so it has to stay. Duplicate the post to make a different version.") //nolint:staticcheck,revive // Shown to people as written.
)

// Replace installs the wanted versions. Versions that a network already has
// are kept as they are: changing one here would not change the post out there,
// and a new one in its place would be published again.
func (post *Post) Replace(variants []Variant, accounts map[string]models.SocialAccount) error {
	kept := make([]bool, len(post.Variants))
	for i := range variants {
		index, found := post.Find(variants[i].Target(), accounts)
		if !found {
			continue
		}
		kept[index] = true
		if stored := post.Variants[index]; stored.Delivered() {
			stored.Position = variants[i].Position
			variants[i] = stored
			continue
		}
		variants[i].Adopt(post.Variants[index])
	}
	for i, stored := range post.Variants {
		if stored.Delivered() && !kept[i] {
			return publications.NewError(publications.ErrorInvalidLifecycleState, ErrDeliveredRemoved)
		}
	}
	post.Variants = variants
	return nil
}

// Merge installs only the given versions and leaves the others alone. New
// ones go last.
func (post *Post) Merge(variants []Variant, accounts map[string]models.SocialAccount) {
	position := 0
	for _, stored := range post.Variants {
		position = max(position, stored.Position+1)
	}
	for _, variant := range variants {
		index, found := post.Find(variant.Target(), accounts)
		if !found {
			variant.Position = position
			position++
			post.Variants = append(post.Variants, variant)
			continue
		}
		stored := post.Variants[index]
		if stored.Delivered() {
			continue
		}
		variant.Position = stored.Position
		variant.Adopt(stored)
		post.Variants[index] = variant
	}
}

// Removed lists the stored versions that are no longer part of the post.
func (post *Post) Removed(next *Post) []string {
	var removed []string
	for _, stored := range post.Variants {
		if !slices.ContainsFunc(next.Variants, func(variant Variant) bool { return variant.ID == stored.ID }) {
			removed = append(removed, stored.ID)
		}
	}
	return removed
}

// change is what differs in one table. Media rows are cleared by their owner
// before the new ones are written.
type change[T any] struct {
	write  []T
	remove []string
}

// changes is what separates a stored post from the wanted one.
type changes struct {
	sources      change[models.PublicationSegment]
	sourceMedia  change[models.PublicationSegmentMedia]
	variants     change[models.Rendition]
	variantMedia change[models.RenditionMedia]
	outputs      change[models.RenditionSegment]
	outputMedia  change[models.RenditionSegmentMedia]
	// altered versions existed before, and no longer match what was prepared
	// or tried for them.
	altered []string
}

// Save writes the difference between the stored post and the wanted one.
// Equal rows are left alone, together with uploads prepared for them.
func Save(ctx context.Context, tx bun.Tx, stored, next *Post, now time.Time) error {
	diff, err := compare(stored, next, now)
	if err != nil {
		return err
	}
	if err := diff.saveSources(ctx, tx); err != nil {
		return fmt.Errorf("save post content: %w", err)
	}
	if err := diff.saveVariants(ctx, tx); err != nil {
		return fmt.Errorf("save account versions: %w", err)
	}
	// Sources go last, because versions may still have pointed at them.
	if err := removeRows(ctx, tx, (*models.PublicationSegment)(nil), "id", diff.sources.remove); err != nil {
		return fmt.Errorf("remove post content: %w", err)
	}
	return nil
}

func compare(stored, next *Post, now time.Time) (*changes, error) {
	known := stored.mentions()
	for _, mentions := range next.mentions() {
		if err := posttext.RequireTrimmed(mentions, known...); err != nil {
			return nil, invalidErr(err)
		}
	}
	diff := &changes{}
	diff.compareSources(stored, next)
	diff.variants.remove = stored.Removed(next)
	storedVariants := map[string]Variant{}
	for _, variant := range stored.Variants {
		storedVariants[variant.ID] = variant
	}
	for _, id := range diff.variants.remove {
		if storedVariants[id].Delivered() {
			return nil, publications.NewError(publications.ErrorInvalidLifecycleState, ErrDeliveredRemoved)
		}
	}
	for i := range next.Variants {
		variant := &next.Variants[i]
		previous, exists := storedVariants[variant.ID]
		if exists && (previous.Delivered() || variant.Delivered()) {
			if deliveredUsesRemovedSource(stored, previous, diff.sources.remove) || deliveredUsesRemovedSource(stored, *variant, diff.sources.remove) {
				return nil, publications.NewError(publications.ErrorInvalidLifecycleState, errDeliveredSource)
			}
		}
		diff.compareVariant(previous, variant, exists, now)
	}
	return diff, nil
}

func deliveredUsesRemovedSource(stored *Post, variant Variant, removed []string) bool {
	if len(removed) == 0 {
		return false
	}
	for _, output := range variant.Outputs {
		if slices.Contains(removed, output.PublicationSegmentID) {
			return true
		}
		for _, override := range ReadSourceOverrides(output.SourceOverridesJSON) {
			if slices.Contains(removed, override.PublicationSegmentID) {
				return true
			}
		}
	}
	// A joined single-output rendition (1 output for >1 sources) can inherit
	// sources without listing each one in source_overrides, but only sources
	// that already existed when that delivered output was last written. A
	// thread part added after delivery was never part of it and remains removable.
	if !joins(len(variant.Outputs), len(stored.Sources)) {
		return false
	}
	output := variant.Outputs[0]
	cutoff := output.UpdatedAt
	if cutoff.IsZero() {
		cutoff = output.CreatedAt
	}
	if cutoff.IsZero() {
		cutoff = variant.CreatedAt
	}
	for _, source := range stored.Sources {
		if !slices.Contains(removed, source.ID) {
			continue
		}
		if !cutoff.IsZero() && !source.CreatedAt.IsZero() && source.CreatedAt.After(cutoff) {
			continue
		}
		return true
	}
	return false
}

func (diff *changes) compareSources(stored, next *Post) {
	previous := map[string]Source{}
	for _, source := range stored.Sources {
		previous[source.ID] = source
	}
	for _, source := range next.Sources {
		old, exists := previous[source.ID]
		delete(previous, source.ID)
		if row := source.PublicationSegment; !exists || !sameSource(old.PublicationSegment, row) {
			diff.sources.write = append(diff.sources.write, row)
		}
		if !exists && len(source.Media) == 0 || exists && sameRows(old.Media, source.Media) {
			continue
		}
		if exists {
			diff.sourceMedia.remove = append(diff.sourceMedia.remove, source.ID)
		}
		diff.sourceMedia.write = append(diff.sourceMedia.write, source.Media...)
	}
	for id := range previous {
		diff.sources.remove = append(diff.sources.remove, id)
	}
}

func sameSource(old, next models.PublicationSegment) bool {
	old.UpdatedAt, old.CreatedAt = next.UpdatedAt, next.CreatedAt
	return reflect.DeepEqual(old, next)
}

func sameRows[T any](old, next []T) bool {
	return len(old) == 0 && len(next) == 0 || reflect.DeepEqual(old, next)
}

func (diff *changes) compareVariant(previous Variant, next *Variant, exists bool, now time.Time) {
	if next.ID == "" {
		next.ID = uuid.NewString()
	}
	if next.CreatedAt.IsZero() {
		next.CreatedAt = now
	}
	changed, altered := compareRendition(previous.Rendition, next.Rendition)
	if changed || !exists {
		next.UpdatedAt = now
		diff.variants.write = append(diff.variants.write, next.Rendition)
	}

	outputsAltered, mediaChanged := diff.compareOutputs(previous.Outputs, next, now)
	if exists && (altered || outputsAltered) {
		diff.altered = append(diff.altered, next.ID)
	}
	if !exists {
		diff.variantMedia.write = append(diff.variantMedia.write, next.mediaRows()...)
		return
	}
	if mediaChanged {
		diff.variantMedia.remove = append(diff.variantMedia.remove, next.ID)
		diff.variantMedia.write = append(diff.variantMedia.write, next.mediaRows()...)
	}
}

// compareOutputs reports whether what an account's outputs publish changed, and
// whether the files they add up to may have.
func (diff *changes) compareOutputs(previous []Output, next *Variant, now time.Time) (altered, mediaChanged bool) {
	stored := map[string]Output{}
	for _, output := range previous {
		stored[output.ID] = output
	}
	for i := range next.Outputs {
		output := &next.Outputs[i]
		old, kept := stored[output.ID]
		delete(stored, output.ID)
		outputAltered, outputMediaChanged := diff.compareOutput(old, output, kept, next.ID, now)
		altered = altered || outputAltered || outputMediaChanged
		mediaChanged = mediaChanged || outputMediaChanged || !kept || old.Position != output.Position
	}
	for id, output := range stored {
		diff.outputs.remove = append(diff.outputs.remove, id)
		altered, mediaChanged = true, mediaChanged || len(output.Media) > 0
	}
	return altered, mediaChanged
}

// compareRendition reports whether an account's row changed at all, and whether
// what the account publishes changed. The order on the page and waiting for a
// time are not part of what it publishes.
func compareRendition(row, next models.Rendition) (changed, altered bool) {
	row.UpdatedAt, row.CreatedAt = next.UpdatedAt, next.CreatedAt
	if row.ScheduleOverride.Equal(next.ScheduleOverride) {
		row.ScheduleOverride = next.ScheduleOverride
	}
	changed = !reflect.DeepEqual(row, next)
	row.Position = next.Position
	if row.Status == models.RenditionStatusDraft || row.Status == models.RenditionStatusScheduled {
		row.Status = next.Status
	}
	return changed, !reflect.DeepEqual(row, next)
}

func (diff *changes) compareOutput(old Output, next *Output, exists bool, variantID string, now time.Time) (altered, mediaChanged bool) {
	next.RenditionID = variantID
	if next.ID == "" {
		next.ID = uuid.NewString()
	}
	if next.CreatedAt.IsZero() {
		next.CreatedAt = now
	}
	for i := range next.Media {
		next.Media[i].RenditionSegmentID = next.ID
	}
	row := old.RenditionSegment
	row.UpdatedAt, row.CreatedAt = next.UpdatedAt, next.CreatedAt
	if !exists || !reflect.DeepEqual(row, next.RenditionSegment) {
		if row.Status == models.RenditionStatusDraft || row.Status == models.RenditionStatusScheduled {
			row.Status = next.Status
		}
		altered = !exists || !reflect.DeepEqual(row, next.RenditionSegment)
		next.UpdatedAt = now
		diff.outputs.write = append(diff.outputs.write, next.RenditionSegment)
	}
	if exists && sameRows(old.Media, next.Media) {
		return altered, false
	}
	if exists {
		diff.outputMedia.remove = append(diff.outputMedia.remove, next.ID)
	}
	diff.outputMedia.write = append(diff.outputMedia.write, next.Media...)
	return altered, len(old.Media)+len(next.Media) > 0
}

// mediaRows lists every file a version sends once, in order.
func (variant Variant) mediaRows() []models.RenditionMedia {
	var rows []models.RenditionMedia
	seen := map[string]bool{}
	for _, output := range variant.Outputs {
		for _, media := range output.Media {
			if seen[media.MediaID] {
				continue
			}
			seen[media.MediaID] = true
			rows = append(rows, models.RenditionMedia{
				RenditionID: variant.ID, MediaID: media.MediaID, Role: media.Role, DisplayOrder: len(rows),
				AltText: media.AltText, ThumbnailTimestampMS: media.ThumbnailTimestampMS,
			})
		}
	}
	return rows
}

func (diff *changes) saveSources(ctx context.Context, tx bun.Tx) error {
	if err := writeRows(ctx, tx, diff.sources.write); err != nil {
		return err
	}
	if err := removeRows(ctx, tx, (*models.PublicationSegmentMedia)(nil), "segment_id", diff.sourceMedia.remove); err != nil {
		return err
	}
	return insertRows(ctx, tx, diff.sourceMedia.write)
}

func (diff *changes) saveVariants(ctx context.Context, tx bun.Tx) error {
	if err := removeRows(ctx, tx, (*models.Rendition)(nil), "id", diff.variants.remove); err != nil {
		return err
	}
	if len(diff.altered) > 0 {
		// These describe the previous version, which no longer exists.
		if _, err := tx.NewRaw(`WITH altered AS (SELECT unnest(ARRAY[?]::text[]) AS id),
			deliveries AS (DELETE FROM provider_deliveries WHERE rendition_id IN (SELECT id FROM altered)),
			media AS (DELETE FROM rendition_media_deliveries WHERE rendition_id IN (SELECT id FROM altered)),
			receipts AS (DELETE FROM telegram_publish_receipts WHERE rendition_id IN (SELECT id FROM altered)),
			comments AS (DELETE FROM former_first_comments WHERE rendition_segment_id IN (SELECT id FROM rendition_segments WHERE rendition_id IN (SELECT id FROM altered)))
			DELETE FROM provider_write_attempts WHERE rendition_id IN (SELECT id FROM altered)`, bun.List(diff.altered)).Exec(ctx); err != nil {
			return err
		}
	}
	if err := writeRows(ctx, tx, diff.variants.write); err != nil {
		return err
	}
	if err := removeRows(ctx, tx, (*models.RenditionSegment)(nil), "id", diff.outputs.remove); err != nil {
		return err
	}
	if err := writeRows(ctx, tx, diff.outputs.write); err != nil {
		return err
	}
	if err := removeRows(ctx, tx, (*models.RenditionSegmentMedia)(nil), "rendition_segment_id", diff.outputMedia.remove); err != nil {
		return err
	}
	if err := insertRows(ctx, tx, diff.outputMedia.write); err != nil {
		return err
	}
	if err := removeRows(ctx, tx, (*models.RenditionMedia)(nil), "rendition_id", diff.variantMedia.remove); err != nil {
		return err
	}
	return insertRows(ctx, tx, diff.variantMedia.write)
}

// writeRows inserts new rows and replaces changed ones in a single statement.
func writeRows[T any](ctx context.Context, tx bun.Tx, rows []T) error {
	if len(rows) == 0 {
		return nil
	}
	_, err := tx.NewInsert().Model(&rows).On("CONFLICT (id) DO UPDATE").Exec(ctx)
	return err
}

func insertRows[T any](ctx context.Context, tx bun.Tx, rows []T) error {
	if len(rows) == 0 {
		return nil
	}
	_, err := tx.NewInsert().Model(&rows).Exec(ctx)
	return err
}

func removeRows(ctx context.Context, tx bun.Tx, model any, column string, values []string) error {
	if len(values) == 0 {
		return nil
	}
	_, err := tx.NewDelete().Model(model).Where("? IN (?)", bun.Ident(column), bun.List(values)).Exec(ctx)
	return err
}
