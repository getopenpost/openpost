package handlers

import (
	"context"
	"encoding/json"
	"maps"
	"slices"
	"sort"
	"strings"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/openpost/backend/internal/services/providerwrite"
	publicationservice "github.com/openpost/backend/internal/services/publications"
	renditionservice "github.com/openpost/backend/internal/services/renditions"
	"github.com/openpost/backend/internal/textcards"
	"github.com/uptrace/bun"
)

// Select only what mediaSummary reads. One attachment can recur across
// source segments, destinations and output segments on the same page.
const publicationMediaSummaryColumns = `m.id, m.mime_type, m.size, m.original_filename,
 m.width, m.height, m.duration_ms, m.frame_rate, m.aspect_ratio, m.dominant_type,
 m.thumbnail_object_key, m.analysis_status, m.analysis_error, m.public_url_ready,
 m.public_url_checked_at, m.public_url_status, m.public_url_error, m.alt_text,
 m.file_hash, m.trashed_at`

type publicationSegmentMediaRow struct {
	SegmentID            string `bun:"segment_id"`
	Role                 string `bun:"role"`
	DisplayOrder         int    `bun:"display_order"`
	AltText              string `bun:"context_alt_text"`
	ThumbnailTimestampMS int    `bun:"thumbnail_timestamp_ms"`
	SettingsJSON         string `bun:"settings_json"`
	models.MediaAttachment
}

type renditionMediaListRow struct {
	PublicationID        string `bun:"publication_id"`
	RenditionID          string `bun:"rendition_id"`
	Role                 string `bun:"role"`
	DisplayOrder         int    `bun:"display_order"`
	AltText              string `bun:"context_alt_text"`
	ThumbnailTimestampMS int    `bun:"thumbnail_timestamp_ms"`
	models.MediaAttachment
}

type renditionSegmentMediaListRow struct {
	RenditionSegmentID   string `bun:"rendition_segment_id"`
	Role                 string `bun:"role"`
	DisplayOrder         int    `bun:"display_order"`
	AltText              string `bun:"context_alt_text"`
	ThumbnailTimestampMS int    `bun:"thumbnail_timestamp_ms"`
	SettingsJSON         string `bun:"settings_json"`
	models.MediaAttachment
}

// loadPublicationResponses loads complete publication shapes with a fixed
// number of queries. The detail loader performs its access check first, then
// reuses this batch path with one publication to avoid per-rendition queries.
func (h *PublicationHandler) loadPublicationResponses(
	ctx context.Context,
	publications []models.Publication,
) ([]PublicationResponse, error) {
	return h.loadPublicationResponsesWithDB(ctx, h.db, publications)
}

func (h *PublicationHandler) loadPublicationResponsesWithDB(
	ctx context.Context,
	db bun.IDB,
	publications []models.Publication,
) ([]PublicationResponse, error) {
	if len(publications) == 0 {
		return []PublicationResponse{}, nil
	}

	publicationIDs := make([]string, 0, len(publications))
	for _, publication := range publications {
		publicationIDs = append(publicationIDs, publication.ID)
	}

	segmentsByPublication, mediaBySegment, err := h.loadPublicationListSegments(ctx, db, publicationIDs)
	if err != nil {
		return nil, err
	}
	renditionsByPublication, mediaByRendition, publicationMedia, err :=
		h.loadPublicationListRenditions(ctx, db, publicationIDs)
	if err != nil {
		return nil, err
	}
	deliveryByRendition, err := providerwrite.LoadCurrentDeliveries(ctx, db, publicationIDs)
	if err != nil {
		return nil, err
	}
	segmentsByRendition, mediaByRenditionSegment, err :=
		h.loadPublicationListRenditionSegments(ctx, db, publicationIDs)
	if err != nil {
		return nil, err
	}
	accountsByID, err := h.loadRenditionAccounts(ctx, db, publications, renditionsByPublication)
	if err != nil {
		return nil, err
	}

	body := make([]PublicationResponse, 0, len(publications))
	for index := range publications {
		publication := &publications[index]
		response := publicationResponse(publication, publicationMedia[publication.ID])
		response.Segments = publicationSegmentResponses(
			*publication,
			segmentsByPublication[publication.ID],
			mediaBySegment,
			response.Media,
		)
		if len(response.Media) == 0 && len(response.Segments) > 0 {
			response.Media = response.Segments[0].Media
		}
		response.Renditions = make([]RenditionResponse, 0, len(renditionsByPublication[publication.ID]))
		for _, rendition := range renditionsByPublication[publication.ID] {
			output := renditionResponse(rendition, mediaByRendition[rendition.ID])
			if account, ok := accountsByID[rendition.SocialAccountID]; ok &&
				account.WorkspaceID == publication.WorkspaceID {
				output.Account = renditionAccountIdentity(account, rendition)
			}
			if delivery, ok := deliveryByRendition[rendition.ID]; ok {
				output.Delivery = providerDeliveryResponse(delivery, rendition)
			}
			output.Segments = renditionSegmentResponses(
				rendition,
				segmentsByRendition[rendition.ID],
				mediaByRenditionSegment,
			)
			output = projectRenditionMentionText(output, rendition, accountsByID[rendition.SocialAccountID], segmentsByPublication[publication.ID])
			response.Renditions = append(response.Renditions, output)
		}
		body = append(body, response)
	}
	return body, attachOutcomes(ctx, db, body)
}

