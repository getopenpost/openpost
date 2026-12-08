package handlers

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"sort"
	"strings"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/drafts"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/publicationauth"
	publicationservice "github.com/openpost/backend/internal/services/publications"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

func (h *PublicationHandler) loadPublicationResponse(ctx context.Context, publicationID, userID string) (PublicationResponse, error) {
	publication, err := h.loadPublicationInReviewScope(ctx, publicationID, userID)
	if err != nil {
		return PublicationResponse{}, err
	}
	responses, err := h.loadPublicationResponses(ctx, []models.Publication{*publication})
	if err != nil {
		return PublicationResponse{}, err
	}
	if len(responses) != 1 {
		return PublicationResponse{}, huma.Error500InternalServerError("failed to load publication")
	}
	return responses[0], nil
}

func (h *PublicationHandler) loadCanonicalSegmentInputsWithDB(
	ctx context.Context,
	db bun.IDB,
	publicationID string,
) ([]models.PublicationSegment, []PublicationSegmentInput, error) {
	var segments []models.PublicationSegment
	if err := db.NewSelect().
		Model(&segments).
		Where("publication_id = ?", publicationID).
		Order("position ASC").
		Scan(ctx); err != nil {
		return nil, nil, huma.Error500InternalServerError("failed to load publication segments")
	}
	inputs := make([]PublicationSegmentInput, 0, len(segments))
	for _, segment := range segments {
		settings := map[string]interface{}{}
		_ = json.Unmarshal([]byte(segment.SettingsJSON), &settings)
		inputs = append(inputs, PublicationSegmentInput{
			ID:          segment.ID,
			Body:        segment.Body,
			Title:       segment.Title,
			Description: segment.Description,
			URL:         segment.URL,
			Settings:    settings,
		})
	}
	if len(segments) == 0 {
		return segments, inputs, nil
	}
	var mediaRows []models.PublicationSegmentMedia
	segmentIDs := make([]string, 0, len(segments))
	for _, segment := range segments {
		segmentIDs = append(segmentIDs, segment.ID)
	}
	if err := db.NewSelect().
		Model(&mediaRows).
		Where("segment_id IN (?)", bun.List(segmentIDs)).
		Order("segment_id ASC", "display_order ASC").
		Scan(ctx); err != nil {
		return nil, nil, huma.Error500InternalServerError("failed to load publication segment media")
	}
	positionByID := make(map[string]int, len(segments))
	for position, segment := range segments {
		positionByID[segment.ID] = position
	}
	for _, row := range mediaRows {
		settings := map[string]interface{}{}
		_ = json.Unmarshal([]byte(row.SettingsJSON), &settings)
		position := positionByID[row.SegmentID]
		inputs[position].Media = append(inputs[position].Media, PublicationMediaInput{
			MediaID:              row.MediaID,
			Role:                 row.Role,
			AltText:              row.AltText,
			ThumbnailTimestampMS: row.ThumbnailTimestampMS,
			Settings:             settings,
		})
	}
	return segments, inputs, nil
}

