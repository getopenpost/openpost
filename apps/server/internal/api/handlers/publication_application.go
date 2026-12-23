package handlers

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/google/uuid"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/idempotency"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/drafts"
	"github.com/openpost/backend/internal/services/lifecycle"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/openpost/backend/internal/services/publicationbuilder"
	publicationservice "github.com/openpost/backend/internal/services/publications"
	"github.com/openpost/backend/internal/services/publicationtracking"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

// publicationApplication is the shared lifecycle boundary for REST, MCP, CLI,
// and retained Post compatibility adapters. It owns publication access checks,
// aggregate mutation, validation, scheduling, publishing, and retries.
type publicationApplication struct {
	handler *PublicationHandler
	now     func() time.Time
	newID   func() string
}

var durableBuildCommitExpiry = time.Date(9999, time.December, 31, 23, 59, 59, 0, time.UTC)

type publicationEnqueueResult = publicationservice.EnqueueResult

func publicationApplicationError(err error) error {
	if err == nil {
		return nil
	}
	if _, ok := publicationservice.CategoryOf(err); ok {
		return err
	}
	if known := knownPublicationApplicationError(err); known != nil {
		return known
	}
	if status := publicationStatusError(err); status != nil {
		return status
	}
	log.Printf("publicationApplicationError: unrecognized error (category=ErrorTemporaryUnavailable): %v", err)
	return publicationservice.NewError(publicationservice.ErrorTemporaryUnavailable, err)
}

func knownPublicationApplicationError(err error) error {
	var notReady *providerreadiness.NotReadyError
	if errors.As(err, &notReady) {
		return publicationservice.NewError(publicationservice.ErrorProviderReadiness, err)
	}
	if isDraftRevisionConflict(err) {
		return publicationservice.NewError(publicationservice.ErrorRevisionConflict, err)
	}
	if errors.Is(err, idempotency.ErrConflict) || errors.Is(err, idempotency.ErrInProgress) {
		return publicationservice.NewError(publicationservice.ErrorInvalidLifecycleState, err)
	}
	if errors.Is(err, idempotency.ErrInvalid) {
		return publicationservice.NewError(publicationservice.ErrorInvalidInput, err)
	}
	switch {
	case errors.Is(err, errPublicationNotFound):
		return publicationservice.NewError(publicationservice.ErrorNotFound, err)
	case errors.Is(err, publicationauth.ErrReviewRequired), errors.Is(err, publicationtracking.ErrUnavailable), errors.Is(err, errPublicationNotEditable), errors.Is(err, errPublicationNotScheduled),
		errors.Is(err, errPublicationAlreadyProcessing):
		return publicationservice.NewError(publicationservice.ErrorInvalidLifecycleState, err)
	case errors.Is(err, errPublicationScheduleConflict), errors.Is(err, errPublicationScheduleFuture),
		errors.Is(err, errPublicationValidationBlocked), errors.Is(err, errPublicationScheduleRequired):
		return publicationservice.NewError(publicationservice.ErrorInvalidInput, err)
	}
	return nil
}

func publicationStatusError(err error) error {
	var statusErr interface {
		error
		GetStatus() int
	}
	if errors.As(err, &statusErr) {
		switch statusErr.GetStatus() {
		case 400:
			return publicationservice.NewError(publicationservice.ErrorInvalidInput, err)
		case 401, 403:
			return publicationservice.NewError(publicationservice.ErrorAccessDenied, err)
		case 404:
			return publicationservice.NewError(publicationservice.ErrorNotFound, err)
		case 409:
			return publicationservice.NewError(publicationservice.ErrorInvalidLifecycleState, err)
		}
	}
	return nil
}

func categorizePublicationError(err *error) {
	if err != nil {
		*err = publicationApplicationError(*err)
	}
}

var _ publicationservice.Application = publicationApplication{}

func (h *PublicationHandler) publicationApplication() publicationApplication {
	return publicationApplication{
		handler: h,
		now:     func() time.Time { return time.Now().UTC() },
		newID:   uuid.NewString,
	}
}

// BuilderApplication exposes the same canonical mutation boundary to the
// trusted AI build handoff without creating a second Publication write path.
func (h *PublicationHandler) BuilderApplication() publicationbuilder.PublicationApplication {
	return h.publicationApplication()
}

func (commands publicationApplication) Get(
	ctx context.Context,
	userID string,
	publicationID string,
) (result PublicationResponse, err error) {
	defer categorizePublicationError(&err)
	return commands.handler.loadPublicationResponse(ctx, publicationID, userID)
}

func (commands publicationApplication) List(
	ctx context.Context,
	userID string,
	input ListPublicationsInput,
) (result publicationservice.ListPage, err error) {
	defer categorizePublicationError(&err)
	reviewOnly, err := requireReviewScope(ctx, commands.handler.db, input.WorkspaceID, userID)
	if err != nil {
		return publicationservice.ListPage{}, err
	}
	reviewerID := ""
	if reviewOnly {
		reviewerID = userID
	}
	page, err := commands.handler.listPublicationsPage(ctx, &input, reviewerID)
	if err != nil {
		return publicationservice.ListPage{}, err
	}
	// Results belong to analytics, so delegated and token reads of posts never carry them.
	if !reviewOnly && middleware.GetSessionID(ctx) != "" {
		if err := attachHeadlineMetrics(ctx, commands.handler.db, input.WorkspaceID, page.Body); err != nil {
			return publicationservice.ListPage{}, err
		}
	}
	return publicationservice.ListPage{
		TotalCount: page.TotalCount, Limit: page.Limit, Offset: page.Offset,
		NextOffset: page.NextOffset, NextCursor: page.NextCursor, HasMore: page.HasMore,
		Publications: page.Body,
	}, nil
}

func (commands publicationApplication) History(
	ctx context.Context,
	userID string,
	publicationID string,
	limit int,
	cursor string,
) (result publicationservice.HistoryPage, err error) {
	defer categorizePublicationError(&err)
	publication, err := commands.handler.loadPublication(ctx, publicationID, userID)
	if err != nil {
		return publicationservice.HistoryPage{}, err
	}
	events, nextCursor, hasMore, err := commands.handler.listPublicationHistory(ctx, publication, limit, cursor)
	return publicationservice.HistoryPage{Events: events, NextCursor: nextCursor, HasMore: hasMore}, err
}