// attachOutcomes adds what other parts of OpenPost know about these posts.
func attachOutcomes(ctx context.Context, db bun.IDB, publications []PublicationResponse) error {
	if err := attachFirstComments(ctx, db, publications); err != nil {
		return err
	}
	return attachOriginals(ctx, db, publications)
}

// loadRenditionAccounts resolves destination account identity for publication
// reads in one bounded query scoped to the loaded publications' workspaces.
// It reads stored account state only and never touches provider APIs.
func (h *PublicationHandler) loadRenditionAccounts(
	ctx context.Context,
	db bun.IDB,
	publications []models.Publication,
	renditionsByPublication map[string][]models.Rendition,
) (map[string]models.SocialAccount, error) {
	workspaceSet := make(map[string]struct{}, len(publications))
	for _, publication := range publications {
		if publication.WorkspaceID != "" {
			workspaceSet[publication.WorkspaceID] = struct{}{}
		}
	}
	accountSet := make(map[string]struct{})
	for _, renditions := range renditionsByPublication {
		for _, rendition := range renditions {
			if strings.TrimSpace(rendition.SocialAccountID) != "" {
				accountSet[rendition.SocialAccountID] = struct{}{}
			}
		}
	}
	if len(workspaceSet) == 0 || len(accountSet) == 0 {
		return map[string]models.SocialAccount{}, nil
	}
	workspaceIDs := make([]string, 0, len(workspaceSet))
	for workspaceID := range workspaceSet {
		workspaceIDs = append(workspaceIDs, workspaceID)
	}
	accountIDs := make([]string, 0, len(accountSet))
	for accountID := range accountSet {
		accountIDs = append(accountIDs, accountID)
	}
	var accounts []models.SocialAccount
	if err := requestAccounts(ctx, db, &accounts).
		Column("id", "workspace_id", "platform", "slug", "alias", "account_username", "account_avatar_url", "instance_url").
		Where("workspace_id IN (?)", bun.List(workspaceIDs)).
		Where("id IN (?)", bun.List(accountIDs)).
		Scan(ctx); err != nil {
		return nil, huma.Error500InternalServerError("failed to load rendition accounts", err)
	}
	out := make(map[string]models.SocialAccount, len(accounts))
	for _, account := range accounts {
		out[account.ID] = account
	}
	return out, nil
}

// renditionAccountIdentity projects the bounded destination identity carried
// by rendition reads. Display naming reuses the history destination label so
// delivery, history, and list surfaces cannot disagree about an account.
func renditionAccountIdentity(account models.SocialAccount, rendition models.Rendition) *RenditionAccountIdentity {
	if strings.TrimSpace(account.ID) == "" {
		return nil
	}
	return &RenditionAccountIdentity{
		Platform:    publicationFirstNonEmpty(rendition.Platform, account.Platform),
		DisplayName: historyDestinationLabel(account, rendition),
		Username:    strings.TrimPrefix(strings.TrimSpace(account.AccountUsername), "@"),
		AvatarURL:   strings.TrimSpace(account.AccountAvatarURL),
	}
}

