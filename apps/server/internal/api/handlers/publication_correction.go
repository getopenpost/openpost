package handlers

import (
	"context"
	"errors"
	"strings"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/lifecycle"
	publicationservice "github.com/openpost/backend/internal/services/publications"
	"github.com/uptrace/bun"
)

var errCorrectionSent = userMessageError("This post already went out there, or may have. Choose only the networks that refused it.")

// prepareCorrectionTx limits a corrected copy to the destinations that refused the
// original. It returns the copy that already covers them instead of allowing a second,
// because two copies could each publish the same post.
func (command publicationApplication) prepareCorrectionTx(
	ctx context.Context,
	tx bun.Tx,
	publication *models.Publication,
	prepared *preparedPublicationCreate,
) (existing PublicationResponse, found bool, err error) {
	originalID := publication.CorrectsPublicationID
	if err := lockOrganizationForPublicationMutationTx(ctx, tx, originalID); err != nil {
		return existing, false, err
	}
	if err := lockPublicationMutationTx(ctx, tx, originalID); err != nil {
		return existing, false, err
	}
	var original models.Publication
	if err := tx.NewSelect().Model(&original).Where("id = ?", originalID).Scan(ctx); err != nil {
		return existing, false, err
	}
	if original.WorkspaceID != publication.WorkspaceID {
		return existing, false, errPublicationNotFound
	}
	remaining, existingID, err := uncorrectedRenditionsTx(ctx, tx, originalID, prepared)
	if err != nil {
		return existing, false, err
	}
	if len(remaining) > 0 {
		prepared.input.Renditions = remaining
		return existing, false, nil
	}
	if existingID == "" {
		return existing, false, publicationservice.NewError(publicationservice.ErrorInvalidLifecycleState, errCorrectionSent)
	}
	var correction models.Publication
	if err := tx.NewSelect().Model(&correction).Where("id = ?", existingID).Scan(ctx); err != nil {
		return existing, false, err
	}
	responses, err := command.handler.loadPublicationResponsesWithDB(ctx, tx, []models.Publication{correction})
	if err != nil {
		return existing, false, err
	}
	if len(responses) != 1 {
		return existing, false, errors.New("failed to load corrected publication")
	}
	return responses[0], true, nil
}

// uncorrectedRenditionsTx returns the requested destinations no other copy covers yet,
// and the copy that covers the rest. It refuses a destination the original reached.
func uncorrectedRenditionsTx(
	ctx context.Context,
	tx bun.Tx,
	originalID string,
	prepared *preparedPublicationCreate,
) (remaining []RenditionInput, existingID string, err error) {
	correctable, err := lifecycle.CorrectableTargets(ctx, tx, originalID, prepared.now)
	if err != nil {
		return nil, "", err
	}
	corrected, err := lifecycle.CorrectedTargets(ctx, tx, originalID)
	if err != nil {
		return nil, "", err
	}
	remaining = make([]RenditionInput, 0, len(prepared.input.Renditions))
	for _, input := range prepared.input.Renditions {
		key, err := normalizeRenditionTargetKey(prepared.accounts[input.SocialAccountID], input.TargetKey, input.Settings)
		if err != nil {
			return nil, "", publicationservice.NewError(publicationservice.ErrorInvalidInput, err)
		}
		target := lifecycle.Target{SocialAccountID: input.SocialAccountID, TargetKey: key}
		if correctionID, ok := corrected[target]; ok {
			existingID = correctionID
			continue
		}
		if !correctable[target] {
			return nil, "", publicationservice.NewError(publicationservice.ErrorInvalidLifecycleState, errCorrectionSent)
		}
		remaining = append(remaining, input)
	}
	return remaining, existingID, nil
}

// requireCorrectionUnsentTx keeps a corrected copy away from every destination the
// original reached, even when someone adds it back in the composer.
func requireCorrectionUnsentTx(ctx context.Context, tx bun.Tx, publicationID string) error {
	err := lifecycle.RequireNotAlreadySent(ctx, tx, publicationID)
	var sent *lifecycle.AlreadySentError
	if !errors.As(err, &sent) {
		return err
	}
	names := make([]string, 0, len(sent.Platforms))
	for _, name := range sent.Platforms {
		names = append(names, capabilities.ProviderDisplayName(name))
	}
	return publicationservice.NewError(publicationservice.ErrorInvalidLifecycleState, userMessageError(
		"This post is already on "+strings.Join(names, " and ")+", or may be. Remove it there to send the rest."))
}
