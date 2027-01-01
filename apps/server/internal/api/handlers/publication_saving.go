package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/medialifecycle"
	"github.com/openpost/backend/internal/services/publicationcards"
	publicationservice "github.com/openpost/backend/internal/services/publications"
	"github.com/openpost/backend/internal/services/publicationsource"
	"github.com/openpost/backend/internal/services/publicationtracking"
	renditionservice "github.com/openpost/backend/internal/services/renditions"
	"github.com/openpost/backend/internal/textcards"
	"github.com/uptrace/bun"
)

// postEdit is one change to a post inside a transaction. Every way to save a
// post fills in next and calls save, so all of them write the same thing.
type postEdit struct {
	handler  *PublicationHandler
	tx       bun.Tx
	stored   *renditionservice.Post
	next     *renditionservice.Post
	accounts map[string]models.SocialAccount
	// references are the client's names for the sources of this request.
	references []string
	// removed are the versions that someone deleted by name.
	removed []string
	now     time.Time
}

func (h *PublicationHandler) editPost(ctx context.Context, tx bun.Tx, publication *models.Publication, now time.Time) (*postEdit, error) {
	stored, err := renditionservice.Load(ctx, tx, publication)
	if err != nil {
		return nil, err
	}
	edit := h.newPostEdit(tx, stored, now)
	accountIDs := make([]string, 0, len(stored.Variants))
	for _, variant := range stored.Variants {
		accountIDs = append(accountIDs, variant.SocialAccountID)
	}
	if len(accountIDs) == 0 {
		return edit, nil
	}
	// A post keeps the version of an account that was disconnected since.
	var accounts []models.SocialAccount
	if err := requestAccounts(ctx, tx, &accounts).Where("id IN (?)", bun.List(accountIDs)).Scan(ctx); err != nil {
		return nil, err
	}
	for _, account := range accounts {
		edit.accounts[account.ID] = account
	}
	return edit, nil
}

func (h *PublicationHandler) newPostEdit(tx bun.Tx, stored *renditionservice.Post, now time.Time) *postEdit {
	return &postEdit{handler: h, tx: tx, stored: stored, next: stored.Clone(), accounts: map[string]models.SocialAccount{}, now: now}
}

// update works out the whole post that a request asks for. Accounts that the
// request does not mention follow the shared content.
func (edit *postEdit) update(ctx context.Context, input PublicationUpdateBody) error {
	if err := edit.updateSchedule(input.ScheduledAt, input.ClearSchedule); err != nil {
		return err
	}
	applyPublicationFieldUpdates(&edit.next.Publication, input)
	followed := input.Title != nil || input.Intent != nil || input.CreationPreset != nil || input.ContentProfile != nil || input.SourceURL != nil
	if input.Segments != nil {
		if err := edit.writeSources(ctx, input.Segments); err != nil {
			return err
		}
		followed = true
	} else if input.SourceText != nil {
		if err := edit.writeFirstBody(ctx, *input.SourceText); err != nil {
			return err
		}
		followed = true
	}
	if input.Renditions != nil {
		return edit.writeVariants(ctx, input.Renditions, nil)
	}
	if !followed {
		return nil
	}
	return edit.followSources(ctx)
}

func (edit *postEdit) updateSchedule(at *time.Time, clear bool) error {
	publication := &edit.next.Publication
	switch {
	case at != nil && clear:
		return errPublicationScheduleConflict
	case at != nil:
		if err := validateFuturePublicationSchedule(*at, edit.now); err != nil {
			return err
		}
		publication.ScheduledAt = *at
	case clear:
		publication.ScheduledAt, publication.ActualRunAt, publication.RandomDelayMinutes = time.Time{}, time.Time{}, 0
		if publication.Status == models.PublicationStatusScheduled {
			publication.Status = models.PublicationStatusDraft
		}
		edit.clearSchedule()
	}
	return nil
}

// settleSchedule keeps a scheduled post consistent with the accounts it has.
func (edit *postEdit) settleSchedule() error {
	if edit.next.Publication.Status != models.PublicationStatusScheduled {
		return nil
	}
	if len(edit.next.Variants) == 0 {
		return publicationservice.NewError(publicationservice.ErrorInvalidLifecycleState,
			errors.New("a scheduled post needs an account; cancel the schedule before removing the last one"))
	}
	for _, variant := range edit.next.Variants {
		if !variant.Delivered() {
			return nil
		}
	}
	// The accounts still waiting were removed, so everything left is out.
	edit.next.Publication.Status = models.PublicationStatusPublished
	return nil
}

