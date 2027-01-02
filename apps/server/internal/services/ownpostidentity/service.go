package ownpostidentity

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/weblink"
	"github.com/uptrace/bun"
)

type publishedRefRow struct {
	ExternalID  string       `bun:"external_id"`
	ExternalURL weblink.Link `bun:"external_url"`
}

// LoadPublishedIDs returns the set of provider post identities OpenPost has
// published for account across renditions, rendition segments, provider
// deliveries, and accepted publish/reply write attempts, normalized via
// platform.NativePostPublishedIdentity (including Bluesky JSON->AT URI,
// Instagram comma-separated IDs, and TikTok share URL aliases).
func LoadPublishedIDs(ctx context.Context, db bun.IDB, account models.SocialAccount) (map[string]struct{}, error) {
	loadTikTokURLs := account.Platform == "tiktok"
	loaders := []func(context.Context, bun.IDB, models.SocialAccount, bool) ([]publishedRefRow, error){
		loadPublishedRenditionRefs,
		loadPublishedSegmentRefs,
		loadPublishedDeliveryRefs,
		loadPublishedAttemptRefs,
	}
	var rows []publishedRefRow
	for _, load := range loaders {
		loaded, err := load(ctx, db, account, loadTikTokURLs)
		if err != nil {
			return nil, err
		}
		rows = append(rows, loaded...)
	}
	return collectNormalizedPublishedIDs(account.Platform, loadTikTokURLs, rows), nil
}

func loadPublishedRenditionRefs(ctx context.Context, db bun.IDB, account models.SocialAccount, loadTikTokURLs bool) ([]publishedRefRow, error) {
	var rows []publishedRefRow
	query := db.NewSelect().
		Model((*models.Rendition)(nil)).
		Where("social_account_id = ?", account.ID)
	if loadTikTokURLs {
		query = query.
			ColumnExpr("COALESCE(external_id, '') AS external_id, COALESCE(external_url, '') AS external_url").
			Where("(COALESCE(external_id, '') <> '' OR COALESCE(external_url, '') <> '')")
	} else {
		query = query.
			ColumnExpr("COALESCE(external_id, '') AS external_id").
			Where("external_id <> ''")
	}
	if err := query.Scan(ctx, &rows); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("load published post IDs: %w", err)
	}
	return rows, nil
}

func loadPublishedSegmentRefs(ctx context.Context, db bun.IDB, account models.SocialAccount, loadTikTokURLs bool) ([]publishedRefRow, error) {
	var rows []publishedRefRow
	query := db.NewSelect().
		Model((*models.RenditionSegment)(nil)).
		Join("JOIN renditions AS r ON r.id = rendition_segment.rendition_id").
		Where("r.social_account_id = ?", account.ID)
	if loadTikTokURLs {
		query = query.
			ColumnExpr("rendition_segment.external_id AS external_id, rendition_segment.external_url AS external_url").
			Where("(rendition_segment.external_id <> '' OR rendition_segment.external_url <> '')")
	} else {
		query = query.
			ColumnExpr("rendition_segment.external_id AS external_id").
			Where("rendition_segment.external_id <> ''")
	}
	if err := query.Scan(ctx, &rows); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("load published segment IDs: %w", err)
	}
	return rows, nil
}

func loadPublishedDeliveryRefs(ctx context.Context, db bun.IDB, account models.SocialAccount, loadTikTokURLs bool) ([]publishedRefRow, error) {
	var rows []publishedRefRow
	query := db.NewSelect().
		Model((*models.ProviderDelivery)(nil)).
		Where("social_account_id = ?", account.ID)
	if account.WorkspaceID != "" {
		query = query.Where("workspace_id = ?", account.WorkspaceID)
	}
	if loadTikTokURLs {
		query = query.
			Column("external_id", "external_url").
			Where("(external_id <> '' OR external_url <> '')")
	} else {
		query = query.
			Column("external_id").
			Where("external_id <> ''")
	}
	if err := query.Scan(ctx, &rows); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("load provider delivery IDs: %w", err)
	}
	return rows, nil
}

func loadPublishedAttemptRefs(ctx context.Context, db bun.IDB, account models.SocialAccount, loadTikTokURLs bool) ([]publishedRefRow, error) {
	var rows []publishedRefRow
	query := db.NewSelect().
		Model((*models.ProviderWriteAttempt)(nil)).
		Where("social_account_id = ? AND status = ? AND operation IN (?)", account.ID, "accepted", bun.List([]string{"publish", "reply"}))
	if account.WorkspaceID != "" {
		query = query.Where("workspace_id = ?", account.WorkspaceID)
	}
	if loadTikTokURLs {
		query = query.
			Column("external_id", "external_url").
			Where("(external_id <> '' OR external_url <> '')")
	} else {
		query = query.
			Column("external_id").
			Where("external_id <> ''")
	}
	if err := query.Scan(ctx, &rows); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("load provider write attempt IDs: %w", err)
	}
	return rows, nil
}