func (h *PublicationHandler) loadRenditionSegmentResponsesWithDB(
	ctx context.Context,
	db bun.IDB,
	rendition models.Rendition,
) ([]RenditionSegmentResponse, error) {
	var segments []models.RenditionSegment
	if err := db.NewSelect().
		Model(&segments).
		Where("rendition_id = ?", rendition.ID).
		Order("position ASC").
		Scan(ctx); err != nil {
		return nil, huma.Error500InternalServerError("failed to load rendition segments")
	}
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
			ExternalURL:          rendition.ExternalURL,
			ErrorMessage:         rendition.ErrorMessage,
			ErrorKind:            rendition.ErrorKind,
			ErrorCode:            rendition.ErrorCode,
			ErrorHTTPStatus:      rendition.ErrorHTTPStatus,
			ErrorRetryable:       rendition.ErrorRetryable,
			ErrorRetryAt:         formatOptionalTime(rendition.ErrorRetryAt),
			ErrorAction:          rendition.ErrorAction,
		}}, nil
	}
	segmentIDs := make([]string, 0, len(segments))
	for _, segment := range segments {
		segmentIDs = append(segmentIDs, segment.ID)
	}
	mediaBySegment, err := h.loadRenditionSegmentMediaWithDB(ctx, db, segmentIDs)
	if err != nil {
		return nil, err
	}
	out := make([]RenditionSegmentResponse, 0, len(segments))
	for _, segment := range segments {
		settings := map[string]interface{}{}
		_ = json.Unmarshal([]byte(segment.SettingsJSON), &settings)
		out = append(out, RenditionSegmentResponse{
			ID:                   segment.ID,
			PublicationSegmentID: segment.PublicationSegmentID,
			SourceOverrides:      readRenditionSourceOverrides(segment.SourceOverridesJSON),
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
	return out, nil
}

func (h *PublicationHandler) loadRenditionSegmentMediaWithDB(
	ctx context.Context,
	db bun.IDB,
	segmentIDs []string,
) (map[string][]MediaSummary, error) {
	out := map[string][]MediaSummary{}
	if len(segmentIDs) == 0 {
		return out, nil
	}
	var rows []struct {
		RenditionSegmentID   string `bun:"rendition_segment_id"`
		Role                 string `bun:"role"`
		DisplayOrder         int    `bun:"display_order"`
		AltText              string `bun:"context_alt_text"`
		ThumbnailTimestampMS int    `bun:"thumbnail_timestamp_ms"`
		SettingsJSON         string `bun:"settings_json"`
		models.MediaAttachment
	}
	if err := db.NewSelect().
		TableExpr("rendition_segment_media AS rsm").
		ColumnExpr("rsm.rendition_segment_id, rsm.role, rsm.display_order, rsm.alt_text AS context_alt_text, rsm.thumbnail_timestamp_ms, rsm.settings_json").
		ColumnExpr("m.*").
		Join("JOIN media_attachments AS m ON m.id = rsm.media_id").
		Where("rsm.rendition_segment_id IN (?)", bun.List(segmentIDs)).
		Order("rsm.rendition_segment_id ASC", "rsm.display_order ASC").
		Scan(ctx, &rows); err != nil {
		return nil, huma.Error500InternalServerError("failed to load rendition segment media")
	}
	for _, row := range rows {
		item := mediaSummary(
			row.MediaAttachment,
			row.Role,
			row.DisplayOrder,
			row.AltText,
			row.ThumbnailTimestampMS,
		)
		_ = json.Unmarshal([]byte(row.SettingsJSON), &item.Settings)
		if row.Role == "text_card" {
			item.Settings = nil
		}
		out[row.RenditionSegmentID] = append(out[row.RenditionSegmentID], item)
	}
	return out, nil
}

func (h *PublicationHandler) loadPublication(ctx context.Context, publicationID, userID string) (*models.Publication, error) {
	publicationID = publicationPathID(publicationID)
	var publication models.Publication
	if err := h.db.NewSelect().Model(&publication).Where("id = ?", publicationID).Scan(ctx); err != nil {
		return nil, huma.Error404NotFound("publication not found")
	}
	if err := requireWorkspaceLevel(ctx, h.db, publication.WorkspaceID, userID, workspaceaccess.LevelRead); err != nil {
		return nil, err
	}
	return &publication, nil
}

// loadPublicationInReviewScope is loadPublication for the reads a review-only
// client keeps: one post and its reviews. A post outside that client's review
// scope is reported as missing, exactly like a post that does not exist, so
// its existence is not disclosed.
func (h *PublicationHandler) loadPublicationInReviewScope(ctx context.Context, publicationID, userID string) (*models.Publication, error) {
	publicationID = publicationPathID(publicationID)
	var publication models.Publication
	if err := h.db.NewSelect().Model(&publication).Where("id = ?", publicationID).Scan(ctx); err != nil {
		return nil, huma.Error404NotFound("publication not found")
	}
	reviewOnly, err := requireReviewScope(ctx, h.db, publication.WorkspaceID, userID)
	if err != nil {
		return nil, err
	}
	if reviewOnly {
		visible, err := publicationauth.PublicationInReviewScope(ctx, h.db, publication.ID, userID)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load publication")
		}
		if !visible {
			return nil, huma.Error404NotFound("publication not found")
		}
	}
	return &publication, nil
}

func (h *PublicationHandler) loadPublicationForEdit(ctx context.Context, publicationID, userID string) (*models.Publication, error) {
	publication, err := h.loadPublication(ctx, publicationID, userID)
	if err != nil {
		return nil, err
	}
	if err := requireWorkspaceLevel(ctx, h.db, publication.WorkspaceID, userID, workspaceaccess.LevelEdit); err != nil {
		return nil, err
	}
	if !isPublicationEditable(publication.Status) {
		return nil, huma.Error400BadRequest(errPublicationNotEditable.Error())
	}
	return publication, nil
}

func (h *PublicationHandler) loadEditablePublicationTx(ctx context.Context, tx bun.Tx, publicationID string) (*models.Publication, error) {
	return h.loadPublicationForMutationTx(ctx, tx, publicationID)
}

func (h *PublicationHandler) loadPublicationForMutationTx(ctx context.Context, tx bun.Tx, publicationID string) (*models.Publication, error) {
	return h.loadPublicationForMutationWithPolicyTx(ctx, tx, publicationID, false, nil)
}

// loadAuthorizedPublicationForMutationTx is for callers that have not
// authorized the publication's Workspace yet. It authorizes before taking any
// lock and again once the locks are held, both before the status check, so a
// caller outside the Workspace neither holds the locks nor learns whether the
// publication is still editable.
func (h *PublicationHandler) loadAuthorizedPublicationForMutationTx(ctx context.Context, tx bun.Tx, publicationID string, authorize func(workspaceID string) error) (*models.Publication, error) {
	return h.loadPublicationForMutationWithPolicyTx(ctx, tx, publicationID, false, authorize)
}

func (h *PublicationHandler) loadPublicationForDeleteTx(ctx context.Context, tx bun.Tx, publicationID string, additionalStatuses ...string) (*models.Publication, error) {
	return h.loadPublicationForMutationWithPolicyTx(ctx, tx, publicationID, true, nil, additionalStatuses...)
}

func (h *PublicationHandler) loadPublicationForMutationWithPolicyTx(ctx context.Context, tx bun.Tx, publicationID string, allowPublishedAccepted bool, authorize func(workspaceID string) error, additionalStatuses ...string) (*models.Publication, error) {
	publicationID = publicationPathID(publicationID)
	if err := authorizePublicationBeforeLockTx(ctx, tx, publicationID, authorize); err != nil {
		return nil, err
	}
	if err := lockOrganizationForPublicationMutationTx(ctx, tx, publicationID); err != nil {
		return nil, err
	}
	if err := lockPublicationMutationTx(ctx, tx, publicationID); err != nil {
		return nil, err
	}
	var publication models.Publication
	if err := tx.NewSelect().Model(&publication).Where("id = ?", publicationID).Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, errPublicationNotFound
		}
		return nil, err
	}
	if authorize != nil {
		if err := authorize(publication.WorkspaceID); err != nil {
			return nil, err
		}
	}
	if !isPublicationEditable(publication.Status) && !slices.Contains(additionalStatuses, publication.Status) {
		return nil, errPublicationNotEditable
	}
	if err := h.guardPrimaryPublicationJobsTx(ctx, tx, publicationID, allowPublishedAccepted); err != nil {
		return nil, err
	}
	return &publication, nil
}