// removeVariant deletes one version that someone named.
func (edit *postEdit) removeVariant(accountID, targetKey string) error {
	var kept []renditionservice.Variant
	var matched []renditionservice.Variant
	for _, variant := range edit.next.Variants {
		if variant.SocialAccountID == accountID && (targetKey == "" || variant.TargetKey == targetKey) {
			matched = append(matched, variant)
			continue
		}
		kept = append(kept, variant)
	}
	switch len(matched) {
	case 0:
		return huma.Error404NotFound("publication destination not found")
	case 1:
		if matched[0].Delivered() {
			return publicationservice.NewError(publicationservice.ErrorInvalidLifecycleState, renditionservice.ErrDeliveredRemoved)
		}
		edit.removed = append(edit.removed, matched[0].ID)
		edit.next.Variants = kept
		return nil
	default:
		return huma.Error409Conflict("target_key is required when an account has multiple publication destinations")
	}
}

// writeSources replaces the shared content.
func (edit *postEdit) writeSources(ctx context.Context, inputs []PublicationSegmentInput) error {
	sources, err := edit.next.WriteSources(inputs, edit.now)
	if err != nil {
		return err
	}
	edit.references = make([]string, len(sources))
	for i := range inputs {
		edit.references[i] = inputs[i].ID
	}
	edit.next.Sources = sources
	return edit.checkTrackedLinks(ctx)
}

// writeFirstBody changes the shared text for clients that know only one.
func (edit *postEdit) writeFirstBody(ctx context.Context, body string) error {
	sources, err := edit.next.WriteFirstBody(body, edit.now)
	if err != nil {
		return err
	}
	edit.next.Sources = sources
	return edit.checkTrackedLinks(ctx)
}

func (edit *postEdit) checkTrackedLinks(ctx context.Context) error {
	next := renditionservice.SourceRows(edit.next.Sources)
	if !publicationsource.HasTrackedLinks(next) {
		return nil
	}
	err := publicationtracking.ValidateAssignments(ctx, edit.tx, edit.stored.Publication.WorkspaceID,
		publicationPollSources(next), publicationPollSources(renditionservice.SourceRows(edit.stored.Sources)))
	if errors.Is(err, publicationtracking.ErrUnavailable) || errors.Is(err, publicationsource.ErrTrackedLinks) {
		return publicationservice.NewError(publicationservice.ErrorInvalidInput, err)
	}
	return err
}

// authoring prepares the shared content before and after the edit, with
// everything needed to work out versions without asking the database again.
func (edit *postEdit) authoring(ctx context.Context, defaultMedia []PublicationMediaInput, inputs []RenditionInput) (before, after *renditionservice.Authoring, err error) {
	mediaIDs := append(edit.stored.MediaIDs(), edit.next.MediaIDs()...)
	mediaIDs = append(mediaIDs, allPublicationMediaIDs(defaultMedia, nil, inputs)...)
	after, err = edit.handler.authoring(ctx, edit.tx, &edit.next.Publication, edit.next.Sources, edit.accounts, mediaIDs)
	if err != nil {
		return nil, nil, err
	}
	after.References, after.DefaultMedia = edit.references, defaultMedia
	previous := *after
	previous.Publication, previous.Sources = &edit.stored.Publication, edit.stored.Sources
	previous.References, previous.DefaultMedia = nil, nil
	return &previous, after, nil
}

// authoring loads what deciding a format needs: files and connector formats.
func (h *PublicationHandler) authoring(ctx context.Context, db bun.IDB, publication *models.Publication, sources []renditionservice.Source, accounts map[string]models.SocialAccount, mediaIDs []string) (*renditionservice.Authoring, error) {
	media := map[string]models.MediaAttachment{}
	if mediaIDs = uniqueNonEmpty(mediaIDs); len(mediaIDs) > 0 {
		var rows []models.MediaAttachment
		if err := db.NewSelect().Model(&rows).Where("id IN (?)", bun.List(mediaIDs)).Scan(ctx); err != nil {
			return nil, err
		}
		for _, row := range rows {
			media[row.ID] = row
		}
	}
	bindings, err := h.connectorBindings(ctx, db, accounts)
	if err != nil {
		return nil, err
	}
	return &renditionservice.Authoring{
		Publication: publication, Sources: sources, Accounts: accounts, Media: media,
		// Stored state only: Zernio, a bound connector's manifest, or the native
		// catalog. Live provider checks belong to the interactive resolver.
		Resolve: func(account models.SocialAccount, input capabilities.ResolveInput) capabilities.ResolvedCapability {
			if account.PublishingConnectionID != "" {
				return capabilities.ResolveZernio(account.Platform, input)
			}
			if binding, bound := bindings[account.ID]; bound {
				if catalog, err := h.boundConnectorCapabilities(account, binding); err == nil {
					return capabilities.ResolveCatalog(account.Platform, catalog, input)
				}
			}
			return capabilities.Resolve(account.Platform, input)
		},
	}, nil
}

