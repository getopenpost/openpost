package handlers

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/idempotency"
	"github.com/openpost/backend/internal/inflight"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/posttext"
	"github.com/openpost/backend/internal/services/crossposts"
	"github.com/openpost/backend/internal/services/lifecycle"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/publicationauth"
	publicationservice "github.com/openpost/backend/internal/services/publications"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

const (
	crosspostUserAgent = "openpost-copies"
	// Receipts only bridge a crash. The copies themselves are kept as rows.
	crosspostReceiptAge = 30 * 24 * time.Hour
)

// crosspostPosts lets the service that copies new posts use the same commands
// as the composer, with the access of the person who turned the rule on.
type crosspostPosts struct {
	publications *PublicationHandler
	media        *MediaHandler
}

func NewCrosspostPosts(publications *PublicationHandler, media *MediaHandler) crossposts.Posts {
	return crosspostPosts{publications: publications, media: media}
}

// act binds the stored access of a person to the commands that follow.
func (p crosspostPosts) act(ctx context.Context, authority workspaceaccess.StoredAuthority) (context.Context, error) {
	ctx = workspaceaccess.WithStoredAuthority(ctx, authority)
	decision, err := workspaceaccess.NewAuthorizer(p.publications.db).AuthorizeStored(ctx, authority, workspaceaccess.LevelEdit)
	if err != nil {
		return ctx, err
	}
	if !decision.Allowed {
		return ctx, &crossposts.Refusal{Message: "The person who set this up can no longer post in this workspace."}
	}
	actor := authority.WorkActor()
	actor.Origin = publicationauth.OriginWorker
	return publicationauth.WithActor(middleware.WithActor(ctx, actor), actor), nil
}

func crosspostReceipt(authority workspaceaccess.StoredAuthority, operation, key string) idempotency.Request {
	return idempotency.Request{
		PrincipalID: "user:" + authority.UserID, WorkspaceID: authority.WorkspaceID,
		OperationID: "crosspost-" + operation, Key: key, HTTPStatus: 200, ExpiresAt: time.Now().UTC().Add(crosspostReceiptAge),
	}
}

func (p crosspostPosts) Create(ctx context.Context, authority workspaceaccess.StoredAuthority, key string, posts []crossposts.CopyPost, admit crossposts.Admission, record crossposts.RecordPosts) ([]string, error) {
	ctx, err := p.act(ctx, authority)
	if err != nil {
		return nil, err
	}
	inputs := make([]CreatePublicationBody, len(posts))
	for i, post := range posts {
		inputs[i] = crosspostBody(authority.WorkspaceID, post)
	}
	ids, err := p.write(ctx, authority, crosspostReceipt(authority, "create", key), inputs, admit, record)
	return ids, crosspostRefusal(err)
}

func crosspostBody(workspaceID string, post crossposts.CopyPost) CreatePublicationBody {
	noDelay := 0
	input := CreatePublicationBody{WorkspaceID: workspaceID, CreationPreset: "post", RandomDelayMinutes: &noDelay}
	if len(post.Parts) > 1 {
		input.CreationPreset = "thread"
	}
	for _, part := range post.Parts {
		segment := PublicationSegmentInput{Body: part.Body}
		if len(part.Mentions) > 0 {
			segment.Settings = publicationservice.PublicationSegmentSettings{posttext.SettingsKey: posttext.Mentions{Version: 1, Spans: part.Mentions}}
		}
		for _, media := range part.Media {
			segment.Media = append(segment.Media, PublicationMediaInput{MediaID: media.ID, AltText: media.AltText})
		}
		input.Segments = append(input.Segments, segment)
	}
	input.SourceText = post.Parts[0].Body
	for _, destination := range post.Destinations {
		input.Renditions = append(input.Renditions, RenditionInput{SocialAccountID: destination.AccountID, Settings: destination.Settings})
	}
	return input
}

