package handlers

import (
	"context"
	"errors"
	"math"
	"net/http"
	"strconv"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/zernio"
	"github.com/openpost/backend/internal/services/account_saver"
	"github.com/openpost/backend/internal/services/publishingconnections"
	"github.com/openpost/backend/internal/services/ratelimit"
)

const adminConnectionAccess = "Requires a workspace administrator signed in through a browser."
const memberConnectionAccess = "Requires a browser session with permission to connect accounts in the configured workspace."

type ZernioWorkspaceInput struct {
	WorkspaceID string `query:"workspace_id" required:"true"`
}
type ZernioSettings publishingconnections.Settings
type ZernioProfile struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}
type ZernioSettingsOutput struct {
	Body ZernioSettings
}
type ZernioProfilesInput struct {
	Body struct {
		WorkspaceID string `json:"workspace_id" minLength:"1"`
		APIKey      string `json:"api_key,omitempty" minLength:"1" maxLength:"4096" writeOnly:"true"`
	}
}
type ZernioProfilesOutput struct {
	Body struct {
		Profiles []ZernioProfile `json:"profiles" nullable:"false"`
	}
}
type ZernioConfigureInput struct {
	Body struct {
		WorkspaceID string   `json:"workspace_id" minLength:"1"`
		APIKey      string   `json:"api_key,omitempty" minLength:"1" maxLength:"4096" writeOnly:"true" doc:"Omit to use the server key or existing workspace key."`
		ProfileID   string   `json:"profile_id,omitempty" minLength:"1" maxLength:"128" doc:"Select an accessible profile, or omit to create a dedicated profile on first setup."`
		Platforms   []string `json:"platforms" nullable:"false" uniqueItems:"true" doc:"Networks available for new sign-ins. An empty list turns off new connections."`
	}
}
type ZernioConnectInput struct {
	Body struct {
		WorkspaceID string `json:"workspace_id" minLength:"1"`
		Platform    string `json:"platform" minLength:"1" maxLength:"64"`
		LoginMethod string `json:"login_method,omitempty" enum:"instagram_login,facebook_login"`
	}
}
type ZernioConnectOutput struct {
	NoStore string `header:"Cache-Control"`
	Body    ZernioConnectOutputBody
}
type ZernioConnectOutputBody publishingconnections.Launch
type ZernioCompleteInput struct {
	Body struct {
		State string `json:"state" format:"uuid" minLength:"36" maxLength:"36"`
	}
}

// Huma may include rejected credentials or malformed request bodies in
// validation details. Suppress those details only on credential routes.
type credentialAPI struct{ huma.API }

func (api credentialAPI) Transform(ctx huma.Context, status string, body any) (any, error) {
	switch problem := body.(type) {
	case *ErrorModel:
		problem.Errors = nil
	case *huma.ErrorModel:
		problem.Errors = nil
	}
	return api.API.Transform(ctx, status, body)
}

func (h *OAuthHandler) RegisterZernio(api huma.API) { h.registerZernio(api, zernio.New()) }