func collectNormalizedPublishedIDs(platformName string, loadTikTokURLs bool, rows []publishedRefRow) map[string]struct{} {
	own := make(map[string]struct{}, len(rows))
	addNormalized := func(raw string) {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			return
		}
		own[trimmed] = struct{}{}
		if identity := platform.NativePostPublishedIdentity(platformName, trimmed); identity != "" {
			own[identity] = struct{}{}
		}
	}

	for _, row := range rows {
		trimmedID := strings.TrimSpace(row.ExternalID)
		if trimmedID != "" {
			addNormalized(trimmedID)
			if platformName == "instagram" && strings.Contains(trimmedID, ",") {
				for _, part := range strings.Split(trimmedID, ",") {
					addNormalized(part)
				}
			}
		}
		if loadTikTokURLs {
			if trimmedURL := strings.TrimSpace(string(row.ExternalURL)); trimmedURL != "" {
				own[trimmedURL] = struct{}{}
				if identity := platform.NativePostPublishedIdentity("tiktok", trimmedURL); identity != "" {
					own[identity] = struct{}{}
				}
			}
		}
	}
	return own
}

// MatchesPublished reports whether externalPostID or any provider-confirmed
// alias matches an identity published by OpenPost.
func MatchesPublished(platformName, externalPostID string, aliases []string, ownIDs map[string]struct{}) bool {
	if len(ownIDs) == 0 {
		return false
	}
	if candidateMatches(platformName, externalPostID, ownIDs) {
		return true
	}
	for _, alias := range aliases {
		if candidateMatches(platformName, alias, ownIDs) {
			return true
		}
	}
	return false
}

func candidateMatches(platformName, raw string, ownIDs map[string]struct{}) bool {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return false
	}
	if _, exists := ownIDs[trimmed]; exists {
		return true
	}
	if normalized := platform.NativePostPublishedIdentity(platformName, trimmed); normalized != "" && normalized != trimmed {
		if _, exists := ownIDs[normalized]; exists {
			return true
		}
	}
	return false
}

type unresolvedDelivery struct {
	Provider                string    `bun:"provider"`
	State                   string    `bun:"state"`
	ExternalID              string    `bun:"external_id"`
	RenditionStatus         string    `bun:"rendition_status"`
	CurrentAttemptCreatedAt time.Time `bun:"current_attempt_created_at"`
	CreatedAt               time.Time `bun:"created_at"`
	UpdatedAt               time.Time `bun:"updated_at"`
}

const (
	submittedOverlapHorizon   = 15 * time.Minute
	processingOverlapHorizon  = 24 * time.Hour
	tiktokAwaitingUserHorizon = 30 * 24 * time.Hour
	ambiguousOverlapHorizon   = 24 * time.Hour
)

// HasUnresolvedOverlap reports whether an account has an unresolved OpenPost
// delivery whose publish window overlaps publishedAt. It covers direct
// Instagram/TikTok pending deliveries as well as unresolved Zernio publishes
// whose delivery still has an empty external_id.
func HasUnresolvedOverlap(ctx context.Context, db bun.IDB, account models.SocialAccount, publishedAt time.Time, now time.Time) (bool, error) {
	if publishedAt.IsZero() {
		return false, nil
	}
	return HasAnyUnresolvedOverlap(ctx, db, account, []time.Time{publishedAt}, now)
}

// HasAnyUnresolvedOverlap checks a batch of candidate post timestamps against
// unresolved OpenPost deliveries for account in a single query.
func HasAnyUnresolvedOverlap(ctx context.Context, db bun.IDB, account models.SocialAccount, publishedTimes []time.Time, now time.Time) (bool, error) {
	if len(publishedTimes) == 0 {
		return false, nil
	}
	hasNonZero := false
	for _, ts := range publishedTimes {
		if !ts.IsZero() {
			hasNonZero = true
			break
		}
	}
	if !hasNonZero {
		return false, nil
	}
	if now.IsZero() {
		now = time.Now().UTC()
	}

	receipts, err := loadUnresolvedDeliveries(ctx, db, account, now.Add(-tiktokAwaitingUserHorizon))
	if err != nil {
		return false, err
	}

	for _, receipt := range receipts {
		start, end := deliveryOverlapWindow(receipt, now)
		for _, ts := range publishedTimes {
			if !ts.IsZero() && !ts.Before(start.Add(-time.Minute)) && !ts.After(end.Add(time.Minute)) {
				return true, nil
			}
		}
	}
	return false, nil
}

// HasActiveUnresolvedPublish reports whether an account currently has an
// actively unresolved OpenPost publish (within its bounded reconciliation
// horizon at now). Intended for callers without a post timestamp, such as
// comment webhooks.
func HasActiveUnresolvedPublish(ctx context.Context, db bun.IDB, account models.SocialAccount, now time.Time) (bool, error) {
	if now.IsZero() {
		now = time.Now().UTC()
	}
	receipts, err := loadUnresolvedDeliveries(ctx, db, account, now.Add(-tiktokAwaitingUserHorizon))
	if err != nil {
		return false, err
	}

	for _, receipt := range receipts {
		capAnchor := deliveryCapAnchor(receipt)
		if capAnchor.IsZero() {
			continue
		}
		var horizon time.Duration
		switch receipt.State {
		case "submitted":
			horizon = submittedOverlapHorizon
		case "processing":
			horizon = processingOverlapHorizon
		case "ambiguous":
			horizon = ambiguousOverlapHorizon
		case "awaiting_user":
			if receipt.Provider == "tiktok" {
				horizon = tiktokAwaitingUserHorizon
			} else {
				horizon = processingOverlapHorizon
			}
		default:
			continue
		}
		if now.Before(capAnchor.Add(horizon)) {
			return true, nil
		}
	}
	return false, nil
}