// write creates drafts in one transaction with what the caller records about
// them. The receipt makes a repeat return the first drafts.
func (p crosspostPosts) write(ctx context.Context, authority workspaceaccess.StoredAuthority, receipt idempotency.Request, inputs []CreatePublicationBody, admit crossposts.Admission, record crossposts.RecordPosts) ([]string, error) {
	commands := p.publications.publicationApplication()
	var err error
	// The key names the original. Its text may change between two tries, so the
	// text is not part of the identity.
	if receipt.RequestHash, err = idempotency.Hash(receipt.Key); err != nil {
		return nil, err
	}
	if replay, found, err := idempotency.Replay[[]string](ctx, p.publications.db, receipt); found || err != nil {
		return replay.Value, err
	}
	ctx, cleanupTextCards := p.publications.textCards.Mutation(ctx)
	defer cleanupTextCards()
	prepared := make([]preparedPublicationCreate, len(inputs))
	publications := make([]*models.Publication, len(inputs))
	for i, input := range inputs {
		if prepared[i], err = commands.prepareCreate(ctx, authority.UserID, input); err != nil {
			return nil, err
		}
		publications[i] = publicationModelFromCreate(prepared[i].input, authority.UserID, publicationCreationSource(ctx, authority.UserID), prepared[i].repostOverrideJSON, prepared[i].now)
	}
	receipt.ResourceID = publications[0].ID
	result, err := idempotency.Execute(ctx, p.publications.db, receipt, func(ctx context.Context, tx bun.Tx) ([]string, error) {
		if err := admission(admit)(ctx, tx); err != nil {
			return nil, err
		}
		ids := make([]string, len(publications))
		for i, publication := range publications {
			if _, err := commands.persistCreateTx(ctx, tx, publication, prepared[i]); err != nil {
				return nil, err
			}
			ids[i] = publication.ID
		}
		if err := record(ctx, tx, ids); err != nil {
			return nil, &recordError{err}
		}
		return ids, nil
	})
	return result.Value, err
}

// admission marks a refusal as the caller's own, so it comes back unchanged.
func admission(admit crossposts.Admission) func(context.Context, bun.Tx) error {
	return func(ctx context.Context, tx bun.Tx) error {
		if admit == nil {
			return nil
		}
		if err := admit(ctx, tx); err != nil {
			return &recordError{err}
		}
		return nil
	}
}

// Move writes the new draft and takes the accounts out of the old one together.
func (p crosspostPosts) Move(ctx context.Context, authority workspaceaccess.StoredAuthority, key, publicationID string, revision int, accountIDs []string, record crossposts.RecordPosts) error {
	ctx, err := p.act(ctx, authority)
	if err != nil {
		return err
	}
	commands := p.publications.publicationApplication()
	post, err := commands.Get(ctx, authority.UserID, publicationID)
	if err != nil {
		return crosspostRefusal(err)
	}
	noDelay := 0
	input := CreatePublicationBody{WorkspaceID: authority.WorkspaceID, RandomDelayMinutes: &noDelay}
	copyWorkflowContent(&input, post)
	input.Renditions = slices.DeleteFunc(input.Renditions, func(rendition RenditionInput) bool { return !slices.Contains(accountIDs, rendition.SocialAccountID) })
	if len(input.Renditions) == 0 {
		return nil
	}
	existing, err := p.publications.loadPublicationForEdit(ctx, publicationID, authority.UserID)
	if err != nil {
		return crosspostRefusal(err)
	}
	if _, err := p.write(ctx, authority, crosspostReceipt(authority, "hold", key), []CreatePublicationBody{input}, nil, func(ctx context.Context, tx bun.Tx, ids []string) error {
		if _, err := commands.changeTx(ctx, tx, authority.UserID, postChange{
			existing: existing, expectedRevision: revision, now: commands.now().UTC(),
			event: lifecycle.EventDraftUpdated, message: "Publication draft updated",
			apply: func(_ context.Context, edit *postEdit) error {
				for _, accountID := range accountIDs {
					if err := edit.removeVariant(accountID, ""); err != nil {
						return err
					}
				}
				return nil
			},
		}); err != nil {
			return err
		}
		return record(ctx, tx, ids)
	}); err != nil {
		return crosspostRefusal(err)
	}
	return nil
}