// authorizePublicationBeforeLockTx runs authorize, when given, against the
// publication's Workspace without taking any lock.
func authorizePublicationBeforeLockTx(ctx context.Context, tx bun.Tx, publicationID string, authorize func(workspaceID string) error) error {
	if authorize == nil {
		return nil
	}
	var workspaceID string
	if err := tx.NewSelect().Model((*models.Publication)(nil)).Column("workspace_id").Where("id = ?", publicationID).Scan(ctx, &workspaceID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return errPublicationNotFound
		}
		return err
	}
	return authorize(workspaceID)
}

func (h *PublicationHandler) guardPrimaryPublicationJobsTx(ctx context.Context, tx bun.Tx, publicationID string, allowPublishedAccepted bool) error {
	if err := h.lockActivePrimaryPublicationJobsTx(ctx, tx, publicationID); err != nil {
		return err
	}
	if err := h.rejectProcessingPrimaryPublicationJobTx(ctx, tx, publicationID); err != nil {
		return err
	}
	if allowPublishedAccepted {
		return h.rejectUnpublishedProtectedPrimaryPublicationJobTx(ctx, tx, publicationID)
	}
	return h.rejectProtectedPrimaryPublicationJobTx(ctx, tx, publicationID)
}

func publicationPathID(value string) string {
	decoded, err := url.PathUnescape(value)
	if err != nil {
		return value
	}
	return decoded
}