func loadUnresolvedDeliveries(ctx context.Context, db bun.IDB, account models.SocialAccount, since time.Time) ([]unresolvedDelivery, error) {
	isZernio := strings.TrimSpace(account.PublishingConnectionID) != ""
	isDirectAmbiguousPlatform := !isZernio && (account.Platform == "instagram" || account.Platform == "tiktok")
	if !isDirectAmbiguousPlatform && !isZernio {
		return nil, nil
	}

	states := []string{"submitted", "processing", "ambiguous", "manual_resolution", "awaiting_user", "live"}

	var rows []unresolvedDelivery
	query := db.NewSelect().
		TableExpr("provider_deliveries AS pd").
		ColumnExpr("pd.provider, pd.state, pd.external_id, COALESCE(r.status, '') AS rendition_status, pd.current_attempt_created_at, pd.created_at, pd.updated_at").
		Join("LEFT JOIN renditions AS r ON r.id = pd.rendition_id").
		Where("pd.social_account_id = ?", account.ID).
		Where("pd.state IN (?)", bun.List(states)).
		Where("pd.current_attempt_created_at >= ?", since).
		Where("NOT (pd.state IN (?, ?) AND COALESCE(r.status, '') IN (?, ?))", "submitted", "processing", models.RenditionStatusFailed, models.RenditionStatusDraft)

	if account.WorkspaceID != "" {
		query = query.Where("pd.workspace_id = ?", account.WorkspaceID)
	}
	if isDirectAmbiguousPlatform {
		query = query.Where("(pd.external_id = '' OR pd.provider = ?)", "tiktok")
	} else {
		query = query.Where("pd.external_id = ''")
	}

	if err := query.Scan(ctx, &rows); err != nil {
		return nil, fmt.Errorf("load unresolved publication identities: %w", err)
	}

	matched := make([]unresolvedDelivery, 0, len(rows))
	for _, receipt := range rows {
		if !matchesUnresolvedDelivery(receipt, isZernio, isDirectAmbiguousPlatform) {
			continue
		}
		matched = append(matched, receipt)
	}
	return matched, nil
}

func matchesUnresolvedDelivery(receipt unresolvedDelivery, isZernio, isDirectAmbiguousPlatform bool) bool {
	if (receipt.State == "submitted" || receipt.State == "processing") &&
		(receipt.RenditionStatus == models.RenditionStatusFailed || receipt.RenditionStatus == models.RenditionStatusDraft) {
		return false
	}
	trimmedExternalID := strings.TrimSpace(receipt.ExternalID)
	directMatch := isDirectAmbiguousPlatform &&
		(trimmedExternalID == "" || (receipt.Provider == "tiktok" && !isTikTokPublicPostID(trimmedExternalID)))
	zernioMatch := isZernio && trimmedExternalID == ""
	return directMatch || zernioMatch
}

func deliveryOverlapWindow(receipt unresolvedDelivery, now time.Time) (time.Time, time.Time) {
	start := receipt.CreatedAt
	if start.IsZero() || (!receipt.CurrentAttemptCreatedAt.IsZero() && receipt.CurrentAttemptCreatedAt.Before(start)) {
		start = receipt.CurrentAttemptCreatedAt
	}
	if start.IsZero() {
		start = receipt.UpdatedAt
	}

	capAnchor := deliveryCapAnchor(receipt)
	if capAnchor.IsZero() {
		capAnchor = start
	}

	end := receipt.UpdatedAt
	switch receipt.State {
	case "submitted":
		end = minTime(now, capAnchor.Add(submittedOverlapHorizon))
	case "processing":
		end = minTime(now, capAnchor.Add(processingOverlapHorizon))
	case "awaiting_user":
		if receipt.Provider == "tiktok" {
			end = minTime(now, capAnchor.Add(tiktokAwaitingUserHorizon))
		} else {
			end = minTime(now, capAnchor.Add(processingOverlapHorizon))
		}
	}
	if end.IsZero() || end.Before(start) {
		end = start
	}
	return start, end
}

func deliveryCapAnchor(receipt unresolvedDelivery) time.Time {
	if !receipt.CurrentAttemptCreatedAt.IsZero() {
		return receipt.CurrentAttemptCreatedAt
	}
	if !receipt.CreatedAt.IsZero() {
		return receipt.CreatedAt
	}
	return receipt.UpdatedAt
}

func minTime(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}

func isTikTokPublicPostID(value string) bool {
	if len(value) == 0 || len(value) > 32 {
		return false
	}
	for _, char := range value {
		if char < '0' || char > '9' {
			return false
		}
	}
	return true
}