func (p crosspostPosts) Check(ctx context.Context, authority workspaceaccess.StoredAuthority, publicationID string) (crossposts.PostCheck, error) {
	ctx, err := p.act(ctx, authority)
	if err != nil {
		return crossposts.PostCheck{}, err
	}
	issues, err := p.publications.publicationApplication().Validate(ctx, authority.UserID, publicationID)
	if err != nil {
		return crossposts.PostCheck{}, crosspostRefusal(err)
	}
	check := crossposts.PostCheck{Refused: map[string]string{}}
	for _, issue := range issues {
		if issue.Severity != "error" {
			continue
		}
		switch issue.Code {
		case "media_analysis_pending", "account_capability_refresh_failed":
			check.Wait = true
			continue
		}
		if issue.SocialAccountID == "" {
			return crossposts.PostCheck{}, &crossposts.Refusal{Message: crosspostIssue(issue)}
		}
		if check.Refused[issue.SocialAccountID] == "" {
			check.Refused[issue.SocialAccountID] = crosspostIssue(issue)
		}
	}
	return check, p.checkReadiness(ctx, authority.WorkspaceID, publicationID, check.Refused)
}

// checkReadiness asks for each account whether this server can publish there,
// so one that cannot does not hold back the others.
func (p crosspostPosts) checkReadiness(ctx context.Context, workspaceID, publicationID string, refused map[string]string) error {
	h := p.publications
	var renditions []models.Rendition
	if err := h.db.NewSelect().Model(&renditions).Where("publication_id = ?", publicationID).Scan(ctx); err != nil {
		return fmt.Errorf("load accounts of a copy: %w", err)
	}
	ids := make([]string, len(renditions))
	for i, rendition := range renditions {
		ids[i] = rendition.SocialAccountID
	}
	accounts, err := loadReadinessAccountsWithDB(ctx, h.db, workspaceID, ids, false)
	if err != nil {
		return err
	}
	for _, rendition := range renditions {
		err := h.requireRenditionReadinessWithDB(ctx, h.db, accounts[rendition.SocialAccountID], rendition, providerreadiness.OperationPublishImmediate, providerreadiness.ExecutionIntentProduction)
		var notReady *providerreadiness.NotReadyError
		if err != nil && !errors.As(err, &notReady) {
			return err
		}
		if err != nil && refused[rendition.SocialAccountID] == "" {
			refused[rendition.SocialAccountID] = "OpenPost cannot publish to " + capabilities.ProviderDisplayName(rendition.Platform) + " right now."
		}
	}
	return nil
}

func crosspostIssue(issue capabilities.ValidationIssue) string {
	message := strings.TrimRight(strings.TrimSpace(issue.Message), ".")
	if name := capabilities.ProviderDisplayName(issue.Provider); issue.Provider != "" && !strings.Contains(message, name) {
		message = name + ": " + message
	}
	return message + "."
}

func (p crosspostPosts) Publish(ctx context.Context, authority workspaceaccess.StoredAuthority, key, publicationID string, revision int, admit crossposts.Admission) error {
	ctx, err := p.act(ctx, authority)
	if err != nil {
		return err
	}
	commands := p.publications.publicationApplication()
	publication, err := p.publications.loadPublicationForEdit(ctx, publicationID, authority.UserID)
	if err != nil {
		return crosspostRefusal(err)
	}
	if publication.Status != models.PublicationStatusDraft && publication.Status != models.PublicationStatusReady {
		return nil
	}
	_, _, err = commands.PublishNowIdempotent(ctx, authority.UserID, publicationID, revision, providerreadiness.ExecutionIntentProduction, crosspostReceipt(authority, "publish", key), admission(admit))
	return crosspostRefusal(err)
}