func (commands publicationApplication) Create(
	ctx context.Context,
	userID string,
	input CreatePublicationBody,
) (publicationResult PublicationResponse, err error) {
	ctx, cleanupTextCards := commands.handler.textCards.Mutation(ctx)
	defer cleanupTextCards()

	defer categorizePublicationError(&err)
	prepared, err := commands.prepareCreate(ctx, userID, input)
	if err != nil {
		return PublicationResponse{}, err
	}
	publication := publicationModelFromCreate(prepared.input, userID, publicationCreationSource(ctx, userID), prepared.repostOverrideJSON, prepared.now)
	result, err := commands.persistCreate(ctx, publication, prepared)
	if err != nil {
		return PublicationResponse{}, fmt.Errorf("persist publication creation: %w", err)
	}
	return result, nil
}

func (commands publicationApplication) CreateIdempotent(
	ctx context.Context,
	userID string,
	input CreatePublicationBody,
	request idempotency.Request,
) (publicationResult PublicationResponse, replayed bool, err error) {
	ctx, cleanupTextCards := commands.handler.textCards.Mutation(ctx)
	defer cleanupTextCards()

	defer categorizePublicationError(&err)
	prepared, err := commands.prepareCreate(ctx, userID, input)
	if err != nil {
		return PublicationResponse{}, false, err
	}
	publication := publicationModelFromCreate(prepared.input, userID, publicationCreationSource(ctx, userID), prepared.repostOverrideJSON, prepared.now)
	request.RequestHash, err = idempotency.Hash(prepared.input)
	if err != nil {
		return PublicationResponse{}, false, err
	}
	request.ResourceID = publication.ID
	result, err := idempotency.Execute(ctx, commands.handler.db, request, func(txCtx context.Context, tx bun.Tx) (PublicationResponse, error) {
		return commands.persistCreateTx(txCtx, tx, publication, prepared)
	})
	if err != nil {
		return PublicationResponse{}, false, fmt.Errorf("persist idempotent publication creation: %w", err)
	}
	return result.Value, result.Replayed, nil
}

// CreateFromWorkflow replays the accepted draft before resolving the source post or
// Social Set defaults. A run's frozen input remains the identity across worker restarts.
func (commands publicationApplication) CreateFromWorkflow(ctx context.Context, userID string, draft workflowDraftInput, request idempotency.Request) (PublicationResponse, error) {
	input := draft.CreatePublicationBody
	ctx, cleanupTextCards := commands.handler.textCards.Mutation(ctx)
	defer cleanupTextCards()

	if err := requireWorkspaceLevel(ctx, commands.handler.db, input.WorkspaceID, userID, workspaceaccess.LevelEdit); err != nil {
		return PublicationResponse{}, err
	}
	hash, err := idempotency.Hash(draft)
	if err != nil {
		return PublicationResponse{}, err
	}
	request.RequestHash = hash
	replay, found, err := idempotency.Replay[PublicationResponse](ctx, commands.handler.db, request)
	if found || err != nil {
		return replay.Value, err
	}
	if draft.Source != nil {
		if err := commands.copyWorkflowPost(ctx, *draft.Source, &input); err != nil {
			return PublicationResponse{}, err
		}
	}
	prepared, err := commands.prepareCreate(ctx, userID, input)
	if err != nil {
		return PublicationResponse{}, err
	}
	// No one picks destinations during a run, so a draft without them would
	// only fail later at approval or open in the composer with its defaults.
	if len(prepared.input.Renditions) == 0 {
		return PublicationResponse{}, huma.Error400BadRequest("Select at least one destination")
	}
	publication := publicationModelFromCreate(prepared.input, userID, publicationCreationSource(ctx, userID), prepared.repostOverrideJSON, prepared.now)
	request.ResourceID = publication.ID
	result, err := idempotency.Execute(ctx, commands.handler.db, request, func(txCtx context.Context, tx bun.Tx) (PublicationResponse, error) {
		return commands.persistCreateTx(txCtx, tx, publication, prepared)
	})
	return result.Value, err
}

// CreateFromBuild commits one ready AI build through the canonical Publication
// application. The build ID is the durable idempotency key, and source media is
// rechecked in the same transaction that creates its references.
func (commands publicationApplication) CreateFromBuild(
	ctx context.Context,
	userID string,
	buildID string,
	input CreatePublicationBody,
	readyMediaIDs []string,
) (publicationResult PublicationResponse, err error) {
	ctx, cleanupTextCards := commands.handler.textCards.Mutation(ctx)
	defer cleanupTextCards()

	defer categorizePublicationError(&err)
	prepared, err := commands.prepareCreate(ctx, userID, input)
	if err != nil {
		return PublicationResponse{}, err
	}
	publication := publicationModelFromCreate(prepared.input, userID, publicationCreationSource(ctx, userID), prepared.repostOverrideJSON, prepared.now)
	request := idempotency.Request{
		PrincipalID: "user:" + strings.TrimSpace(userID),
		WorkspaceID: prepared.input.WorkspaceID,
		OperationID: "commit-publication-build",
		Key:         strings.TrimSpace(buildID),
		HTTPStatus:  200,
		ResourceID:  publication.ID,
		ExpiresAt:   durableBuildCommitExpiry,
	}
	request.RequestHash, err = idempotency.Hash(prepared.input)
	if err != nil {
		return PublicationResponse{}, err
	}
	result, err := idempotency.Execute(ctx, commands.handler.db, request, func(txCtx context.Context, tx bun.Tx) (PublicationResponse, error) {
		if err := validateReadyPublicationMediaTx(txCtx, tx, prepared.input, readyMediaIDs); err != nil {
			return PublicationResponse{}, err
		}
		return commands.persistCreateTx(txCtx, tx, publication, prepared)
	})
	if err != nil {
		return PublicationResponse{}, fmt.Errorf("persist publication build handoff: %w", err)
	}
	return result.Value, nil
}

// Update commits the aggregate, canonical segments, destination renditions,
// schedule job, linked text editor, and revision audit as one transaction.
// The application boundary loads and authorizes the aggregate before mutation.
type preparedPublicationUpdate struct {
	existing   *models.Publication
	input      PublicationUpdateBody
	accountMap map[string]models.SocialAccount
	now        time.Time
}

func (commands publicationApplication) Update(
	ctx context.Context,
	userID string,
	publicationID string,
	input PublicationUpdateBody,
) error {
	_, err := commands.updateWithResponse(ctx, userID, publicationID, input)
	return err
}

// updateWithResponse returns the response committed by the update, so callers
// report the revision they wrote rather than one read after the transaction.
func (commands publicationApplication) updateWithResponse(
	ctx context.Context,
	userID string,
	publicationID string,
	input PublicationUpdateBody,
) (response PublicationResponse, err error) {
	ctx, cleanupTextCards := commands.handler.textCards.Mutation(ctx)
	defer cleanupTextCards()

	defer categorizePublicationError(&err)
	prepared, err := commands.prepareUpdate(ctx, userID, publicationID, input)
	if err != nil {
		return PublicationResponse{}, err
	}
	err = commands.handler.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		var txErr error
		response, txErr = commands.updateTx(txCtx, tx, userID, prepared)
		return txErr
	})
	if err != nil {
		return PublicationResponse{}, err
	}
	return response, nil
}