func (h *PublicationHandler) loadPublicationListSegments(
	ctx context.Context,
	db bun.IDB,
	publicationIDs []string,
) (map[string][]models.PublicationSegment, map[string][]MediaSummary, error) {
	segmentsByPublication := make(map[string][]models.PublicationSegment, len(publicationIDs))
	mediaBySegment := map[string][]MediaSummary{}

	var segments []models.PublicationSegment
	if err := db.NewSelect().
		Model(&segments).
		Where("publication_id IN (?)", bun.List(publicationIDs)).
		Order("publication_id ASC", "position ASC").
		Scan(ctx); err != nil {
		return nil, nil, huma.Error500InternalServerError("failed to load publication segments", err)
	}
	segmentIDs := make([]string, 0, len(segments))
	for _, segment := range segments {
		segmentsByPublication[segment.PublicationID] = append(
			segmentsByPublication[segment.PublicationID],
			segment,
		)
		segmentIDs = append(segmentIDs, segment.ID)
	}
	if len(segments) == 0 {
		return segmentsByPublication, mediaBySegment, nil
	}

	var mediaRows []publicationSegmentMediaRow
	if err := db.NewSelect().
		TableExpr("publication_segment_media AS psm").
		ColumnExpr("psm.segment_id, psm.role, psm.display_order, psm.alt_text AS context_alt_text, psm.thumbnail_timestamp_ms, psm.settings_json").
		ColumnExpr(publicationMediaSummaryColumns).
		Join("JOIN media_attachments AS m ON m.id = psm.media_id").
		Where("psm.segment_id IN (?)", bun.List(segmentIDs)).
		Order("psm.segment_id ASC", "psm.display_order ASC").
		Scan(ctx, &mediaRows); err != nil {
		return nil, nil, huma.Error500InternalServerError("failed to load publication segment media", err)
	}
	for _, row := range mediaRows {
		item := mediaSummary(row.MediaAttachment, row.Role, row.DisplayOrder, row.AltText, row.ThumbnailTimestampMS)
		_ = json.Unmarshal([]byte(row.SettingsJSON), &item.Settings)
		mediaBySegment[row.SegmentID] = append(mediaBySegment[row.SegmentID], item)
	}
	return segmentsByPublication, mediaBySegment, nil
}

func (h *PublicationHandler) loadPublicationListRenditions(
	ctx context.Context,
	db bun.IDB,
	publicationIDs []string,
) (
	map[string][]models.Rendition,
	map[string][]MediaSummary,
	map[string][]MediaSummary,
	error,
) {
	renditionsByPublication := make(map[string][]models.Rendition, len(publicationIDs))
	mediaByRendition := map[string][]MediaSummary{}
	publicationMedia := map[string][]MediaSummary{}

	var renditions []models.Rendition
	if err := db.NewSelect().
		Model(&renditions).
		Where("publication_id IN (?)", bun.List(publicationIDs)).
		Where("?", externalapps.SeesAccount(middleware.Actor(ctx), "rendition.social_account_id")).
		Order("publication_id ASC", "position ASC", "id ASC").
		Scan(ctx); err != nil {
		return nil, nil, nil, huma.Error500InternalServerError("failed to load renditions", err)
	}
	renditionIDs := make([]string, 0, len(renditions))
	publicationByRendition := make(map[string]string, len(renditions))
	for _, rendition := range renditions {
		renditionsByPublication[rendition.PublicationID] = append(
			renditionsByPublication[rendition.PublicationID],
			rendition,
		)
		renditionIDs = append(renditionIDs, rendition.ID)
		publicationByRendition[rendition.ID] = rendition.PublicationID
	}
	if len(renditions) == 0 {
		return renditionsByPublication, mediaByRendition, publicationMedia, nil
	}

	var mediaRows []renditionMediaListRow
	if err := db.NewSelect().
		TableExpr("rendition_media AS rm").
		ColumnExpr("rm.rendition_id, rm.role, rm.display_order, rm.alt_text AS context_alt_text, rm.thumbnail_timestamp_ms").
		ColumnExpr(publicationMediaSummaryColumns).
		Join("JOIN media_attachments AS m ON m.id = rm.media_id").
		Where("rm.rendition_id IN (?)", bun.List(renditionIDs)).
		Where("rm.role <> ?", textcards.MediaRole).
		Order("rm.rendition_id ASC", "rm.display_order ASC").
		Scan(ctx, &mediaRows); err != nil {
		return nil, nil, nil, huma.Error500InternalServerError("failed to load rendition media", err)
	}
	seenPublicationMedia := make(map[string]map[string]struct{}, len(publicationIDs))
	for _, row := range mediaRows {
		publicationID := publicationByRendition[row.RenditionID]
		item := mediaSummary(
			row.MediaAttachment,
			row.Role,
			row.DisplayOrder,
			row.AltText,
			row.ThumbnailTimestampMS,
		)
		mediaByRendition[row.RenditionID] = append(mediaByRendition[row.RenditionID], item)
		seen := seenPublicationMedia[publicationID]
		if seen == nil {
			seen = map[string]struct{}{}
			seenPublicationMedia[publicationID] = seen
		}
		if _, exists := seen[item.ID]; exists {
			continue
		}
		seen[item.ID] = struct{}{}
		publicationMedia[publicationID] = append(publicationMedia[publicationID], item)
	}
	for publicationID := range publicationMedia {
		sort.Slice(publicationMedia[publicationID], func(i, j int) bool {
			return publicationMedia[publicationID][i].DisplayOrder <
				publicationMedia[publicationID][j].DisplayOrder
		})
	}
	return renditionsByPublication, mediaByRendition, publicationMedia, nil
}