// ImportMedia downloads through the import every other link uses. The address
// may be signed, and no error of that import repeats it.
func (p crosspostPosts) ImportMedia(ctx context.Context, authority workspaceaccess.StoredAuthority, key string, media platform.AuthoredMedia) (string, error) {
	ctx, err := p.act(ctx, authority)
	if err != nil {
		return "", err
	}
	if p.media == nil {
		return "", &crossposts.Refusal{Message: "This server stores no files."}
	}
	receipt := crosspostReceipt(authority, "media", key)
	if receipt.RequestHash, err = idempotency.Hash(key); err != nil {
		return "", err
	}
	replay, found, err := idempotency.Replay[string](ctx, p.publications.db, receipt)
	if err != nil {
		return "", err
	}
	if found {
		kept, err := p.publications.db.NewSelect().Model((*models.MediaAttachment)(nil)).
			Where("id = ? AND workspace_id = ? AND trashed_at IS NULL", replay.Value, authority.WorkspaceID).Exists(ctx)
		if err != nil || kept {
			return replay.Value, err
		}
	}
	mediaID := ""
	err = p.media.importRemote(ctx, authority.UserID, authority.WorkspaceID, remoteSource{url: media.URL, userAgent: crosspostUserAgent, ownVideo: media.Kind != platform.AuthoredImage}, func(file remoteFile) error {
		result, err := p.media.processUploadStream(ctx, authority.WorkspaceID, "copied-"+string(media.Kind)+crosspostExtension(file.ContentType), file.ContentType, file.Size, file.Body,
			mediaUploadBytesInput{AltText: media.AltText, reservationID: file.ReservationID})
		mediaID, _ = result["id"].(string)
		return err
	})
	switch {
	case err == nil && mediaID != "":
		_, err := idempotency.Execute(ctx, p.publications.db, receipt, func(context.Context, bun.Tx) (string, error) { return mediaID, nil })
		return mediaID, err
	case errors.Is(err, inflight.ErrBusy):
		return "", crossposts.ErrBusy
	case err == nil:
		return "", errors.New("the stored file has no ID")
	case strings.Contains(err.Error(), "quota"):
		return "", &crossposts.Refusal{Message: "This workspace has no storage left for the files of this post."}
	}
	return "", err
}

func crosspostExtension(contentType string) string {
	kind, _, _ := strings.Cut(contentType, ";")
	switch strings.TrimSpace(strings.ToLower(kind)) {
	case "image/jpeg":
		return ".jpg"
	case "image/png":
		return ".png"
	case "image/webp":
		return ".webp"
	case "image/gif":
		return ".gif"
	case "video/mp4":
		return ".mp4"
	case "video/quicktime":
		return ".mov"
	}
	return ""
}

// recordError is the caller's own reason not to write the posts.
type recordError struct{ error }

func (e *recordError) Unwrap() error { return e.error }

// crosspostRefusal keeps answers that stay the same when asked again apart
// from trouble that passes.
func crosspostRefusal(err error) error {
	var refused *crossposts.Refusal
	var stopped *recordError
	if err == nil || errors.As(err, &refused) || errors.As(err, &stopped) || errors.Is(err, idempotency.ErrInProgress) {
		return err
	}
	category, known := publicationservice.CategoryOf(publicationApplicationError(err))
	if !known {
		return err
	}
	switch category {
	case publicationservice.ErrorRevisionConflict:
		return crossposts.ErrEdited
	case publicationservice.ErrorInvalidInput, publicationservice.ErrorAccessDenied, publicationservice.ErrorNotFound,
		publicationservice.ErrorInvalidLifecycleState, publicationservice.ErrorProviderReadiness:
		message := strings.TrimRight(strings.TrimSpace(err.Error()), ".")
		if message == "" {
			return err
		}
		return &crossposts.Refusal{Message: strings.ToUpper(message[:1]) + message[1:] + "."}
	}
	return fmt.Errorf("post command: %w", err)
}