func (commands publicationApplication) UpdateIdempotent(
	ctx context.Context,
	userID string,
	publicationID string,
	input PublicationUpdateBody,
	request idempotency.Request,
) (publicationResult PublicationResponse, replayed bool, err error) {
	ctx, cleanupTextCards := commands.handler.textCards.Mutation(ctx)
	defer cleanupTextCards()

	defer categorizePublicationError(&err)
	prepared, err := commands.prepareUpdate(ctx, userID, publicationID, input)
	if err != nil {
		return PublicationResponse{}, false, err
	}
	request.WorkspaceID = prepared.existing.WorkspaceID
	request.ResourceID = prepared.existing.ID
	request.RequestHash, err = idempotency.Hash(struct {
		PublicationID string                `json:"publication_id"`
		Input         PublicationUpdateBody `json:"input"`
	}{PublicationID: prepared.existing.ID, Input: prepared.input})
	if err != nil {
		return PublicationResponse{}, false, err
	}
	result, err := idempotency.Execute(ctx, commands.handler.db, request, func(txCtx context.Context, tx bun.Tx) (PublicationResponse, error) {
		return commands.updateTx(txCtx, tx, userID, prepared)
	})
	if err != nil {
		return PublicationResponse{}, false, err
	}
	return result.Value, result.Replayed, nil
}

//nolint:gocyclo // Validation mirrors the aggregate fields committed by updateTx.
func (commands publicationApplication) prepareUpdate(
	ctx context.Context,
	userID string,
	publicationID string,
	input PublicationUpdateBody,
) (preparedPublicationUpdate, error) {
	if input.RandomDelayMinutes != nil && input.InheritRandomDelay {
		return preparedPublicationUpdate{}, publicationservice.NewError(publicationservice.ErrorInvalidInput, errors.New("random_delay_minutes and inherit_random_delay cannot be used together"))
	}
	if input.RandomDelayMinutes != nil && (*input.RandomDelayMinutes < 0 || *input.RandomDelayMinutes > 60) {
		return preparedPublicationUpdate{}, publicationservice.NewError(publicationservice.ErrorInvalidInput, errors.New("random_delay_minutes must be between 0 and 60"))
	}
	existing, err := commands.handler.loadPublicationForEdit(ctx, publicationID, userID)
	if err != nil {
		return preparedPublicationUpdate{}, err
	}
	if input.SocialSetID != nil &&
		*input.SocialSetID != "" &&
		*input.SocialSetID != existing.SocialSetID {
		if _, err := loadSocialSetSnapshot(ctx, commands.handler.db, existing.WorkspaceID, *input.SocialSetID); err != nil {
			return preparedPublicationUpdate{}, err
		}
	}
	if input.Segments != nil {
		if err := commands.handler.validateMediaBelongsToWorkspace(
			ctx,
			existing.WorkspaceID,
			allPublicationMediaIDs(nil, input.Segments, nil),
		); err != nil {
			return preparedPublicationUpdate{}, err
		}
	}
	accountMap := map[string]models.SocialAccount{}
	if input.Renditions != nil {
		var err error
		accountMap, err = commands.handler.loadAccounts(
			ctx,
			existing.WorkspaceID,
			renditionAccountIDs(input.Renditions),
		)
		if err != nil {
			return preparedPublicationUpdate{}, err
		}
		if err := commands.handler.validateMediaBelongsToWorkspace(
			ctx,
			existing.WorkspaceID,
			allPublicationMediaIDs(nil, nil, input.Renditions),
		); err != nil {
			return preparedPublicationUpdate{}, err
		}
	}
	if input.RepostOverride != nil {
		normalized, err := commands.handler.validateRepostOverride(
			ctx,
			existing.WorkspaceID,
			userID,
			*input.RepostOverride,
		)
		if err != nil {
			return preparedPublicationUpdate{}, publicationservice.NewError(publicationservice.ErrorInvalidInput, err)
		}
		input.RepostOverride = &normalized
	}
	return preparedPublicationUpdate{
		existing: existing, input: input, accountMap: accountMap, now: commands.now().UTC(),
	}, nil
}