func (h *PublicationHandler) loadPublicationListRenditionSegments(
	ctx context.Context,
	db bun.IDB,
	publicationIDs []string,
) (
	map[string][]models.RenditionSegment,
	map[string][]MediaSummary,
	error,
) {
	segmentsByRendition := map[string][]models.RenditionSegment{}

	var segments []models.RenditionSegment
	if err := db.NewSelect().
		Model(&segments).
		Join("JOIN renditions AS r ON r.id = rendition_segment.rendition_id").
		Where("r.publication_id IN (?)", bun.List(publicationIDs)).
		Where("?", externalapps.SeesAccount(middleware.Actor(ctx), "r.social_account_id")).
		Order("rendition_segment.rendition_id ASC", "rendition_segment.position ASC").
		Scan(ctx); err != nil {
		return nil, nil, huma.Error500InternalServerError("failed to load rendition segments", err)
	}
	segmentIDs := make([]string, 0, len(segments))
	for _, segment := range segments {
		segmentsByRendition[segment.RenditionID] = append(
			segmentsByRendition[segment.RenditionID],
			segment,
		)
		segmentIDs = append(segmentIDs, segment.ID)
	}
	if len(segments) == 0 {
		return segmentsByRendition, map[string][]MediaSummary{}, nil
	}

	query := db.NewSelect().
		TableExpr("rendition_segment_media AS rsm").
		Where("rsm.rendition_segment_id IN (?)", bun.List(segmentIDs))
	mediaBySegment, err := scanRenditionSegmentMedia(ctx, query)
	if err != nil {
		return nil, nil, err
	}
	return segmentsByRendition, mediaBySegment, nil
}

// attachFirstComments adds what happened to the comments under posts that are
// live. Only those can have one.
func attachFirstComments(ctx context.Context, db bun.IDB, publications []PublicationResponse) error {
	live := map[string]*publicationservice.RenditionSegmentResponse{}
	for _, publication := range publications {
		for _, rendition := range publication.Renditions {
			for i := range rendition.Segments {
				if segment := &rendition.Segments[i]; segment.ExternalID != "" {
					live[segment.ID] = segment
				}
			}
		}
	}
	if len(live) == 0 {
		return nil
	}
	var rows []models.RenditionFirstComment
	if err := db.NewSelect().Model(&rows).
		Where("rendition_segment_id IN (?)", bun.List(slices.Collect(maps.Keys(live)))).
		Scan(ctx); err != nil {
		return huma.Error500InternalServerError("failed to load first comments", err)
	}
	for _, row := range rows {
		live[row.RenditionSegmentID].FirstComment = &publicationservice.FirstCommentResponse{
			Status: row.Status, ExternalID: row.ExternalID, ErrorMessage: row.ErrorMessage,
			ErrorKind: row.ErrorKind, ErrorCode: row.ErrorCode, ErrorHTTPStatus: row.ErrorHTTPStatus,
		}
	}
	return nil
}

func publicationSegmentResponses(
	publication models.Publication,
	segments []models.PublicationSegment,
	mediaBySegment map[string][]MediaSummary,
	legacyMedia []MediaSummary,
) []PublicationSegmentResponse {
	if len(segments) == 0 {
		return []PublicationSegmentResponse{{
			ID:       "legacy:" + publication.ID,
			Position: 0,
			Body:     publication.SourceText,
			Title:    publication.Title,
			URL:      publication.SourceURL,
			Settings: map[string]interface{}{},
			Media:    legacyMedia,
		}}
	}
	out := make([]PublicationSegmentResponse, 0, len(segments))
	for _, segment := range segments {
		settings := map[string]interface{}{}
		_ = json.Unmarshal([]byte(segment.SettingsJSON), &settings)
		out = append(out, PublicationSegmentResponse{
			ID:          segment.ID,
			Position:    segment.Position,
			Body:        segment.Body,
			Title:       segment.Title,
			Description: segment.Description,
			URL:         segment.URL,
			Settings:    settings,
			Media:       mediaBySegment[segment.ID],
		})
	}
	return out
}