// writeVariants makes these versions the only ones of the post.
func (edit *postEdit) writeVariants(ctx context.Context, inputs []RenditionInput, defaultMedia []PublicationMediaInput) error {
	variants, err := edit.deriveVariants(ctx, inputs, defaultMedia)
	if err != nil {
		return err
	}
	return edit.next.Replace(variants, edit.accounts)
}

// mergeVariants writes these versions and leaves the others alone.
func (edit *postEdit) mergeVariants(ctx context.Context, inputs []RenditionInput) error {
	variants, err := edit.deriveVariants(ctx, inputs, nil)
	if err != nil {
		return err
	}
	edit.next.Merge(variants, edit.accounts)
	return nil
}

func (edit *postEdit) deriveVariants(ctx context.Context, inputs []RenditionInput, defaultMedia []PublicationMediaInput) ([]renditionservice.Variant, error) {
	before, after, err := edit.authoring(ctx, defaultMedia, inputs)
	if err != nil {
		return nil, err
	}
	if err := after.CheckInputs(inputs, edit.now); err != nil {
		return nil, err
	}
	for i := range inputs {
		if err := edit.prepareVariantInput(before, after, &inputs[i]); err != nil {
			return nil, err
		}
	}
	return after.Variants(inputs)
}

func (edit *postEdit) prepareVariantInput(before, after *renditionservice.Authoring, input *RenditionInput) error {
	account := edit.accounts[input.SocialAccountID]
	known := false
	for _, stored := range edit.stored.Variants {
		known = known || stored.SocialAccountID == account.ID
	}
	if !known && edit.handler.textCards != nil {
		// Only a new account gets the creation default. A stored version
		// without the setting has it off, including older scheduled posts.
		input.Settings = newAccountTextCardDefaults(account, input.Settings)
	}
	key, err := renditionservice.TargetKey(account, input.TargetKey, input.Settings)
	if err != nil {
		return publicationservice.NewError(publicationservice.ErrorInvalidInput, err)
	}
	index, found := edit.stored.Find(renditionservice.Target{SocialAccountID: account.ID, Key: key}, edit.accounts)
	if !found {
		return nil
	}
	return after.KeepMentions(before, input, edit.stored.Variants[index])
}

// followSources brings every version up to date with the shared content.
func (edit *postEdit) followSources(ctx context.Context) error {
	before, after, err := edit.authoring(ctx, nil, nil)
	if err != nil {
		return err
	}
	for i, variant := range edit.next.Variants {
		if variant.Delivered() {
			continue
		}
		if edit.next.Variants[i], err = after.Follow(before, variant); err != nil {
			return err
		}
	}
	return nil
}

// clearSchedule returns every waiting version to a draft without a time.
func (edit *postEdit) clearSchedule() {
	for i := range edit.next.Variants {
		variant := &edit.next.Variants[i]
		if variant.Status != models.RenditionStatusScheduled || variant.Delivered() {
			continue
		}
		variant.Status, variant.ScheduleOverride = models.RenditionStatusDraft, time.Time{}
		for o := range variant.Outputs {
			variant.Outputs[o].Status = models.RenditionStatusDraft
		}
	}
}

// drawCards draws the text cards that the wanted versions need.
func (edit *postEdit) drawCards(ctx context.Context) error {
	sources := renditionservice.SourceRows(edit.next.Sources)
	for i := range edit.next.Variants {
		variant := &edit.next.Variants[i]
		if variant.Delivered() {
			continue
		}
		draws := edit.handler.textCards != nil && textcards.Supported(variant.Platform, "") && renditionservice.CardsEnabled(variant.SettingsJSON)
		for o := range variant.Outputs {
			output := &variant.Outputs[o]
			attachments, cards := output.Attachments(), output.Cards()
			if !draws {
				if len(cards) > 0 {
					output.Media = attachments
				}
				continue
			}
			account := edit.accounts[variant.SocialAccountID]
			settings := mergePublicationSettings(decodeStoredSettings(variant.SettingsJSON), decodeStoredSettings(output.SettingsJSON))
			body := output.Body
			joined := len(variant.Outputs) == 1 && len(sources) > 1
			if delivered, _, err := publicationsource.DeliveryText(sources, output.PublicationSegmentID, output.SourceOverridesJSON, output.BodyOverride, decodeStoredSettings(output.SettingsJSON), joined, body, variant.Platform, account.InstanceURL, account.ID); err == nil {
				body = delivered
			}
			cards, err := edit.handler.textCards.Draw(ctx, edit.tx, account, publicationcards.Post{
				Body: body, OutputProfile: variant.OutputProfile, Settings: settings, Attachments: len(attachments), Cards: cards,
			})
			if errors.Is(err, publicationcards.ErrRenderBusy) {
				return huma.Error429TooManyRequests("Text card rendering is busy; try again shortly")
			}
			if err != nil {
				return huma.Error400BadRequest("Could not create the text card: " + err.Error())
			}
			output.Media = slices.Concat(cards, attachments)
		}
	}
	return nil
}