//nolint:gocyclo // Aggregate replacement and revision tracking must remain atomic.
func (commands publicationApplication) updateTx(
	ctx context.Context,
	tx bun.Tx,
	userID string,
	prepared preparedPublicationUpdate,
) (PublicationResponse, error) {
	publication, err := commands.handler.loadEditablePublicationTx(ctx, tx, prepared.existing.ID)
	if err != nil {
		return PublicationResponse{}, err
	}
	if publication.Revision != prepared.input.ExpectedRevision {
		return PublicationResponse{}, commands.handler.publicationRevisionConflict(ctx, tx, publication, prepared.input.ExpectedRevision)
	}
	before, err := commands.handler.loadPublicationRevisionResponseTx(ctx, tx, publication)
	if err != nil {
		return PublicationResponse{}, err
	}
	clearQueuedSchedule, rescheduleQueuedJob, err := applyPublicationScheduleUpdate(
		publication,
		prepared.input.ScheduledAt,
		prepared.input.ClearSchedule,
		prepared.now,
	)
	if err != nil {
		return PublicationResponse{}, err
	}
	applyPublicationFieldUpdates(publication, prepared.input)
	publication.UpdatedAt = prepared.now
	publication.Revision++
	if clearQueuedSchedule {
		if err := commands.handler.clearPublicationScheduleTx(ctx, tx, publication.ID, prepared.now); err != nil {
			return PublicationResponse{}, err
		}
	}
	result, err := tx.NewUpdate().
		Model(publication).
		Where("id = ? AND revision = ?", publication.ID, prepared.input.ExpectedRevision).
		Exec(ctx)
	if err != nil {
		return PublicationResponse{}, err
	}
	if affected, _ := result.RowsAffected(); affected == 0 {
		return PublicationResponse{}, commands.handler.publicationRevisionConflict(ctx, tx, publication, prepared.input.ExpectedRevision)
	}
	if prepared.input.Segments != nil {
		if err := commands.handler.replacePublicationSegments(ctx, tx, publication, prepared.input.Segments); err != nil {
			return PublicationResponse{}, err
		}
	} else if prepared.input.SourceText != nil {
		if err := syncPublicationFirstSegmentBodyTx(
			ctx,
			tx,
			publication.ID,
			*prepared.input.SourceText,
			prepared.now,
		); err != nil {
			return PublicationResponse{}, err
		}
	}
	if prepared.input.Renditions != nil {
		if err := commands.handler.replaceAllPublicationRenditions(
			ctx,
			tx,
			publication,
			prepared.input.Segments,
			prepared.input.Renditions,
			prepared.accountMap,
		); err != nil {
			return PublicationResponse{}, err
		}
	}
	resolveFormats := prepared.input.Renditions == nil && (prepared.input.Segments != nil || prepared.input.SourceText != nil)
	if err := commands.handler.refreshPublicationTextCards(ctx, tx, publication.ID, resolveFormats, publicationTextCardIDs(before.response)...); err != nil {
		return PublicationResponse{}, err
	}
	response, err := commands.handler.loadPublicationRevisionResponseTx(ctx, tx, publication)
	if err != nil {
		return PublicationResponse{}, err
	}
	changedDomains := publicationservice.ChangedAuthoredDomains(before.authored, response.authored)
	invalidated, err := commands.handler.invalidatePublicationReviewTx(ctx, tx, publication, changedDomains)
	if err != nil {
		return PublicationResponse{}, err
	}
	if invalidated {
		rescheduleQueuedJob = false
	}

	if rescheduleQueuedJob {
		runAt, effectiveDelay, err := commands.handler.resolveScheduledPublicationRunAtTx(
			ctx, tx, publication, prepared.now,
		)
		if err != nil {
			return PublicationResponse{}, err
		}
		publication.ActualRunAt = runAt
		publication.RandomDelayMinutes = effectiveDelay
		if _, err := tx.NewUpdate().Model((*models.Publication)(nil)).
			Set("actual_run_at = ?", runAt).
			Set("random_delay_minutes = ?", effectiveDelay).
			Where("id = ?", publication.ID).Exec(ctx); err != nil {
			return PublicationResponse{}, err
		}
		if _, err := commands.handler.replacePublicationJobTx(
			ctx, tx, publication.ID, runAt,
		); err != nil {
			return PublicationResponse{}, err
		}
	}
	response, err = commands.handler.loadPublicationRevisionResponseTx(ctx, tx, publication)
	if err != nil {
		return PublicationResponse{}, err
	}

	if err := drafts.RecordChange(
		ctx,
		tx,
		drafts.AggregatePublication,
		publication.ID,
		publication.Revision,
		changedDomains,
		userID,
		prepared.now,
	); err != nil {
		return PublicationResponse{}, err
	}
	eventType := lifecycle.EventDraftUpdated
	eventMessage := "Publication draft updated"
	switch {
	case prepared.input.ClearSchedule:
		eventType = lifecycle.EventCancelled
		eventMessage = "Publication schedule cancelled"
	case prepared.input.ScheduledAt != nil:
		eventType = lifecycle.EventScheduleChanged
		eventMessage = "Publication schedule changed"
	}
	if _, err := lifecycle.NewService(tx).Record(ctx, lifecycle.EventInput{
		WorkspaceID: publication.WorkspaceID, PublicationID: publication.ID,
		Type: eventType, Status: lifecycle.StatusSucceeded, Message: eventMessage,
		Metadata:       map[string]any{"revision": publication.Revision},
		IdempotencyKey: eventType + ":" + publication.ID + ":" + fmt.Sprint(publication.Revision),
		CreatedAt:      prepared.now,
	}); err != nil {
		return PublicationResponse{}, err
	}
	return response.response, nil
}

func (commands publicationApplication) ReplaceRenditions(
	ctx context.Context,
	userID string,
	publicationID string,
	expectedRevision int,
	renditions []RenditionInput,
) error {
	return commands.Update(ctx, userID, publicationID, PublicationUpdateBody{
		ExpectedRevision: expectedRevision,
		Renditions:       renditions,
	})
}

func (commands publicationApplication) Delete(
	ctx context.Context,
	userID string,
	publicationID string,
	expectedRevision int,
) (err error) {
	defer categorizePublicationError(&err)
	publication, err := commands.handler.loadPublication(ctx, publicationID, userID)
	if err != nil {
		return err
	}
	if err := requireWorkspaceLevel(ctx, commands.handler.db, publication.WorkspaceID, userID, workspaceaccess.LevelEdit); err != nil {
		return err
	}
	return commands.handler.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		current, err := commands.handler.loadPublicationForDeleteTx(txCtx, tx, publication.ID, models.PublicationStatusPublished, models.PublicationStatusFailed)
		if err != nil {
			return err
		}
		if current.Revision != expectedRevision {
			return commands.handler.publicationRevisionConflict(txCtx, tx, current, expectedRevision)
		}
		if err := commands.handler.cancelPendingReplyJobsForDeletedTargetsTx(txCtx, tx, current.ID, nil); err != nil {
			return err
		}
		if _, err := tx.NewDelete().Model((*models.Job)(nil)).
			Where(primaryPublishPublicationJobWhere(), jobTypePublishPublication, current.ID).
			Exec(txCtx); err != nil {
			return fmt.Errorf("delete publication jobs: %w", err)
		}
		result, err := tx.NewDelete().Model((*models.Publication)(nil)).
			Where("id = ? AND revision = ?", current.ID, current.Revision).Exec(txCtx)
		if err != nil {
			return fmt.Errorf("delete publication: %w", err)
		}
		if affected, _ := result.RowsAffected(); affected == 0 {
			latest, loadErr := commands.handler.loadPublicationForDeleteTx(txCtx, tx, current.ID, models.PublicationStatusPublished, models.PublicationStatusFailed)
			if loadErr != nil {
				return loadErr
			}
			return commands.handler.publicationRevisionConflict(txCtx, tx, latest, expectedRevision)
		}
		return nil
	})
}

func (commands publicationApplication) Cancel(
	ctx context.Context,
	userID string,
	publicationID string,
	expectedRevision int,
) error {
	_, err := commands.cancelWithResponse(ctx, userID, publicationID, expectedRevision)
	return err
}

func (commands publicationApplication) cancelWithResponse(
	ctx context.Context,
	userID string,
	publicationID string,
	expectedRevision int,
) (response PublicationResponse, err error) {
	defer categorizePublicationError(&err)
	publication, err := commands.handler.loadPublicationForEdit(ctx, publicationID, userID)
	if err != nil {
		return PublicationResponse{}, err
	}
	if publication.Status != models.PublicationStatusScheduled {
		return PublicationResponse{}, errPublicationNotScheduled
	}
	return commands.updateWithResponse(ctx, userID, publicationID, PublicationUpdateBody{
		ExpectedRevision: expectedRevision,
		ClearSchedule:    true,
	})
}