func lockPublicationMutationTx(ctx context.Context, tx bun.Tx, publicationID string) error {
	if err := lockPrimaryPublicationQueueTx(ctx, tx, publicationID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return errPublicationNotFound
		}
		return err
	}
	return nil
}

// publicationCategoryProblem keeps a categorized cause's own problem, such as
// a workspace access denial, and otherwise names the category as the code.
func publicationCategoryProblem(err error, category publicationservice.ErrorCategory, fallback string) *ErrorModel {
	var problem *ErrorModel
	if errors.As(err, &problem) && category != publicationservice.ErrorTemporaryUnavailable {
		return problem
	}
	code := string(category)
	switch category {
	case publicationservice.ErrorInvalidInput:
		return newProblem(http.StatusBadRequest, code, err.Error())
	case publicationservice.ErrorAccessDenied:
		return newProblem(http.StatusForbidden, problemWorkspaceAccessDenied, errWorkspaceAccessDenied)
	case publicationservice.ErrorNotFound:
		return newProblem(http.StatusNotFound, code, err.Error())
	case publicationservice.ErrorRevisionConflict, publicationservice.ErrorInvalidLifecycleState,
		publicationservice.ErrorProviderReadiness:
		return newProblem(http.StatusConflict, code, err.Error())
	case publicationservice.ErrorTemporaryUnavailable:
		return newProblem(http.StatusServiceUnavailable, code, fmt.Sprintf("%s: %v", fallback, err))
	}
	return nil
}

func publicationMutationHTTPError(err error, fallback string) error {
	var conflict *drafts.ConflictError
	if errors.As(err, &conflict) {
		return conflict
	}
	if category, ok := publicationservice.CategoryOf(err); ok {
		if problem := publicationCategoryProblem(err, category, fallback); problem != nil {
			return problem
		}
	}
	var statusErr huma.StatusError
	if errors.As(err, &statusErr) {
		return statusErr
	}
	switch {
	case errors.As(err, new(*providerreadiness.NotReadyError)):
		return huma.Error409Conflict(err.Error())
	case errors.Is(err, publicationauth.ErrReviewRequired):
		return huma.Error409Conflict(err.Error())
	case errors.Is(err, errPublicationNotFound):
		return huma.Error404NotFound(errPublicationNotFound.Error())
	case errors.Is(err, errPublicationAlreadyProcessing):
		return huma.Error409Conflict(errPublicationAlreadyProcessing.Error())
	case errors.Is(err, errPublicationNotEditable),
		errors.Is(err, errPublicationNotScheduled),
		errors.Is(err, errPublicationScheduleConflict),
		errors.Is(err, errPublicationScheduleFuture),
		errors.Is(err, errPublicationValidationBlocked),
		errors.Is(err, errPublicationScheduleRequired):
		return huma.Error400BadRequest(err.Error())
	default:
		return huma.Error500InternalServerError(fallback)
	}
}