func renditionSegmentResponses(
	rendition models.Rendition,
	segments []models.RenditionSegment,
	mediaBySegment map[string][]MediaSummary,
) []RenditionSegmentResponse {
	if len(segments) == 0 {
		return []RenditionSegmentResponse{{
			ID:                   "legacy:" + rendition.ID,
			PublicationSegmentID: "legacy:" + rendition.PublicationID,
			Position:             0,
			Body:                 rendition.Body,
			Title:                rendition.Title,
			Description:          rendition.Description,
			MediaInherited:       true,
			Settings:             map[string]interface{}{},
			Status:               rendition.Status,
			ExternalID:           rendition.ExternalID,
			ExternalURL:          availablePostURL(rendition.RemoteUnavailableAt, rendition.ExternalURL),
			ErrorMessage:         rendition.ErrorMessage,
			ErrorKind:            rendition.ErrorKind,
			ErrorCode:            rendition.ErrorCode,
			ErrorHTTPStatus:      rendition.ErrorHTTPStatus,
			ErrorRetryable:       rendition.ErrorRetryable,
			ErrorRetryAt:         formatOptionalTime(rendition.ErrorRetryAt),
			ErrorAction:          rendition.ErrorAction,
		}}
	}
	out := make([]RenditionSegmentResponse, 0, len(segments))
	for _, segment := range segments {
		settings := map[string]interface{}{}
		_ = json.Unmarshal([]byte(segment.SettingsJSON), &settings)
		if !rendition.RemoteUnavailableAt.IsZero() && segment.ExternalID == rendition.ExternalID {
			segment.ExternalURL = ""
		}
		out = append(out, RenditionSegmentResponse{
			ID:                   segment.ID,
			PublicationSegmentID: segment.PublicationSegmentID,
			SourceOverrides:      renditionservice.ReadSourceOverrides(segment.SourceOverridesJSON),
			Position:             segment.Position,
			Body:                 segment.Body,
			Title:                segment.Title,
			Description:          segment.Description,
			URL:                  segment.URL,
			BodyOverride:         segment.BodyOverride,
			TitleOverride:        segment.TitleOverride,
			DescriptionOverride:  segment.DescriptionOverride,
			URLOverride:          segment.URLOverride,
			MediaInherited:       segment.MediaInherited,
			Settings:             settings,
			Status:               segment.Status,
			ExternalID:           segment.ExternalID,
			ExternalURL:          segment.ExternalURL,
			ErrorMessage:         segment.ErrorMessage,
			ErrorKind:            segment.ErrorKind,
			ErrorCode:            segment.ErrorCode,
			ErrorHTTPStatus:      segment.ErrorHTTPStatus,
			ErrorRetryable:       segment.ErrorRetryable,
			ErrorRetryAt:         formatOptionalTime(segment.ErrorRetryAt),
			ErrorAction:          segment.ErrorAction,
			Media:                authoredPublicationMedia(mediaBySegment[segment.ID]),
			OutputMedia:          mediaBySegment[segment.ID],
		})
	}
	return out
}

// attachOriginals names the original of every post copied from another
// network. A connected app learns only about accounts it was given.
func attachOriginals(ctx context.Context, db bun.IDB, publications []PublicationResponse) error {
	ids := make([]string, len(publications))
	for i, publication := range publications {
		ids[i] = publication.ID
	}
	var originals []struct {
		PublicationID string
		publicationservice.CopiedFrom
	}
	if err := db.NewSelect().TableExpr("crosspost_copies AS copy").DistinctOn("copy.publication_id").
		ColumnExpr("copy.publication_id, origin.platform, origin.id AS account_id, COALESCE(item.source_url, '') AS url").
		Join("JOIN social_accounts AS origin ON origin.id = copy.origin_account_id").
		Join("LEFT JOIN crosspost_items AS item ON item.id = copy.item_id").
		Where("copy.publication_id IN (?)", bun.List(ids)).
		Where("?", externalapps.SeesAccount(middleware.Actor(ctx), "origin.id")).
		Order("copy.publication_id").Scan(ctx, &originals); err != nil {
		return huma.Error500InternalServerError("failed to load the originals of copied posts", err)
	}
	for _, original := range originals {
		for i := range publications {
			if publications[i].ID == original.PublicationID {
				publications[i].CopiedFrom = &original.CopiedFrom
			}
		}
	}
	return nil
}