func (commands publicationApplication) CancelIdempotent(
	ctx context.Context,
	userID string,
	publicationID string,
	expectedRevision int,
	request idempotency.Request,
) (publicationResult PublicationResponse, replayed bool, err error) {
	defer categorizePublicationError(&err)
	publication, err := commands.handler.loadPublication(ctx, publicationID, userID)
	if err != nil {
		return PublicationResponse{}, false, err
	}
	if err := requireWorkspaceLevel(ctx, commands.handler.db, publication.WorkspaceID, userID, workspaceaccess.LevelEdit); err != nil {
		return PublicationResponse{}, false, err
	}
	input := PublicationUpdateBody{ExpectedRevision: expectedRevision, ClearSchedule: true}
	request.WorkspaceID = publication.WorkspaceID
	request.ResourceID = publication.ID
	request.RequestHash, err = idempotency.Hash(struct {
		PublicationID string                `json:"publication_id"`
		Input         PublicationUpdateBody `json:"input"`
	}{PublicationID: publication.ID, Input: input})
	if err != nil {
		return PublicationResponse{}, false, err
	}
	if replay, found, replayErr := idempotency.Replay[PublicationResponse](ctx, commands.handler.db, request); found || replayErr != nil {
		return replay.Value, found && replayErr == nil, replayErr
	}
	if publication.Status != models.PublicationStatusScheduled {
		return PublicationResponse{}, false, errPublicationNotScheduled
	}
	return commands.UpdateIdempotent(ctx, userID, publication.ID, input, request)
}

func (commands publicationApplication) Validate(
	ctx context.Context,
	userID string,
	publicationID string,
) (issues []capabilities.ValidationIssue, err error) {
	defer categorizePublicationError(&err)
	publication, err := commands.handler.loadPublication(ctx, publicationID, userID)
	if err != nil {
		return nil, err
	}
	return commands.handler.validatePublicationByID(ctx, publication.ID)
}

func (commands publicationApplication) Schedule(
	ctx context.Context,
	userID string,
	publicationID string,
	expectedRevision int,
	intent providerreadiness.ExecutionIntent,
) (result publicationEnqueueResult, err error) {
	defer categorizePublicationError(&err)
	publication, err := commands.handler.loadPublicationForEdit(ctx, publicationID, userID)
	if err != nil {
		return publicationEnqueueResult{}, err
	}
	if err := commands.validateForEnqueue(ctx, userID, publication.ID); err != nil {
		return publicationEnqueueResult{}, err
	}
	if err := commands.checkScheduleAdmission(ctx, publication); err != nil {
		return publicationEnqueueResult{}, err
	}
	if err := commands.beforeQueueTransaction(ctx); err != nil {
		return publicationEnqueueResult{}, err
	}
	err = commands.handler.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		var queueErr error
		result, queueErr = commands.handler.queueScheduledPublicationTx(txCtx, tx, publication.ID, expectedRevision, intent)
		return queueErr
	})
	if err == nil {
		commands.handler.captureActivationEvent(ctx, userID, publication.WorkspaceID, result)
	}
	return result, err
}

func (commands publicationApplication) ScheduleIdempotent(
	ctx context.Context,
	userID string,
	publicationID string,
	expectedRevision int,
	intent providerreadiness.ExecutionIntent,
	request idempotency.Request,
) (enqueueResult publicationEnqueueResult, replayed bool, err error) {
	defer categorizePublicationError(&err)
	publication, request, err := commands.prepareEnqueueIdempotency(
		ctx, userID, publicationID, expectedRevision, intent, request,
	)
	if err != nil {
		return publicationEnqueueResult{}, false, err
	}
	if replay, found, replayErr := idempotency.Replay[publicationEnqueueResult](ctx, commands.handler.db, request); found || replayErr != nil {
		return replay.Value, found && replayErr == nil, replayErr
	}
	if err := commands.validateForEnqueue(ctx, userID, publication.ID); err != nil {
		return publicationEnqueueResult{}, false, err
	}
	if err := commands.checkScheduleAdmission(ctx, publication); err != nil {
		return publicationEnqueueResult{}, false, err
	}
	if err := commands.beforeQueueTransaction(ctx); err != nil {
		return publicationEnqueueResult{}, false, err
	}
	result, err := idempotency.ExecuteWithIdentity(
		ctx,
		commands.handler.db,
		request,
		func(txCtx context.Context, tx bun.Tx) (publicationEnqueueResult, error) {
			return commands.handler.queueScheduledPublicationTx(txCtx, tx, publication.ID, expectedRevision, intent)
		},
		func(value publicationEnqueueResult) (string, string) { return publication.ID, value.JobID },
	)
	if err != nil {
		return publicationEnqueueResult{}, false, err
	}
	if !result.Replayed {
		commands.handler.captureActivationEvent(ctx, userID, publication.WorkspaceID, result.Value)
	}
	return result.Value, result.Replayed, nil
}

func (commands publicationApplication) PublishNow(
	ctx context.Context,
	userID string,
	publicationID string,
	expectedRevision int,
	intent providerreadiness.ExecutionIntent,
) (result publicationEnqueueResult, err error) {
	defer categorizePublicationError(&err)
	publication, err := commands.handler.loadPublicationForEdit(ctx, publicationID, userID)
	if err != nil {
		return publicationEnqueueResult{}, err
	}
	if err := commands.validateForEnqueue(ctx, userID, publication.ID); err != nil {
		return publicationEnqueueResult{}, err
	}
	result, err = commands.handler.queuePublicationNowExpected(ctx, publication.ID, expectedRevision, intent)
	if err == nil {
		commands.handler.captureActivationEvent(ctx, userID, publication.WorkspaceID, result)
	}
	return result, err
}

func (commands publicationApplication) PublishNowIdempotent(
	ctx context.Context,
	userID string,
	publicationID string,
	expectedRevision int,
	intent providerreadiness.ExecutionIntent,
	request idempotency.Request,
) (enqueueResult publicationEnqueueResult, replayed bool, err error) {
	defer categorizePublicationError(&err)
	publication, request, err := commands.prepareEnqueueIdempotency(
		ctx, userID, publicationID, expectedRevision, intent, request,
	)
	if err != nil {
		return publicationEnqueueResult{}, false, err
	}
	if replay, found, replayErr := idempotency.Replay[publicationEnqueueResult](ctx, commands.handler.db, request); found || replayErr != nil {
		return replay.Value, found && replayErr == nil, replayErr
	}
	if err := commands.validateForEnqueue(ctx, userID, publication.ID); err != nil {
		return publicationEnqueueResult{}, false, err
	}
	if err := commands.beforeQueueTransaction(ctx); err != nil {
		return publicationEnqueueResult{}, false, err
	}
	result, err := idempotency.ExecuteWithIdentity(
		ctx,
		commands.handler.db,
		request,
		func(txCtx context.Context, tx bun.Tx) (publicationEnqueueResult, error) {
			return commands.handler.queuePublicationWithRunAtTx(
				txCtx,
				tx,
				publication.ID,
				expectedRevision,
				publicationauth.PolicyImmediate,
				intent,
				func(_ *models.Publication, now time.Time) (time.Time, error) { return now, nil },
			)
		},
		func(value publicationEnqueueResult) (string, string) { return publication.ID, value.JobID },
	)
	if err != nil {
		return publicationEnqueueResult{}, false, err
	}
	if !result.Replayed {
		commands.handler.captureActivationEvent(ctx, userID, publication.WorkspaceID, result.Value)
	}
	return result.Value, result.Replayed, nil
}

