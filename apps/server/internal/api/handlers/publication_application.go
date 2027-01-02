package handlers

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/google/uuid"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/idempotency"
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
		case 401, 402, 403:
			return publicationservice.NewError(publicationservice.ErrorAccessDenied, err)
		case 404:
			return publicationservice.NewError(publicationservice.ErrorNotFound, err)
		case 409:
			return publicationservice.NewError(publicationservice.ErrorInvalidLifecycleState, err)
		}
		// Any other refusal is about this request, not about the service.
		if status := statusErr.GetStatus(); status > 400 && status < 500 {
			return publicationservice.NewError(publicationservice.ErrorInvalidInput, err)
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
	var counts *publicationservice.ListCounts
	if input.ActivityBucket != "" && strings.TrimSpace(input.Cursor) == "" && input.Offset == 0 {
		found, err := commands.handler.countActivityBuckets(ctx, input.WorkspaceID, reviewerID)
		if err != nil {
			return publicationservice.ListPage{}, err
		}
		counts = &found
	}
	return publicationservice.ListPage{
		TotalCount: page.TotalCount, Limit: page.Limit, Offset: page.Offset,
		NextOffset: page.NextOffset, NextCursor: page.NextCursor, HasMore: page.HasMore,
		Publications: page.Body, Counts: counts,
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
	// History and validation speak about the post as a whole, so they need all
	// of its destinations.
	if err := requirePostGrants(ctx, commands.handler.db, publication.ID); err != nil {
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
		return PublicationResponse{}, huma.Error400BadRequest("Choose at least one account")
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
// postChange is one request to change a stored post.
type postChange struct {
	existing         *models.Publication
	expectedRevision int
	accounts         map[string]models.SocialAccount
	event            string
	message          string
	now              time.Time
	apply            func(context.Context, *postEdit) error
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
	defer categorizePublicationError(&err)
	change, err := commands.prepareUpdate(ctx, userID, publicationID, input)
	if err != nil {
		return PublicationResponse{}, err
	}
	return commands.change(ctx, userID, change)
}

func (commands publicationApplication) UpdateIdempotent(
	ctx context.Context,
	userID string,
	publicationID string,
	input PublicationUpdateBody,
	request idempotency.Request,
) (publicationResult PublicationResponse, replayed bool, err error) {
	defer categorizePublicationError(&err)
	change, err := commands.prepareUpdate(ctx, userID, publicationID, input)
	if err != nil {
		return PublicationResponse{}, false, err
	}
	request.RequestHash, err = idempotency.Hash(struct {
		PublicationID string                `json:"publication_id"`
		Input         PublicationUpdateBody `json:"input"`
	}{PublicationID: change.existing.ID, Input: input})
	if err != nil {
		return PublicationResponse{}, false, err
	}
	return commands.changeIdempotent(ctx, userID, change, request)
}

// SetVariants writes the named destinations and leaves the others alone.
func (commands publicationApplication) SetVariants(
	ctx context.Context,
	userID string,
	publicationID string,
	expectedRevision int,
	inputs []RenditionInput,
	request *idempotency.Request,
) (response PublicationResponse, err error) {
	defer categorizePublicationError(&err)
	existing, err := commands.handler.loadPublicationForEdit(ctx, publicationID, userID)
	if err != nil {
		return PublicationResponse{}, err
	}
	accounts, err := commands.variantAccounts(ctx, existing, inputs)
	if err != nil {
		return PublicationResponse{}, err
	}
	change := postChange{
		existing: existing, expectedRevision: expectedRevision, accounts: accounts, now: commands.now().UTC(),
		event: lifecycle.EventDraftUpdated, message: "Publication draft updated",
		apply: func(ctx context.Context, edit *postEdit) error { return edit.mergeVariants(ctx, inputs) },
	}
	if request == nil {
		return commands.change(ctx, userID, change)
	}
	request.RequestHash, err = idempotency.Hash(struct {
		PublicationID    string           `json:"publication_id"`
		ExpectedRevision int              `json:"expected_revision"`
		Renditions       []RenditionInput `json:"renditions"`
	}{existing.ID, expectedRevision, inputs})
	if err != nil {
		return PublicationResponse{}, err
	}
	response, _, err = commands.changeIdempotent(ctx, userID, change, *request)
	return response, err
}

// RemoveVariant permanently removes one destination, with its own content.
func (commands publicationApplication) RemoveVariant(
	ctx context.Context,
	userID string,
	publicationID string,
	expectedRevision int,
	accountID string,
	targetKey string,
) (response PublicationResponse, err error) {
	defer categorizePublicationError(&err)
	existing, err := commands.handler.loadPublicationForEdit(ctx, publicationID, userID)
	if err != nil {
		return PublicationResponse{}, err
	}
	return commands.change(ctx, userID, postChange{
		existing: existing, expectedRevision: expectedRevision, now: commands.now().UTC(),
		event: lifecycle.EventDraftUpdated, message: "Publication draft updated",
		apply: func(_ context.Context, edit *postEdit) error {
			return edit.removeVariant(accountID, strings.TrimSpace(targetKey))
		},
	})
}

func (commands publicationApplication) change(ctx context.Context, userID string, change postChange) (response PublicationResponse, err error) {
	ctx, cleanupTextCards := commands.handler.textCards.Mutation(ctx)
	defer cleanupTextCards()
	err = commands.handler.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		var txErr error
		response, txErr = commands.changeTx(txCtx, tx, userID, change)
		return txErr
	})
	return response, err
}

func (commands publicationApplication) changeIdempotent(ctx context.Context, userID string, change postChange, request idempotency.Request) (PublicationResponse, bool, error) {
	ctx, cleanupTextCards := commands.handler.textCards.Mutation(ctx)
	defer cleanupTextCards()
	request.WorkspaceID, request.ResourceID = change.existing.WorkspaceID, change.existing.ID
	result, err := idempotency.Execute(ctx, commands.handler.db, request, func(txCtx context.Context, tx bun.Tx) (PublicationResponse, error) {
		return commands.changeTx(txCtx, tx, userID, change)
	})
	return result.Value, result.Replayed, err
}

//nolint:gocyclo // Validation mirrors the fields that postEdit.update writes.
func (commands publicationApplication) prepareUpdate(
	ctx context.Context,
	userID string,
	publicationID string,
	input PublicationUpdateBody,
) (postChange, error) {
	if input.RandomDelayMinutes != nil && input.InheritRandomDelay {
		return postChange{}, publicationservice.NewError(publicationservice.ErrorInvalidInput, errors.New("random_delay_minutes and inherit_random_delay cannot be used together"))
	}
	if input.RandomDelayMinutes != nil && (*input.RandomDelayMinutes < 0 || *input.RandomDelayMinutes > 60) {
		return postChange{}, publicationservice.NewError(publicationservice.ErrorInvalidInput, errors.New("random_delay_minutes must be between 0 and 60"))
	}
	existing, err := commands.handler.loadPublicationForEdit(ctx, publicationID, userID)
	if err != nil {
		return postChange{}, err
	}
	if input.SocialSetID != nil &&
		*input.SocialSetID != "" &&
		*input.SocialSetID != existing.SocialSetID {
		if _, err := loadSocialSetSnapshot(ctx, commands.handler.db, existing.WorkspaceID, *input.SocialSetID); err != nil {
			return postChange{}, err
		}
	}
	if input.Segments != nil {
		if err := commands.handler.validateMediaBelongsToWorkspace(
			ctx,
			existing.WorkspaceID,
			allPublicationMediaIDs(nil, input.Segments, nil),
		); err != nil {
			return postChange{}, err
		}
	}
	var accounts map[string]models.SocialAccount
	if input.Renditions != nil {
		if accounts, err = commands.variantAccounts(ctx, existing, input.Renditions); err != nil {
			return postChange{}, err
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
			return postChange{}, publicationservice.NewError(publicationservice.ErrorInvalidInput, err)
		}
		input.RepostOverride = &normalized
	}
	change := postChange{
		existing: existing, expectedRevision: input.ExpectedRevision, accounts: accounts, now: commands.now().UTC(),
		event: lifecycle.EventDraftUpdated, message: "Publication draft updated",
		apply: func(ctx context.Context, edit *postEdit) error { return edit.update(ctx, input) },
	}
	switch {
	case input.ClearSchedule:
		change.event, change.message = lifecycle.EventCancelled, "Publication schedule cancelled"
	case input.ScheduledAt != nil:
		change.event, change.message = lifecycle.EventScheduleChanged, "Publication schedule changed"
	}
	return change, nil
}

// variantAccounts loads the accounts of a request and checks that they and
// their files belong to the post's Workspace.
func (commands publicationApplication) variantAccounts(ctx context.Context, existing *models.Publication, inputs []RenditionInput) (map[string]models.SocialAccount, error) {
	accounts, err := commands.handler.loadAccounts(ctx, existing.WorkspaceID, renditionAccountIDs(inputs))
	if err != nil {
		return nil, err
	}
	return accounts, commands.handler.validateMediaBelongsToWorkspace(ctx, existing.WorkspaceID, allPublicationMediaIDs(nil, nil, inputs))
}

// changeTx is the only transaction that changes a stored post. It moves the
// revision, the review, the queued job and the history together, so no way of
// saving can leave one of them behind.
func (commands publicationApplication) changeTx(ctx context.Context, tx bun.Tx, userID string, change postChange) (PublicationResponse, error) {
	handler := commands.handler
	stored, err := handler.loadEditablePublicationTx(ctx, tx, change.existing.ID)
	if err != nil {
		return PublicationResponse{}, err
	}
	if stored.Revision != change.expectedRevision {
		return PublicationResponse{}, handler.publicationRevisionConflict(ctx, tx, stored, change.expectedRevision)
	}
	edit, err := handler.editPost(ctx, tx, stored, change.now)
	if err != nil {
		return PublicationResponse{}, err
	}
	maps.Copy(edit.accounts, change.accounts)
	if err := change.apply(ctx, edit); err != nil {
		return PublicationResponse{}, err
	}
	if err := edit.settleSchedule(); err != nil {
		return PublicationResponse{}, err
	}
	publication := &edit.next.Publication
	publication.UpdatedAt, publication.Revision = change.now, stored.Revision+1
	if err := handler.storeRevisionTx(ctx, tx, stored, publication); err != nil {
		return PublicationResponse{}, err
	}
	changed, err := edit.save(ctx)
	if err != nil {
		return PublicationResponse{}, err
	}
	if _, err := handler.invalidatePublicationReviewTx(ctx, tx, publication, changed); err != nil {
		return PublicationResponse{}, err
	}
	if err := handler.settleJobTx(ctx, tx, stored, publication, change.now); err != nil {
		return PublicationResponse{}, err
	}
	if err := drafts.RecordChange(ctx, tx, drafts.AggregatePublication, publication.ID, publication.Revision, changed, userID, change.now); err != nil {
		return PublicationResponse{}, err
	}
	if _, err := lifecycle.NewService(tx).Record(ctx, lifecycle.EventInput{
		WorkspaceID: publication.WorkspaceID, PublicationID: publication.ID,
		Type: change.event, Status: lifecycle.StatusSucceeded, Message: change.message,
		Metadata:       map[string]any{"revision": publication.Revision},
		IdempotencyKey: change.event + ":" + publication.ID + ":" + fmt.Sprint(publication.Revision),
		CreatedAt:      change.now,
	}); err != nil {
		return PublicationResponse{}, err
	}
	return handler.loadPublicationResponseTx(ctx, tx, publication)
}

// storeRevisionTx writes the next revision of a post over the one it was made from.
func (h *PublicationHandler) storeRevisionTx(ctx context.Context, tx bun.Tx, stored, next *models.Publication) error {
	result, err := tx.NewUpdate().Model(next).Where("id = ? AND revision = ?", next.ID, stored.Revision).Exec(ctx)
	if err != nil {
		return err
	}
	if affected, _ := result.RowsAffected(); affected == 0 {
		return h.publicationRevisionConflict(ctx, tx, stored, stored.Revision)
	}
	return nil
}

func (commands publicationApplication) Delete(
	ctx context.Context,
	userID string,
	publicationID string,
	expectedRevision int,
) error {
	publication, err := commands.handler.loadPublicationAtLevel(ctx, publicationID, userID, workspaceaccess.LevelEdit)
	if err != nil {
		return publicationApplicationError(err)
	}
	return commands.deleteInWorkspace(ctx, commands.handler.db, publication.WorkspaceID, publication.ID, expectedRevision)
}

func (commands publicationApplication) deleteInWorkspace(ctx context.Context, db bun.IDB, workspaceID, publicationID string, expectedRevision int) (err error) {
	defer categorizePublicationError(&err)
	return db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		authorize := func(owner string) error {
			if owner != workspaceID {
				return errPublicationNotFound
			}
			return nil
		}
		current, err := commands.handler.loadPublicationForMutationWithPolicyTx(txCtx, tx, publicationID, true, authorize, models.PublicationStatusPublished, models.PublicationStatusFailed)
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
	publication, err := commands.handler.loadPublicationAtLevel(ctx, publicationID, userID, workspaceaccess.LevelEdit)
	if err != nil {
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
	if err := requirePostGrants(ctx, commands.handler.db, publication.ID); err != nil {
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

// PublishNowIdempotent takes steps that run first in the queue transaction. An
// error there keeps the post from being queued.
func (commands publicationApplication) PublishNowIdempotent(
	ctx context.Context,
	userID string,
	publicationID string,
	expectedRevision int,
	intent providerreadiness.ExecutionIntent,
	request idempotency.Request,
	admit ...func(context.Context, bun.Tx) error,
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
			for _, step := range admit {
				if err := step(txCtx, tx); err != nil {
					return publicationEnqueueResult{}, err
				}
			}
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
	publication, err := commands.handler.loadPublicationAtLevel(ctx, publicationID, userID, workspaceaccess.LevelEdit)
	if err != nil {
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
	publication, err := commands.handler.loadPublicationAtLevel(ctx, publicationID, userID, workspaceaccess.LevelEdit)
	if err != nil {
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

	err = commands.handler.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		var txErr error
		jobIDResult, txErr = commands.retryDestinationsTx(txCtx, tx, publication, func(ctx context.Context) ([]models.Rendition, error) {
			if err := lifecycle.RequireUnchangedRetry(ctx, tx, rendition, delivery); err != nil {
				return nil, retryEligibilityError(err)
			}
			return []models.Rendition{rendition}, nil
		})
		return txErr
	})
	return jobIDResult, err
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

// RetryFailedRenditions queues every failed destination that is safe to send
// again. Destinations that are waiting, scheduled or published keep their jobs.
func (commands publicationApplication) RetryFailedRenditions(
	ctx context.Context,
	userID,
	publicationID string,
) (jobIDResult string, err error) {
	defer categorizePublicationError(&err)
	publication, err := commands.handler.loadPublicationAtLevel(ctx, publicationID, userID, workspaceaccess.LevelEdit)
	if err != nil {
		return "", err
	}
	err = commands.handler.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		var txErr error
		jobIDResult, txErr = commands.retryFailedRenditionsTx(txCtx, tx, publication)
		return txErr
	})
	return jobIDResult, err
}

func (commands publicationApplication) RetryFailedRenditionsIdempotent(
	ctx context.Context,
	userID,
	publicationID string,
	request idempotency.Request,
) (jobIDResult string, replayed bool, err error) {
	defer categorizePublicationError(&err)
	publication, err := commands.handler.loadPublicationAtLevel(ctx, publicationID, userID, workspaceaccess.LevelEdit)
	if err != nil {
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
	result, err := idempotency.ExecuteWithIdentity(
		ctx,
		commands.handler.db,
		request,
		func(txCtx context.Context, tx bun.Tx) (string, error) {
			return commands.retryFailedRenditionsTx(txCtx, tx, publication)
		},
		func(value string) (string, string) { return publication.ID, value },
	)
	if err != nil {
		return "", false, err
	}
	return result.Value, result.Replayed, nil
}

func (commands publicationApplication) retryFailedRenditionsTx(ctx context.Context, tx bun.Tx, publication *models.Publication) (string, error) {
	return commands.retryDestinationsTx(ctx, tx, publication, func(ctx context.Context) ([]models.Rendition, error) {
		return lifecycle.RetryableFailedRenditions(ctx, tx, publication.ID)
	})
}

// retryDestinationsTx sends failed destinations of a post again, each in its
// own job and under one new authorization. Siblings are left alone: a video
// that is still processing or a destination scheduled for later neither blocks
// the retry nor loses its job. choose runs once the queue locks exclude a
// concurrent worker or retry from changing the outcome it relies on. It
// returns the first job ID.
func (commands publicationApplication) retryDestinationsTx(
	ctx context.Context,
	tx bun.Tx,
	publication *models.Publication,
	choose func(context.Context) ([]models.Rendition, error),
) (string, error) {
	if err := lockOrganizationForPublicationMutationTx(ctx, tx, publication.ID); err != nil {
		return "", err
	}
	if err := lockPublicationMutationTx(ctx, tx, publication.ID); err != nil {
		return "", err
	}
	if err := commands.handler.lockActivePrimaryPublicationJobsTx(ctx, tx, publication.ID); err != nil {
		return "", err
	}
	renditions, err := choose(ctx)
	if err != nil {
		return "", err
	}
	if len(renditions) == 0 {
		return "", publicationservice.NewError(publicationservice.ErrorInvalidLifecycleState, errors.New("no retryable failed destinations remain"))
	}
	now := commands.now().UTC()
	renditionIDs := make([]string, 0, len(renditions))
	targets := make([]publicationauth.JobTarget, 0, len(renditions))
	for _, rendition := range renditions {
		renditionIDs = append(renditionIDs, rendition.ID)
		targets = append(targets, publicationauth.JobTarget{JobID: commands.newID(), RenditionID: rendition.ID, RunAt: now})
	}
	if err := commands.handler.rejectUnresolvedPublicationTargetsTx(ctx, tx, publication.ID, renditionIDs); err != nil {
		return "", err
	}
	if err := commands.handler.releaseDestinationJobsTx(ctx, tx, publication.ID, renditionIDs); err != nil {
		return "", err
	}
	if err := markDestinationsRetriedTx(ctx, tx, publication.ID, renditionIDs, now); err != nil {
		return "", err
	}
	jobID, err := queueDestinationsTx(ctx, tx, publicationauth.BatchInput{
		BatchID: commands.newID(), PublicationID: publication.ID,
		Actor:  publicationAuthorizationActor(ctx, publication.CreatedByID),
		Action: publicationauth.ActionPublish, PolicyMode: publicationauth.PolicyRetry, ConfirmedAt: now,
		Targets: targets,
	})
	if err != nil {
		return "", err
	}
	_, err = lifecycle.NewService(tx).Record(ctx, lifecycle.EventInput{
		WorkspaceID: publication.WorkspaceID, PublicationID: publication.ID,
		Type: lifecycle.EventRetried, Status: lifecycle.StatusStarted,
		Message: "Retry queued for failed destinations", Metadata: map[string]any{"destination_count": len(renditions)},
		IdempotencyKey: "retry-failed:" + jobID,
		CreatedAt:      now,
	})
	return jobID, err
}

// markDestinationsRetriedTx puts failed destinations back in the queue. The
// post only leaves the failed state; one that is still publishing stays so.
func markDestinationsRetriedTx(ctx context.Context, tx bun.Tx, publicationID string, renditionIDs []string, now time.Time) error {
	result, err := tx.NewUpdate().Model((*models.Rendition)(nil)).
		Set("status = ?", models.RenditionStatusScheduled).
		Set("error_retry_at = NULL").
		Set("updated_at = ?", now).
		Where("id IN (?)", bun.List(renditionIDs)).
		Where("status = ?", models.RenditionStatusFailed).
		Exec(ctx)
	if err != nil {
		return err
	}
	if affected, _ := result.RowsAffected(); int(affected) != len(renditionIDs) {
		return errPublicationAlreadyProcessing
	}
	_, err = tx.NewUpdate().Model((*models.Publication)(nil)).
		Set("status = CASE WHEN status = ? THEN ? ELSE status END", models.PublicationStatusFailed, models.PublicationStatusScheduled).
		Set("failure_dismissed_at = NULL").
		Set("updated_at = ?", now).
		Where("id = ?", publicationID).
		Exec(ctx)
	return err
}

// releaseDestinationJobsTx removes the waiting jobs of these destinations, such
// as their automatic retry. It refuses a job that is running, one that an older
// release shared with another unfinished destination, and one whose provider
// outcome is still open, because that job's identity prevents a second send.
func (h *PublicationHandler) releaseDestinationJobsTx(ctx context.Context, tx bun.Tx, publicationID string, renditionIDs []string) error {
	var jobs []models.Job
	if err := tx.NewSelect().Model(&jobs).
		Where(primaryPublishPublicationJobWhere(), jobTypePublishPublication, publicationID).
		Where("status IN (?)", bun.List([]string{jobStatusPending, jobStatusProcessing})).
		Order("id ASC").
		Scan(ctx); err != nil {
		return err
	}
	if len(jobs) == 0 {
		return nil
	}
	var unfinished []string
	if err := tx.NewSelect().Model((*models.Rendition)(nil)).Column("id").
		Where("publication_id = ? AND status <> ?", publicationID, models.RenditionStatusPublished).
		Scan(ctx, &unfinished); err != nil {
		return err
	}
	owned, err := jobDestinationsTx(ctx, tx, publicationID, jobs, unfinished)
	if err != nil {
		return err
	}
	var released []string
	for _, job := range jobs {
		covered, other := 0, 0
		for _, renditionID := range owned[job.ID] {
			switch {
			case slices.Contains(renditionIDs, renditionID):
				covered++
			case slices.Contains(unfinished, renditionID):
				other++
			}
		}
		if covered == 0 {
			continue
		}
		if other > 0 || job.Status == jobStatusProcessing {
			return errPublicationAlreadyProcessing
		}
		released = append(released, job.ID)
	}
	if len(released) == 0 {
		return nil
	}
	var attempts []models.ProviderWriteAttempt
	if err := tx.NewSelect().Model(&attempts).
		Where("job_id IN (?)", bun.List(released)).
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
		Where("id IN (?)", bun.List(released)).
		Where("status = ?", jobStatusPending).
		Exec(ctx)
	return err
}

// jobDestinationsTx resolves the destinations each delivery job owns: the one
// its payload names, otherwise the ones its receipts authorize, and for jobs
// from before receipts every unfinished destination of the post.
func jobDestinationsTx(ctx context.Context, tx bun.Tx, publicationID string, jobs []models.Job, unfinished []string) (map[string][]string, error) {
	owned := make(map[string][]string, len(jobs))
	var shared []string
	for _, job := range jobs {
		if renditionID := jobRenditionID(job); renditionID != "" {
			owned[job.ID] = []string{renditionID}
		} else {
			shared = append(shared, job.ID)
		}
	}
	receipts, err := publicationauth.JobTargets(ctx, tx, publicationID, shared)
	if err != nil {
		return nil, err
	}
	for _, receipt := range receipts {
		owned[receipt.JobID] = append(owned[receipt.JobID], receipt.RenditionID)
	}
	for _, jobID := range shared {
		if len(owned[jobID]) == 0 {
			owned[jobID] = unfinished
		}
	}
	return owned, nil
}