func (h *OAuthHandler) registerZernio(api huma.API, client publishingconnections.Client) {
	api = credentialAPI{api}
	service := publishingconnections.Service{ServerKey: h.zernio, DB: h.db, Encryptor: h.crypto, Saver: h.accountSaver, Client: client,
		LinkLimiter: ratelimit.NewShared(h.db)}
	h.registerConnectionLinks(api, service)
	operation := func(id, method, path, summary, description string) huma.Operation {
		op := huma.Operation{OperationID: id, Method: method, Path: "/accounts/zernio" + path, Summary: summary, Tags: []string{tagAccounts}, Description: description,
			Security: middleware.SessionOnlySecurity, Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)}, MaxBodyBytes: 16384, Errors: []int{400, 403, 409, 502}}
		if method == http.MethodPost || method == http.MethodPut {
			op.Errors = append(op.Errors, http.StatusTooManyRequests)
		}
		return op
	}
	huma.Register(api, operation("get-zernio-settings", http.MethodGet, "", "Read Zernio settings", adminConnectionAccess),
		func(ctx context.Context, in *ZernioWorkspaceInput) (*ZernioSettingsOutput, error) {
			settings, err := service.Settings(ctx, workspaceActor(ctx, middleware.GetUserID(ctx)), in.WorkspaceID)
			if err != nil {
				return nil, zernioError(err)
			}
			return &ZernioSettingsOutput{Body: ZernioSettings(settings)}, nil
		})
	huma.Register(api, operation("list-zernio-profiles", http.MethodPost, "/profiles", "List accessible Zernio profiles", adminConnectionAccess),
		func(ctx context.Context, in *ZernioProfilesInput) (*ZernioProfilesOutput, error) {
			profiles, err := service.Profiles(ctx, workspaceActor(ctx, middleware.GetUserID(ctx)), in.Body.WorkspaceID, in.Body.APIKey)
			if err != nil {
				return nil, zernioError(err)
			}
			out := &ZernioProfilesOutput{}
			out.Body.Profiles = make([]ZernioProfile, 0, len(profiles))
			for _, profile := range profiles {
				out.Body.Profiles = append(out.Body.Profiles, ZernioProfile{ID: profile.ID, Name: profile.Name})
			}
			return out, nil
		})
	configure := operation("configure-zernio", http.MethodPut, "", "Set the Zernio profile and enabled networks", adminConnectionAccess)
	configure.DefaultStatus = http.StatusNoContent
	huma.Register(api, configure, func(ctx context.Context, in *ZernioConfigureInput) (*struct{}, error) {
		b := in.Body
		err := service.Configure(ctx, workspaceActor(ctx, middleware.GetUserID(ctx)), b.WorkspaceID, b.APIKey, b.ProfileID, b.Platforms)
		return nil, zernioError(err)
	})
	remove := operation("disconnect-zernio", http.MethodDelete, "", "Remove the Zernio key and disconnect its accounts", adminConnectionAccess)
	remove.DefaultStatus = http.StatusNoContent
	huma.Register(api, remove, func(ctx context.Context, in *ZernioWorkspaceInput) (*struct{}, error) {
		return nil, zernioError(publishingconnections.Disconnect(ctx, h.db, workspaceActor(ctx, middleware.GetUserID(ctx)), in.WorkspaceID))
	})
	huma.Register(api, operation("connect-zernio", http.MethodPost, "/connect", "Start a social sign-in through Zernio", memberConnectionAccess),
		func(ctx context.Context, in *ZernioConnectInput) (*ZernioConnectOutput, error) {
			launch, err := service.Start(ctx, workspaceActor(ctx, middleware.GetUserID(ctx)), in.Body.WorkspaceID, in.Body.Platform, in.Body.LoginMethod, h.frontendURL)
			if err != nil {
				h.captureZernioFailure(ctx, in.Body.WorkspaceID, in.Body.Platform, err)
				return nil, zernioError(err)
			}
			return &ZernioConnectOutput{NoStore: "no-store", Body: ZernioConnectOutputBody(launch)}, nil
		})
	huma.Register(api, operation("complete-zernio", http.MethodPost, "/complete", "Verify the result of a Zernio sign-in", memberConnectionAccess),
		func(ctx context.Context, in *ZernioCompleteInput) (*ExchangeCodeOutput, error) {
			actor := workspaceActor(ctx, middleware.GetUserID(ctx))
			accounts, err := service.Complete(ctx, actor, in.Body.State)
			if err != nil {
				if workspaceID, network := service.Attempt(ctx, actor, in.Body.State); network != "" {
					h.captureZernioFailure(ctx, workspaceID, network, err)
				}
				return nil, zernioError(err)
			}
			return &ExchangeCodeOutput{Body: h.accountsConnected(ctx, accounts[0].WorkspaceID, accounts)}, nil
		})
}

func zernioIsLimiting(err error, upstream **platform.HTTPError) bool {
	return errors.As(err, upstream) && (*upstream).StatusCode == http.StatusTooManyRequests
}

func zernioRateLimit(upstream *platform.HTTPError) error {
	limited := huma.Error429TooManyRequests("Zernio is limiting requests. Try again later.")
	if upstream.RetryAfter <= 0 {
		return limited
	}
	seconds := strconv.Itoa(int(math.Ceil(upstream.RetryAfter.Seconds())))
	return huma.ErrorWithHeaders(limited, http.Header{"Retry-After": []string{seconds}})
}

func zernioError(err error) error {
	var limit account_saver.SocialAccountLimitError
	var upstream *platform.HTTPError
	switch {
	case err == nil:
		return nil
	case errors.Is(err, publishingconnections.ErrCredential):
		return huma.Error400BadRequest("Check the Zernio API key and its permissions.")
	case errors.Is(err, publishingconnections.ErrSelection):
		return huma.Error400BadRequest("Check the Zernio profile, network and account permissions.")
	case errors.Is(err, publishingconnections.ErrForbidden):
		return huma.Error403Forbidden(publishingconnections.ErrForbidden.Error())
	case errors.Is(err, publishingconnections.ErrHosted):
		return huma.Error403Forbidden(publishingconnections.ErrHosted.Error())
	case errors.Is(err, publishingconnections.ErrPlan):
		return planRequiredProblem()
	case errors.Is(err, publishingconnections.ErrLogin):
		return huma.Error403Forbidden("This Zernio sign-in is unavailable.")
	case errors.Is(err, publishingconnections.ErrState):
		return huma.Error400BadRequest("This sign-in is invalid or expired. Start again.")
	case errors.Is(err, publishingconnections.ErrLinkBusy):
		return huma.Error429TooManyRequests("Too many people are connecting accounts right now. Try again in a minute.")
	case errors.Is(err, publishingconnections.ErrPending):
		return newProblem(http.StatusConflict, "zernio_pending", "Zernio has not confirmed the connection yet.")
	case errors.As(err, &limit):
		return newProblem(http.StatusForbidden, "social_account_limit", "This workspace has reached its social account limit.")
	case errors.Is(err, publishingconnections.ErrConflict):
		return huma.Error409Conflict("The Zernio profile or account does not match this workspace.")
	case zernioIsLimiting(err, &upstream):
		return zernioRateLimit(upstream)
	case errors.Is(err, publishingconnections.ErrDiscovery):
		return huma.Error502BadGateway("Could not verify the connection with Zernio.")
	default:
		return huma.Error500InternalServerError("Could not update the Zernio connection.")
	}
}