// checkScheduleAdmission rejects an unscheduled Publication before reading
// monthly usage for a zero time, and skips the advisory quota read when the
// queued schedule already reserved usage. The queue transaction re-checks both.
func (commands publicationApplication) checkScheduleAdmission(ctx context.Context, publication *models.Publication) error {
	if publication.ScheduledAt.IsZero() {
		return errPublicationScheduleRequired
	}
	charged, err := commands.handler.publicationScheduleUsageCharged(ctx, commands.handler.db, publication)
	if err != nil {
		return err
	}
	if charged {
		return nil
	}
	return commands.handler.checkScheduledPublicationQuota(ctx, publication.WorkspaceID, publication.ScheduledAt)
}

func (commands publicationApplication) beforeQueueTransaction(ctx context.Context) error {
	if commands.handler.beforeQueueTransaction == nil {
		return nil
	}
	return commands.handler.beforeQueueTransaction(ctx)
}

func (commands publicationApplication) prepareEnqueueIdempotency(
	ctx context.Context,
	userID string,
	publicationID string,
	expectedRevision int,
	intent providerreadiness.ExecutionIntent,
	request idempotency.Request,
) (*models.Publication, idempotency.Request, error) {
	publication, err := commands.handler.loadPublication(ctx, publicationID, userID)
	if err != nil {
		return nil, request, err
	}
	if err := requireWorkspaceLevel(ctx, commands.handler.db, publication.WorkspaceID, userID, workspaceaccess.LevelEdit); err != nil {
		return nil, request, err
	}
	request.WorkspaceID = publication.WorkspaceID
	request.ResourceID = publication.ID
	request.RequestHash, err = idempotency.Hash(struct {
		PublicationID    string                            `json:"publication_id"`
		ExpectedRevision int                               `json:"expected_revision"`
		Intent           providerreadiness.ExecutionIntent `json:"execution_intent"`
	}{publication.ID, expectedRevision, intent})
	return publication, request, err
}

func (commands publicationApplication) validateForEnqueue(ctx context.Context, userID, publicationID string) error {
	issues, err := commands.Validate(ctx, userID, publicationID)
	if err != nil {
		return err
	}
	return publicationApplicationError(publicationValidationError(issues))
}

func (commands publicationApplication) RetryRendition(
	ctx context.Context,
	userID,
	publicationID,
	accountID,
	targetKey string,
) (jobIDResult string, err error) {
	defer categorizePublicationError(&err)
	publication, err := commands.handler.loadPublication(ctx, publicationID, userID)
	if err != nil {
		return "", err
	}
	if err := requireWorkspaceLevel(ctx, commands.handler.db, publication.WorkspaceID, userID, workspaceaccess.LevelEdit); err != nil {
		return "", err
	}
	var renditions []models.Rendition
	query := commands.handler.db.NewSelect().
		Model(&renditions).
		Where("publication_id = ?", publication.ID).
		Where("social_account_id = ?", accountID).
		Order("id ASC")
	if targetKey != "" {
		query = query.Where("target_key = ?", strings.TrimSpace(targetKey))
	}
	if err := query.Scan(ctx); err != nil {
		return "", publicationservice.NewError(publicationservice.ErrorTemporaryUnavailable, errors.New("failed to load rendition"))
	}
	if len(renditions) == 0 {
		return "", publicationservice.NewError(publicationservice.ErrorNotFound, errors.New("rendition not found"))
	}
	if len(renditions) > 1 {
		return "", publicationservice.NewError(publicationservice.ErrorInvalidInput, errors.New("target_key is required when an account has multiple publication destinations"))
	}
	rendition := renditions[0]
	delivery, err := lifecycle.RetryableDelivery(ctx, commands.handler.db, rendition)
	if err != nil {
		return "", retryEligibilityError(err)
	}

	jobID := commands.newID()
	batchID := commands.newID()
	now := commands.now().UTC()
	payload := mustJSON(map[string]string{
		"publication_id":             publication.ID,
		"rendition_id":               rendition.ID,
		"authorization_batch_id":     batchID,
		"authorization_scheduled_at": now.Format(time.RFC3339Nano),
	})
	err = commands.handler.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		return commands.retryRenditionTx(txCtx, tx, publication, &rendition, delivery, jobID, batchID, payload, now)
	})
	return jobID, err
}

// retryEligibilityError presents the lifecycle retry rule's refusals as
// lifecycle-state errors and its read failures as temporary ones.
func retryEligibilityError(err error) error {
	for _, refusal := range []error{lifecycle.ErrRetryNotFailed, lifecycle.ErrRetryNeedsRecovery, lifecycle.ErrRetryNoSafeOutcome, lifecycle.ErrRetryOutcomeChanged, lifecycle.ErrRetryCorrected} {
		if errors.Is(err, refusal) {
			return publicationservice.NewError(publicationservice.ErrorInvalidLifecycleState, refusal)
		}
	}
	return publicationservice.NewError(publicationservice.ErrorTemporaryUnavailable, errors.New("failed to load destination delivery outcome"))
}

