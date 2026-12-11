package handlers

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/platform/zernio"
	"github.com/openpost/backend/internal/services/account_saver"
	"github.com/openpost/backend/internal/services/publishingconnections"
	"github.com/openpost/backend/internal/services/workspaceaccess"
)

const zernioAccess = "Self-hosted only. Requires an instance administrator signed in through a browser with admin access to the selected workspace."

type ZernioDiscoverInput struct {
	Body struct {
		WorkspaceID string `json:"workspace_id" minLength:"1"`
		APIKey      string `json:"api_key,omitempty" minLength:"1" maxLength:"4096" writeOnly:"true" doc:"Omit to use the server key or the key saved for this workspace."`
	}
}

type ZernioImportInput struct {
	Body struct {
		WorkspaceID string   `json:"workspace_id" minLength:"1"`
		APIKey      string   `json:"api_key,omitempty" minLength:"1" maxLength:"4096" writeOnly:"true" doc:"Omit to use the server key or the key saved for this workspace."`
		AccountIDs  []string `json:"account_ids" minItems:"1" uniqueItems:"true" nullable:"false"`
	}
}

type ZernioDisconnectInput struct {
	WorkspaceID string `query:"workspace_id" required:"true"`
}

type ZernioAccountsOutput struct {
	Body struct {
		Accounts []publishingconnections.Account `json:"accounts" nullable:"false"`
	}
}

// Huma includes rejected values (even the entire body for malformed JSON)
// in validation details. Suppress those details only on credential routes.
type zernioAPI struct{ huma.API }

func (api zernioAPI) Transform(ctx huma.Context, status string, body any) (any, error) {
	switch problem := body.(type) {
	case *ErrorModel:
		problem.Errors = nil
	case *huma.ErrorModel:
		problem.Errors = nil
	}
	return api.API.Transform(ctx, status, body)
}

func (h *OAuthHandler) RegisterZernio(api huma.API) {
	h.registerZernio(api, zernio.New())
}

func (h *OAuthHandler) registerZernio(api huma.API, client publishingconnections.Discoverer) {
	api = zernioAPI{api}
	auth := huma.Middlewares{middleware.AuthMiddleware(api, h.auth)}
	service := publishingconnections.Service{ServerKey: h.zernio, DB: h.db, Encryptor: h.crypto, Saver: h.accountSaver, Client: client}
	huma.Register(api, huma.Operation{
		OperationID: "discover-zernio-accounts", Method: http.MethodPost, Path: "/accounts/zernio/discover",
		Summary: "Find Instagram accounts available through Zernio", Tags: []string{tagAccounts},
		Description: zernioAccess,
		Middlewares: auth, MaxBodyBytes: 16384, Errors: []int{400, 403, 409, 502},
	}, func(ctx context.Context, input *ZernioDiscoverInput) (*ZernioAccountsOutput, error) {
		actor := workspaceActor(ctx, middleware.GetUserID(ctx))
		return zernioOutput(service.Discover(ctx, actor, strings.TrimSpace(input.Body.WorkspaceID), input.Body.APIKey))
	})
	huma.Register(api, huma.Operation{
		OperationID: "import-zernio-accounts", Method: http.MethodPost, Path: "/accounts/zernio/import",
		Summary: "Connect selected Instagram accounts through Zernio", Tags: []string{tagAccounts},
		Description: zernioAccess,
		Middlewares: auth, MaxBodyBytes: 65536, Errors: []int{400, 403, 409, 502},
	}, func(ctx context.Context, input *ZernioImportInput) (*ZernioAccountsOutput, error) {
		actor := workspaceActor(ctx, middleware.GetUserID(ctx))
		return zernioOutput(service.Import(ctx, actor, strings.TrimSpace(input.Body.WorkspaceID), input.Body.APIKey, input.Body.AccountIDs))
	})
	huma.Register(api, huma.Operation{
		OperationID: "disconnect-zernio", Method: http.MethodDelete, Path: "/accounts/zernio",
		Summary: "Remove the Zernio key and disconnect its Instagram accounts", Tags: []string{tagAccounts},
		Description: zernioAccess,
		Middlewares: auth, DefaultStatus: http.StatusNoContent, Errors: []int{400, 403},
	}, func(ctx context.Context, input *ZernioDisconnectInput) (*struct{}, error) {
		workspaceID := strings.TrimSpace(input.WorkspaceID)
		actor := workspaceActor(ctx, middleware.GetUserID(ctx))
		if err := requireWorkspaceLevel(ctx, h.db, workspaceID, actor.UserID, workspaceaccess.LevelAdminister); err != nil {
			return nil, err
		}
		if err := publishingconnections.Disconnect(ctx, h.db, actor, workspaceID); err != nil {
			return nil, zernioError(err)
		}
		return nil, nil
	})
}

func zernioOutput(accounts []publishingconnections.Account, err error) (*ZernioAccountsOutput, error) {
	if err != nil {
		return nil, zernioError(err)
	}
	out := &ZernioAccountsOutput{}
	out.Body.Accounts = accounts
	return out, nil
}

func zernioError(err error) error {
	var limit account_saver.SocialAccountLimitError
	switch {
	case errors.Is(err, publishingconnections.ErrCredential):
		return huma.Error400BadRequest("Check the Zernio API key and its permissions.")
	case errors.Is(err, publishingconnections.ErrSelection):
		return huma.Error400BadRequest("Select available Instagram accounts.")
	case errors.Is(err, publishingconnections.ErrForbidden):
		return huma.Error403Forbidden(publishingconnections.ErrForbidden.Error())
	case errors.As(err, &limit):
		return newProblem(http.StatusForbidden, "social_account_limit", "This workspace has reached its social account limit.")
	case errors.Is(err, publishingconnections.ErrConflict):
		return huma.Error409Conflict("Use a key for the same Zernio user, workspace and connected accounts.")
	case errors.Is(err, publishingconnections.ErrDiscovery):
		return huma.Error502BadGateway("Could not load Instagram accounts from Zernio.")
	default:
		return huma.Error500InternalServerError("Could not update the Zernio connection.")
	}
}
