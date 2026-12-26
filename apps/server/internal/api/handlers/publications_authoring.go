package handlers

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/idempotency"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/drafts"
	"github.com/uptrace/bun"
)

func (h *PublicationHandler) deleteRendition(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "delete-publication-rendition",
		Method:      http.MethodDelete,
		Path:        "/publications/{id}/renditions/{account_id}",
		Summary:     "Delete one saved publication destination",
		Description: "This permanently removes the destination and its segment and media overrides. Deselecting an account does not call this operation.",
		Tags:        []string{tagPublications},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403, 404, 409},
	}, func(ctx context.Context, input *DeletePublicationRenditionInput) (*ActionOutput, error) {
		if !input.Confirm {
			return nil, huma.Error400BadRequest("confirm=true is required to delete a saved destination")
		}
		if err := drafts.RequireExpectedRevision(input.ExpectedRevision); err != nil {
			return nil, err
		}
		if err := h.requireExternalPublicationAccounts(ctx, input.PathID); err != nil {
			return nil, err
		}
		response, err := h.publicationApplication().RemoveVariant(ctx, middleware.GetUserID(ctx), input.PathID, input.ExpectedRevision, input.AccountID, input.TargetKey)
		if err != nil {
			return nil, publicationMutationHTTPError(err, "failed to delete publication destination")
		}
		output := actionMessage("publication destination deleted", "")
		output.Body.Revision = response.Revision
		return output, nil
	})
}

func (h *PublicationHandler) upsertRenditions(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "upsert-publication-renditions",
		Method:      http.MethodPut,
		Path:        "/publications/{id}/renditions",
		Summary:     "Add or update publication renditions",
		Tags:        []string{tagPublications},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
	}, func(ctx context.Context, input *UpsertRenditionsInput) (*PublicationOutput, error) {
		if err := h.requireExternalPublicationAccounts(ctx, input.PathID); err != nil {
			return nil, err
		}
		if err := drafts.RequireExpectedRevision(input.Body.ExpectedRevision); err != nil {
			return nil, err
		}
		var request *idempotency.Request
		if strings.TrimSpace(input.IdempotencyKey) != "" {
			keyed, err := mutationIdempotencyRequest(ctx, "", "upsert-publication-renditions", input.IdempotencyKey)
			if err != nil {
				return nil, err
			}
			request = &keyed
		}
		response, err := h.publicationApplication().SetVariants(ctx, middleware.GetUserID(ctx), input.PathID, input.Body.ExpectedRevision, input.Body.Renditions, request)
		if err != nil {
			return nil, publicationMutationHTTPError(err, "failed to update publication renditions")
		}
		return &PublicationOutput{Body: response}, nil
	})
}

// connectorBindings reads which of these accounts publish through a connector.
func (h *PublicationHandler) connectorBindings(ctx context.Context, db bun.IDB, accounts map[string]models.SocialAccount) (map[string]models.ProviderAccountBinding, error) {
	if h == nil || h.connectors == nil {
		return nil, nil
	}
	var accountIDs []string
	for id, account := range accounts {
		if account.PublishingConnectionID == "" {
			accountIDs = append(accountIDs, id)
		}
	}
	if len(accountIDs) == 0 {
		return nil, nil
	}
	var rows []models.ProviderAccountBinding
	if err := db.NewSelect().Model(&rows).Where("social_account_id IN (?)", bun.List(accountIDs)).Scan(ctx); err != nil {
		return nil, err
	}
	bindings := make(map[string]models.ProviderAccountBinding, len(rows))
	for _, row := range rows {
		if row.WorkspaceID == accounts[row.SocialAccountID].WorkspaceID {
			bindings[row.SocialAccountID] = row
		}
	}
	return bindings, nil
}

func (h *PublicationHandler) boundConnectorCapabilities(account models.SocialAccount, binding models.ProviderAccountBinding) ([]capabilities.Capability, error) {
	_, entry, err := h.connectors.ClientForWorkspace(binding.InstallationID, account.WorkspaceID)
	if err != nil {
		return nil, err
	}
	if entry.Manifest.CapabilityRevision != binding.CapabilityRevision {
		return nil, errors.New("connector capabilities changed; reconnect account before publishing")
	}
	return entry.Capabilities(), nil
}

// connectorCapabilitiesWithDB reports the formats of a connector account, and
// whether the account has a connector at all.
func (h *PublicationHandler) connectorCapabilitiesWithDB(
	ctx context.Context,
	db bun.IDB,
	account models.SocialAccount,
) ([]capabilities.Capability, bool, error) {
	if db == nil {
		return nil, false, nil
	}
	bindings, err := h.connectorBindings(ctx, db, map[string]models.SocialAccount{account.ID: account})
	if err != nil {
		return nil, false, err
	}
	binding, bound := bindings[account.ID]
	if !bound {
		return nil, false, nil
	}
	catalog, err := h.boundConnectorCapabilities(account, binding)
	return catalog, true, err
}