func isPublicationEditable(status string) bool {
	return status == models.PublicationStatusDraft || status == models.PublicationStatusScheduled
}

func (h *PublicationHandler) loadRenditionWithPublication(ctx context.Context, renditionID, userID string) (*models.Rendition, *models.Publication, error) {
	var rendition models.Rendition
	if err := h.db.NewSelect().Model(&rendition).Where("id = ?", renditionID).Scan(ctx); err != nil {
		return nil, nil, huma.Error404NotFound("rendition not found")
	}
	publication, err := h.loadPublication(ctx, rendition.PublicationID, userID)
	if err != nil {
		return nil, nil, err
	}
	return &rendition, publication, nil
}

func (h *PublicationHandler) loadRenditionWithPublicationForEdit(ctx context.Context, renditionID, userID string) (*models.Rendition, *models.Publication, error) {
	rendition, publication, err := h.loadRenditionWithPublication(ctx, renditionID, userID)
	if err != nil {
		return nil, nil, err
	}
	if err := requireWorkspaceLevel(ctx, h.db, publication.WorkspaceID, userID, workspaceaccess.LevelEdit); err != nil {
		return nil, nil, err
	}
	return rendition, publication, nil
}

func (h *PublicationHandler) loadRenditionMediaWithDB(ctx context.Context, db bun.IDB, ids []string) (map[string][]MediaSummary, []MediaSummary, error) {
	out := map[string][]MediaSummary{}
	publicationMedia := []MediaSummary{}
	if len(ids) == 0 {
		return out, publicationMedia, nil
	}
	var rows []struct {
		RenditionID          string `bun:"rendition_id"`
		Role                 string `bun:"role"`
		DisplayOrder         int    `bun:"display_order"`
		AltText              string `bun:"context_alt_text"`
		ThumbnailTimestampMS int    `bun:"thumbnail_timestamp_ms"`
		models.MediaAttachment
	}
	if err := db.NewSelect().
		TableExpr("rendition_media AS rm").
		ColumnExpr("rm.rendition_id, rm.role, rm.display_order, rm.alt_text AS context_alt_text, rm.thumbnail_timestamp_ms").
		ColumnExpr("m.*").
		Join("JOIN media_attachments AS m ON m.id = rm.media_id").
		Where("rm.rendition_id IN (?)", bun.List(ids)).
		Order("rm.rendition_id ASC", "rm.display_order ASC").
		Scan(ctx, &rows); err != nil {
		return nil, nil, huma.Error500InternalServerError("failed to load rendition media")
	}
	seenPublicationMedia := map[string]struct{}{}
	for _, row := range rows {
		item := mediaSummary(row.MediaAttachment, row.Role, row.DisplayOrder, row.AltText, row.ThumbnailTimestampMS)
		if item.Role == "text_card" {
			continue
		}
		out[row.RenditionID] = append(out[row.RenditionID], item)
		if _, ok := seenPublicationMedia[item.ID]; !ok {
			seenPublicationMedia[item.ID] = struct{}{}
			publicationMedia = append(publicationMedia, item)
		}
	}
	sort.Slice(publicationMedia, func(i, j int) bool { return publicationMedia[i].DisplayOrder < publicationMedia[j].DisplayOrder })
	return out, publicationMedia, nil
}