// save writes the edit and returns the parts of the post that someone changed.
func (edit *postEdit) save(ctx context.Context) ([]string, error) {
	if err := edit.drawCards(ctx); err != nil {
		return nil, err
	}
	publicationID := edit.stored.Publication.ID
	if len(edit.removed) > 0 {
		if err := edit.handler.cancelPendingReplyJobsForDeletedTargetsTx(ctx, edit.tx, publicationID, edit.removed); err != nil {
			return nil, err
		}
	}
	if err := edit.handler.rejectReplyJobsForReplacedTargetsTx(ctx, edit.tx, publicationID, edit.stored.Removed(edit.next)); err != nil {
		return nil, err
	}
	if err := renditionservice.Save(ctx, edit.tx, edit.stored, edit.next, edit.now); err != nil {
		return nil, err
	}
	if edit.handler.textCards != nil {
		current := edit.next.CardIDs()
		var superseded []string
		for _, id := range edit.stored.CardIDs() {
			if !slices.Contains(current, id) {
				superseded = append(superseded, id)
			}
		}
		if err := edit.handler.textCards.Finalize(ctx, edit.tx, edit.stored.Publication.WorkspaceID, superseded); err != nil {
			return nil, err
		}
	}
	if err := medialifecycle.KeepPublicationMedia(ctx, edit.tx, &edit.next.Publication); err != nil {
		return nil, err
	}
	if err := medialifecycle.TouchWithDB(ctx, edit.tx, append(edit.stored.MediaIDs(), edit.next.MediaIDs()...), edit.now); err != nil {
		return nil, err
	}
	return publicationservice.ChangedAuthoredDomains(edit.authored(edit.stored), edit.authored(edit.next)), nil
}

// authored describes the post for comparing what people decided. It leaves
// out everything a reader would need the database for.
func (edit *postEdit) authored(post *renditionservice.Post) PublicationResponse {
	response := publicationResponse(&post.Publication, nil)
	summary := func(id, role string, order int, alt string, timestamp int, settings string) MediaSummary {
		return MediaSummary{ID: id, Role: role, DisplayOrder: order, AltText: alt, ThumbnailTimestampMS: timestamp, Settings: decodeStoredSettings(settings)}
	}
	media := map[string][]MediaSummary{}
	for _, source := range post.Sources {
		for _, row := range source.Media {
			media[source.ID] = append(media[source.ID], summary(row.MediaID, row.Role, row.DisplayOrder, row.AltText, row.ThumbnailTimestampMS, row.SettingsJSON))
		}
	}
	response.Segments = publicationSegmentResponses(post.Publication, renditionservice.SourceRows(post.Sources), media, nil)
	for _, variant := range post.Variants {
		rows := make([]models.RenditionSegment, len(variant.Outputs))
		outputMedia := map[string][]MediaSummary{}
		for i, output := range variant.Outputs {
			rows[i] = output.RenditionSegment
			for _, row := range output.Media {
				outputMedia[output.ID] = append(outputMedia[output.ID], summary(row.MediaID, row.Role, row.DisplayOrder, row.AltText, row.ThumbnailTimestampMS, row.SettingsJSON))
			}
		}
		rendition := renditionResponse(variant.Rendition, nil)
		if rendition.TargetKey == "" {
			// Destinations without a key belong to the account itself.
			rendition.TargetKey, _ = renditionservice.TargetKey(edit.accounts[variant.SocialAccountID], "", rendition.Settings)
		}
		rendition.Segments = renditionSegmentResponses(variant.Rendition, rows, outputMedia)
		response.Renditions = append(response.Renditions, rendition)
	}
	return response
}

func (h *PublicationHandler) loadPublicationResponseTx(ctx context.Context, tx bun.Tx, publication *models.Publication) (PublicationResponse, error) {
	responses, err := h.loadPublicationResponsesWithDB(ctx, tx, []models.Publication{*publication})
	if err != nil {
		return PublicationResponse{}, err
	}
	if len(responses) != 1 {
		return PublicationResponse{}, errors.New("failed to load saved publication")
	}
	return responses[0], nil
}

func decodeStoredSettings(value string) map[string]any {
	settings := map[string]any{}
	_ = json.Unmarshal([]byte(value), &settings)
	return settings
}