func (commands publicationApplication) retryRenditionTx(
	ctx context.Context,
	tx bun.Tx,
	publication *models.Publication,
	rendition *models.Rendition,
	delivery models.ProviderDelivery,
	jobID,
	batchID,
	payload string,
	now time.Time,
) error {
	if err := lockOrganizationForPublicationMutationTx(ctx, tx, publication.ID); err != nil {
		return err
	}
	if err := lockPublicationMutationTx(ctx, tx, publication.ID); err != nil {
		return err
	}
	if err := commands.handler.lockActivePrimaryPublicationJobsTx(ctx, tx, publication.ID); err != nil {
		return err
	}
	// Compare the delivery only after the queue locks exclude a concurrent
	// worker or retry from changing the outcome this decision relies on.
	if err := lifecycle.RequireUnchangedRetry(ctx, tx, *rendition, delivery); err != nil {
		return retryEligibilityError(err)
	}
	if err := commands.handler.rejectProcessingPrimaryPublicationJobTx(ctx, tx, publication.ID); err != nil {
		return err
	}
	if err := commands.handler.rejectPendingPrimaryPublicationJobTx(ctx, tx, publication.ID); err != nil {
		return err
	}
	if err := commands.handler.rejectUnresolvedPublicationTargetsTx(ctx, tx, publication.ID, []string{rendition.ID}); err != nil {
		return err
	}
	result, err := tx.NewUpdate().Model((*models.Rendition)(nil)).
		Set("status = ?", models.RenditionStatusScheduled).
		Set("error_retry_at = NULL").Set("updated_at = ?", now).
		Where("id = ?", rendition.ID).Where("status = ?", models.RenditionStatusFailed).
		Exec(ctx)
	if err != nil {
		return err
	}
	if affected, _ := result.RowsAffected(); affected == 0 {
		return errPublicationAlreadyProcessing
	}
	if err := commands.markRetryRenditionScheduledTx(ctx, tx, publication.ID, now); err != nil {
		return err
	}
	if _, _, err := jobregistry.Enqueue(ctx, tx, jobregistry.Spec{Type: jobTypePublishPublication, Payload: payload, RunAt: now, ID: jobID}); err != nil {
		return err
	}
	_, _, err = publicationauth.CreateBatch(ctx, tx, publicationauth.BatchInput{
		BatchID: batchID, PublicationID: publication.ID,
		Actor: publicationAuthorizationActor(ctx, publication.CreatedByID), Action: publicationauth.ActionPublish,
		PolicyMode: publicationauth.PolicyRetry, ConfirmedAt: now,
		Targets: []publicationauth.JobTarget{{JobID: jobID, RenditionID: rendition.ID, RunAt: now}},
	})
	return err
}

func (commands publicationApplication) markRetryRenditionScheduledTx(ctx context.Context, tx bun.Tx, publicationID string, now time.Time) error {
	if _, err := tx.NewUpdate().Model((*models.Publication)(nil)).
		Set("status = ?", models.PublicationStatusScheduled).
		Set("failure_dismissed_at = NULL").
		Set("updated_at = ?", now).
		Where("id = ?", publicationID).Where("status = ?", models.PublicationStatusFailed).Exec(ctx); err != nil {
		return err
	}
	return nil
}

// RetryFailedRenditions atomically replaces any pending primary publication
// job with one retry batch for the remaining transient destination failures.
//
//nolint:gocyclo // Retry selection, jobs, receipts, and audit must commit together.
func (commands publicationApplication) RetryFailedRenditions(
	ctx context.Context,
	userID,
	publicationID string,
) (jobIDResult string, err error) {
	defer categorizePublicationError(&err)
	publication, err := commands.handler.loadPublication(ctx, publicationID, userID)
	if err != nil {
		return "", err
	}
	if err := requireWorkspaceLevel(ctx, commands.handler.db, publication.WorkspaceID, userID, workspaceaccess.LevelEdit); err != nil {
		return "", err
	}
	jobID := commands.newID()
	batchID := commands.newID()
	now := commands.now().UTC()
	err = commands.handler.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		return commands.retryFailedRenditionsTx(txCtx, tx, publication, jobID, batchID, now)
	})
	return jobID, err
}

func (commands publicationApplication) RetryFailedRenditionsIdempotent(
	ctx context.Context,
	userID,
	publicationID string,
	request idempotency.Request,
) (jobIDResult string, replayed bool, err error) {
	defer categorizePublicationError(&err)
	publication, err := commands.handler.loadPublication(ctx, publicationID, userID)
	if err != nil {
		return "", false, err
	}
	if err := requireWorkspaceLevel(ctx, commands.handler.db, publication.WorkspaceID, userID, workspaceaccess.LevelEdit); err != nil {
		return "", false, err
	}
	request.WorkspaceID = publication.WorkspaceID
	request.ResourceID = publication.ID
	request.RequestHash, err = idempotency.Hash(struct {
		PublicationID string `json:"publication_id"`
	}{publication.ID})
	if err != nil {
		return "", false, err
	}
	jobID := commands.newID()
	batchID := commands.newID()
	now := commands.now().UTC()
	result, err := idempotency.ExecuteWithIdentity(
		ctx,
		commands.handler.db,
		request,
		func(txCtx context.Context, tx bun.Tx) (string, error) {
			err := commands.retryFailedRenditionsTx(txCtx, tx, publication, jobID, batchID, now)
			return jobID, err
		},
		func(value string) (string, string) { return publication.ID, value },
	)
	if err != nil {
		return "", false, err
	}
	return result.Value, result.Replayed, nil
}

//nolint:gocyclo // Retry selection, jobs, receipts, and audit must commit together.
func (commands publicationApplication) retryFailedRenditionsTx(
	ctx context.Context,
	tx bun.Tx,
	publication *models.Publication,
	jobID,
	batchID string,
	now time.Time,
) error {
	payload := mustJSON(map[string]string{
		"publication_id":             publication.ID,
		"authorization_batch_id":     batchID,
		"authorization_scheduled_at": now.Format(time.RFC3339Nano),
	})
	if err := lockOrganizationForPublicationMutationTx(ctx, tx, publication.ID); err != nil {
		return err
	}
	if err := lockPublicationMutationTx(ctx, tx, publication.ID); err != nil {
		return err
	}
	if err := commands.handler.lockActivePrimaryPublicationJobsTx(ctx, tx, publication.ID); err != nil {
		return err
	}
	if err := commands.handler.rejectProcessingPrimaryPublicationJobTx(ctx, tx, publication.ID); err != nil {
		return err
	}
	retryRenditions, err := lifecycle.RetryableFailedRenditions(ctx, tx, publication.ID)
	if err != nil {
		return err
	}
	retryRenditionIDs := make([]string, 0, len(retryRenditions))
	for index := range retryRenditions {
		retryRenditionIDs = append(retryRenditionIDs, retryRenditions[index].ID)
	}
	if err := commands.handler.rejectUnresolvedPublicationTargetsTx(ctx, tx, publication.ID, retryRenditionIDs); err != nil {
		return err
	}
	if err := commands.handler.replacePendingRetryJobsTx(ctx, tx, publication.ID, retryRenditionIDs); err != nil {
		return err
	}
	result, err := tx.NewUpdate().
		Model((*models.Rendition)(nil)).
		Set("status = ?", models.RenditionStatusScheduled).
		Set("error_retry_at = NULL").
		Set("updated_at = ?", now).
		Where("id IN (?)", bun.List(retryRenditionIDs)).
		Where("status = ?", models.RenditionStatusFailed).
		Exec(ctx)
	if err != nil {
		return err
	}
	affected, _ := result.RowsAffected()
	if affected == 0 {
		return publicationservice.NewError(publicationservice.ErrorInvalidLifecycleState, errors.New("no retryable failed destinations remain"))
	}
	if _, err := tx.NewUpdate().
		Model((*models.Publication)(nil)).
		Set("status = ?", models.PublicationStatusScheduled).
		Set("failure_dismissed_at = NULL").
		Set("updated_at = ?", now).
		Where("id = ?", publication.ID).
		Exec(ctx); err != nil {
		return err
	}
	if _, _, err := jobregistry.Enqueue(ctx, tx, jobregistry.Spec{Type: jobTypePublishPublication, Payload: payload, RunAt: now, ID: jobID}); err != nil {
		return err
	}
	targets := make([]publicationauth.JobTarget, 0, len(retryRenditions))
	for _, retryRendition := range retryRenditions {
		targets = append(targets, publicationauth.JobTarget{
			JobID: jobID, RenditionID: retryRendition.ID, RunAt: now,
		})
	}
	if _, _, err := publicationauth.CreateBatch(ctx, tx, publicationauth.BatchInput{
		BatchID: batchID, PublicationID: publication.ID,
		Actor:  publicationAuthorizationActor(ctx, publication.CreatedByID),
		Action: publicationauth.ActionPublish, PolicyMode: publicationauth.PolicyRetry, ConfirmedAt: now,
		Targets: targets,
	}); err != nil {
		return err
	}
	_, err = lifecycle.NewService(tx).Record(ctx, lifecycle.EventInput{
		WorkspaceID: publication.WorkspaceID, PublicationID: publication.ID,
		Type: lifecycle.EventRetried, Status: lifecycle.StatusStarted,
		Message: "Retry queued for failed destinations", Metadata: map[string]any{"destination_count": affected},
		IdempotencyKey: "retry-failed:" + jobID,
		CreatedAt:      now,
	})
	return err
}