func (h *PublicationHandler) loadAccounts(ctx context.Context, workspaceID string, accountIDs []string) (map[string]models.SocialAccount, error) {
	uniqueIDs := uniqueNonEmpty(accountIDs)
	if len(uniqueIDs) == 0 {
		return map[string]models.SocialAccount{}, nil
	}
	var accounts []models.SocialAccount
	if err := h.db.NewSelect().Model(&accounts).
		Where("workspace_id = ?", workspaceID).
		Where("is_active = ?", true).
		Where("id IN (?)", bun.List(uniqueIDs)).
		Scan(ctx); err != nil {
		return nil, huma.Error500InternalServerError("failed to validate social accounts")
	}
	if len(accounts) != len(uniqueIDs) {
		return nil, huma.Error400BadRequest("one or more social accounts are invalid, disconnected, or outside this workspace")
	}
	if err := requireExternalAccountGrants(ctx, h.db, workspaceID, socialAccountIDs(accounts)); err != nil {
		return nil, err
	}
	out := make(map[string]models.SocialAccount, len(accounts))
	for _, account := range accounts {
		out[account.ID] = account
	}
	return out, nil
}

func requireExternalDelegatedScope(ctx context.Context, required string) error {
	if middleware.GetInstallationID(ctx) == "" {
		return nil
	}
	if slices.Contains(strings.Fields(middleware.GetDelegatedScopes(ctx)), required) {
		return nil
	}
	return huma.Error403Forbidden("external application is missing the required permission")
}

// requireExternalPublicationAccounts checks every stored destination of the
// publication, including ones the request omits or removes.
func (h *PublicationHandler) requireExternalPublicationAccounts(ctx context.Context, publicationID string) error {
	if middleware.GetInstallationID(ctx) == "" {
		return nil
	}
	publicationID = publicationPathID(publicationID)
	var workspaceID string
	if err := h.db.NewSelect().Model((*models.Publication)(nil)).Column("workspace_id").
		Where("id = ?", publicationID).Scan(ctx, &workspaceID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return newProblem(http.StatusInternalServerError, problemAccountGrantsUnverified, "failed to validate publication account grants")
	}
	var accountIDs []string
	if err := h.db.NewSelect().Model((*models.Rendition)(nil)).
		ColumnExpr("DISTINCT social_account_id").
		Where("publication_id = ?", publicationID).
		Scan(ctx, &accountIDs); err != nil {
		return newProblem(http.StatusInternalServerError, problemAccountGrantsUnverified, "failed to validate publication account grants")
	}
	return requireExternalAccountGrants(ctx, h.db, workspaceID, accountIDs)
}

func (h *PublicationHandler) filterExternalPublicationRenditions(ctx context.Context, publication *PublicationResponse) error {
	if publication == nil || len(publication.Renditions) == 0 {
		return nil
	}
	accountIDs := make([]string, 0, len(publication.Renditions))
	for _, rendition := range publication.Renditions {
		accountIDs = append(accountIDs, rendition.SocialAccountID)
	}
	allowed, err := grantedExternalAccountIDs(ctx, h.db, publication.WorkspaceID, accountIDs)
	if err != nil || allowed == nil {
		return err
	}
	filtered := publication.Renditions[:0]
	for _, rendition := range publication.Renditions {
		if _, ok := allowed[rendition.SocialAccountID]; ok {
			filtered = append(filtered, rendition)
		}
	}
	publication.Renditions = filtered
	return nil
}

func (h *PublicationHandler) validateMediaBelongsToWorkspace(ctx context.Context, workspaceID string, mediaIDs []string) error {
	uniqueIDs := uniqueNonEmpty(mediaIDs)
	if len(uniqueIDs) == 0 {
		return nil
	}
	count, err := h.db.NewSelect().
		Model((*models.MediaAttachment)(nil)).
		Where("workspace_id = ?", workspaceID).
		Where("id IN (?)", bun.List(uniqueIDs)).
		Count(ctx)
	if err != nil {
		return huma.Error500InternalServerError("failed to validate media attachments")
	}
	if count != int64(len(uniqueIDs)) {
		return huma.Error400BadRequest("one or more media attachments are invalid or outside this workspace")
	}
	return nil
}