// replacePendingRetryJobsTx removes only pending primary jobs that write
// nothing but the destinations this retry replaces. Jobs for other
// destinations, such as their own schedule overrides, stay queued. A pending
// job that also covers a retried destination cannot be split, and a job with
// an unresolved provider outcome keeps its operation identity, so both reject.
func (h *PublicationHandler) replacePendingRetryJobsTx(
	ctx context.Context,
	tx bun.Tx,
	publicationID string,
	retryRenditionIDs []string,
) error {
	var jobs []models.Job
	if err := tx.NewSelect().Model(&jobs).
		Where(primaryPublishPublicationJobWhere(), jobTypePublishPublication, publicationID).
		Where("status = ?", jobStatusPending).
		Order("id ASC").
		Scan(ctx); err != nil {
		return err
	}
	if len(jobs) == 0 {
		return nil
	}
	targets, err := h.pendingPrimaryJobTargetsTx(ctx, tx, publicationID, jobs)
	if err != nil {
		return err
	}
	retrying := make(map[string]bool, len(retryRenditionIDs))
	for _, id := range retryRenditionIDs {
		retrying[id] = true
	}
	var renditions []models.Rendition
	if err := tx.NewSelect().Model(&renditions).Column("id", "status").
		Where("publication_id = ?", publicationID).
		Scan(ctx); err != nil {
		return err
	}
	published := make(map[string]bool, len(renditions))
	for _, rendition := range renditions {
		published[rendition.ID] = rendition.Status == models.RenditionStatusPublished
	}
	replaced, err := replaceableRetryJobIDs(jobs, targets, retrying, published)
	if err != nil {
		return err
	}
	if len(replaced) == 0 {
		return nil
	}
	var attempts []models.ProviderWriteAttempt
	if err := tx.NewSelect().Model(&attempts).
		Where("job_id IN (?)", bun.List(replaced)).
		Where("status IN (?)", bun.List([]string{
			providerwrite.StatusSending, providerwrite.StatusAmbiguous, providerwrite.StatusAccepted,
		})).
		Order("id ASC").
		Scan(ctx); err != nil {
		return err
	}
	if err := rejectUnpublishedProtectedAttemptsTx(ctx, tx, attempts); err != nil {
		return err
	}
	_, err = tx.NewDelete().Model((*models.Job)(nil)).
		Where("id IN (?)", bun.List(replaced)).
		Where("status = ?", jobStatusPending).
		Exec(ctx)
	return err
}

// replaceableRetryJobIDs selects jobs whose remaining writes are all retried
// destinations. Published destinations never receive another write.
func replaceableRetryJobIDs(jobs []models.Job, targets map[string][]string, retrying, published map[string]bool) ([]string, error) {
	replaced := make([]string, 0, len(jobs))
	for _, job := range jobs {
		covered, other := 0, 0
		for _, renditionID := range targets[job.ID] {
			switch {
			case retrying[renditionID]:
				covered++
			case !published[renditionID]:
				other++
			}
		}
		if covered == 0 {
			continue
		}
		if other > 0 {
			return nil, errPublicationAlreadyProcessing
		}
		replaced = append(replaced, job.ID)
	}
	return replaced, nil
}

// pendingPrimaryJobTargetsTx resolves the destinations each primary job
// writes: its payload rendition, otherwise its authorization receipts, and for
// legacy jobs without receipts every destination of the Publication.
func (h *PublicationHandler) pendingPrimaryJobTargetsTx(
	ctx context.Context,
	tx bun.Tx,
	publicationID string,
	jobs []models.Job,
) (map[string][]string, error) {
	targets := make(map[string][]string, len(jobs))
	unresolved := make([]string, 0, len(jobs))
	for _, job := range jobs {
		var payload struct {
			RenditionID string `json:"rendition_id"`
		}
		_ = json.Unmarshal([]byte(job.Payload), &payload)
		if renditionID := strings.TrimSpace(payload.RenditionID); renditionID != "" {
			targets[job.ID] = []string{renditionID}
			continue
		}
		unresolved = append(unresolved, job.ID)
	}
	if len(unresolved) == 0 {
		return targets, nil
	}
	var receipts []models.PublicationAuthorization
	if err := tx.NewSelect().Model(&receipts).Column("job_id", "rendition_id").
		Where("publication_id = ?", publicationID).
		Where("job_id IN (?)", bun.List(unresolved)).
		Where("action = ?", publicationauth.ActionPublish).
		Order("job_id ASC", "rendition_id ASC").
		Scan(ctx); err != nil {
		return nil, err
	}
	for _, receipt := range receipts {
		targets[receipt.JobID] = append(targets[receipt.JobID], receipt.RenditionID)
	}
	var all []string
	for _, jobID := range unresolved {
		if len(targets[jobID]) > 0 {
			continue
		}
		if all == nil {
			if err := tx.NewSelect().Model((*models.Rendition)(nil)).Column("id").
				Where("publication_id = ?", publicationID).
				Order("id ASC").
				Scan(ctx, &all); err != nil {
				return nil, err
			}
		}
		targets[jobID] = all
	}
	return targets, nil
}
