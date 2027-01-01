package handlers

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	account_saver "github.com/openpost/backend/internal/services/account_saver"
	"github.com/openpost/backend/internal/textutil"
)

type BlueskyLoginInput struct {
	Body struct {
		WorkspaceID string `json:"workspace_id" doc:"Workspace ID"`
		Handle      string `json:"handle" doc:"Bluesky handle (e.g. user.bsky.social)"`
		AppPassword string `json:"app_password" doc:"Bluesky app password (Settings > App Passwords)"`
		Intent      string `json:"intent,omitempty" enum:"production,certification_test" doc:"Typed execution intent; certification_test requires an unscoped instance administrator"`
	}
}

type BlueskyLoginOutput struct {
	Body AccountConnectionResponse
}

func (h *OAuthHandler) BlueskyLogin(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "bluesky-login",
		Method:      http.MethodPost,
		Path:        "/accounts/bluesky/login",
		Summary:     "Connect Bluesky account using app password",
		Tags:        []string{tagAccounts},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403, 502},
	}, func(ctx context.Context, input *BlueskyLoginInput) (*BlueskyLoginOutput, error) {
		userID := middleware.GetUserID(ctx)
		intent, err := h.connectionIntent(ctx, input.Body.Intent)
		if err != nil {
			return nil, err
		}
		if err := h.ensureCanStartAccountConnection(ctx, input.Body.WorkspaceID, userID); err != nil {
			return nil, err
		}

		if _, ok := h.provider("bluesky"); !ok {
			return nil, huma.Error400BadRequest("Bluesky is not set up on this server. Ask your OpenPost admin.")
		}
		if err := h.requireProviderConnection(ctx, "bluesky", "", intent); err != nil {
			return nil, err
		}

		connection, err := h.bluesky.Connect(ctx, input.Body.Handle, input.Body.AppPassword)
		if err != nil {
			return nil, h.blueskyLoginError(ctx, input.Body.WorkspaceID, err)
		}
		if err := h.requireProviderConnectionCompletion(
			ctx, "bluesky", "", string(intent), userID,
		); err != nil {
			return nil, err
		}
		if providerKey := platform.AccountProviderKey("bluesky", connection.Identity.Instance(), ""); providerKey != "bluesky" {
			h.registerProvider(providerKey, connection.Adapter)
		}

		account, err := h.accountSaver.SaveAccountFromInput(ctx, account_saver.SaveAccountInput{
			Actor:            workspaceActor(ctx, userID),
			UserID:           userID,
			WorkspaceID:      input.Body.WorkspaceID,
			Identity:         connection.Identity,
			AccountUsername:  connection.Profile.Username,
			AccountAvatarURL: connection.Profile.AvatarURL,
			Token:            connection.Token,
			Grant:            authorizationGrantInput(connection.Adapter),
		})
		if err != nil {
			log.Printf("[BlueskyLogin] Failed to save account: %v", err)
			return nil, huma.Error403Forbidden(accountConnectionErrorMessage(err))
		}

		resp := h.accountsConnected(ctx, input.Body.WorkspaceID, []*models.SocialAccount{account})
		return &BlueskyLoginOutput{Body: resp}, nil
	})
}

// Transport errors name internal hosts, so only the log carries the detail.
func (h *OAuthHandler) blueskyLoginError(ctx context.Context, workspaceID string, err error) error {
	log.Printf("[BlueskyLogin] Sign-in failed: %v", err)
	switch {
	case errors.Is(err, platform.ErrIdentityMismatch):
		h.captureDestinationConnectionFailed(ctx, "bluesky", "identity_mismatch", workspaceID)
		return huma.Error400BadRequest("Could not confirm that this server hosts the Bluesky account. Try again with the account's handle.")
	case errors.Is(err, platform.ErrBlueskyServerUnresolved):
		return huma.Error502BadGateway("could not resolve the Bluesky account's personal data server")
	default:
		h.captureDestinationConnectionFailed(ctx, "bluesky", "login_failed", workspaceID)
		return huma.Error500InternalServerError("bluesky login failed")
	}
}

type DevNullLoginInput struct {
	Body struct {
		WorkspaceID string `json:"workspace_id" doc:"Workspace ID"`
		Username    string `json:"username" doc:"dev/null username (your GitHub username)"`
		PrivateKey  string `json:"private_key" doc:"OpenSSH private key whose public half is on your GitHub account (stored encrypted, used only to sign commits)"`
		Intent      string `json:"intent,omitempty" enum:"production,certification_test" doc:"Typed execution intent; certification_test requires an unscoped instance administrator"`
	}
}

type DevNullLoginOutput struct {
	Body AccountConnectionResponse
}

// DevNullLogin connects a dev/null account with an SSH private key. The key
// is verified against dev-null.sh and then stored encrypted; every publish
// signs its commit payload with it, exactly like the official commit script.
func (h *OAuthHandler) DevNullLogin(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "devnull-login",
		Method:      http.MethodPost,
		Path:        "/accounts/devnull/login",
		Summary:     "Connect a dev/null account using an SSH private key",
		Tags:        []string{tagAccounts},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403, 502},
	}, func(ctx context.Context, input *DevNullLoginInput) (*DevNullLoginOutput, error) {
		userID := middleware.GetUserID(ctx)
		intent, err := h.connectionIntent(ctx, input.Body.Intent)
		if err != nil {
			return nil, err
		}
		if err := h.ensureCanStartAccountConnection(ctx, input.Body.WorkspaceID, userID); err != nil {
			return nil, err
		}
		if err := h.requireProviderConnection(ctx, "devnull", "", intent); err != nil {
			return nil, err
		}

		adapter, ok := h.provider("devnull")
		if !ok {
			return nil, huma.Error400BadRequest("devnull not configured")
		}
		identity, tokenResp, profile, err := platform.VerifyLogin(ctx, "devnull", adapter, strings.TrimSpace(input.Body.Username), input.Body.PrivateKey)
		if err != nil {
			log.Printf("[DevNullLogin] Login failed: %v", err)
			return nil, huma.Error400BadRequest(devNullLoginErrorMessage(err))
		}
		if err := h.requireProviderConnectionCompletion(ctx, "devnull", "", string(intent), userID); err != nil {
			return nil, err
		}

		account, err := h.accountSaver.SaveAccountFromInput(ctx, account_saver.SaveAccountInput{
			Actor:            workspaceActor(ctx, userID),
			UserID:           userID,
			WorkspaceID:      input.Body.WorkspaceID,
			Identity:         identity,
			AccountUsername:  textutil.FirstNonEmpty(profile.Username, input.Body.Username),
			AccountAvatarURL: profile.AvatarURL,
			Token:            tokenResp,
			CapabilityState:  profile.CapabilityState,
			Grant:            authorizationGrantInput(adapter),
		})
		if err != nil {
			log.Printf("[DevNullLogin] Failed to save account: %v", err)
			return nil, huma.Error403Forbidden(accountConnectionErrorMessage(err))
		}
		resp := h.accountsConnected(ctx, input.Body.WorkspaceID, []*models.SocialAccount{account})
		return &DevNullLoginOutput{Body: resp}, nil
	})
}

func devNullLoginErrorMessage(err error) string {
	message := strings.TrimSpace(err.Error())
	if message == "" {
		return "dev/null login failed"
	}
	// Adapter errors are already curated and secret-free.
	return message
}

type FediverseLoginInput struct {
	Body struct {
		WorkspaceID string `json:"workspace_id" doc:"Workspace ID"`
		InstanceURL string `json:"instance_url" doc:"Fediverse instance URL"`
		Username    string `json:"username" doc:"Instance username"`
		Password    string `json:"password" doc:"Instance password (exchanged once, never stored)"`
		Channel     string `json:"channel,omitempty" doc:"PeerTube channel to connect (required when the account owns several)"`
		Intent      string `json:"intent,omitempty" enum:"production,certification_test" doc:"Typed execution intent; certification_test requires an unscoped instance administrator"`
	}
}

type FediverseLoginOutput struct {
	Body FediverseLoginResponse
}

type FediverseLoginResponse struct {
	AccountConnectionResponse
	SelectionRequired bool                              `json:"selection_required,omitempty" doc:"True when the caller must complete channel selection"`
	ConnectionID      string                            `json:"connection_id,omitempty" doc:"Pending selection ID for the channel picker"`
	Options           []platform.AccountSelectionOption `json:"options,omitempty" doc:"Selectable channels when selection is required"`
}

// fediverseLogin connects a credential-based Fediverse account (PeerTube,
// Lemmy, PieFed) following the Bluesky app-password shape: the password is
// exchanged once for tokens and never stored.
func (h *OAuthHandler) fediverseLogin(ctx context.Context, provider string, body FediverseLoginInput) (*FediverseLoginOutput, error) {
	userID := middleware.GetUserID(ctx)
	intent, err := h.connectionIntent(ctx, body.Body.Intent)
	if err != nil {
		return nil, err
	}
	if err := h.ensureCanStartAccountConnection(ctx, body.Body.WorkspaceID, userID); err != nil {
		return nil, err
	}
	instanceURL, err := normalizeFediverseInstanceURL(body.Body.InstanceURL)
	if err != nil {
		return nil, huma.Error400BadRequest(err.Error())
	}
	if err := h.requireProviderConnection(ctx, provider, instanceURL, intent); err != nil {
		return nil, err
	}

	adapter, ok := platform.NewInstanceAdapter(provider, instanceURL)
	if !ok {
		return nil, huma.Error400BadRequest(fmt.Sprintf("%s does not support instance credentials", provider))
	}
	h.registerProvider(platform.AccountProviderKey(provider, instanceURL, ""), adapter)

	identity, tokenResp, profile, err := platform.VerifyLogin(ctx, provider, adapter, strings.TrimSpace(body.Body.Username), body.Body.Password)
	if err != nil {
		log.Printf("[FediverseLogin] Login failed: provider=%s instance=%s error=%v", provider, instanceURL, err)
		h.captureDestinationConnectionFailed(ctx, provider, "login_failed", body.Body.WorkspaceID)
		return nil, huma.Error500InternalServerError(provider + " login failed")
	}
	if err := h.requireProviderConnectionCompletion(ctx, provider, instanceURL, string(intent), userID); err != nil {
		return nil, err
	}

	if provider == "peertube" {
		return h.savePeerTubeLogin(ctx, userID, provider, body.Body.WorkspaceID, instanceURL, string(intent), adapter, tokenResp, strings.TrimSpace(body.Body.Channel))
	}

	account, err := h.accountSaver.SaveAccountFromInput(ctx, account_saver.SaveAccountInput{
		Actor:            workspaceActor(ctx, userID),
		UserID:           userID,
		WorkspaceID:      body.Body.WorkspaceID,
		Identity:         identity,
		AccountUsername:  textutil.FirstNonEmpty(profile.Username, body.Body.Username),
		AccountAvatarURL: profile.AvatarURL,
		Token:            tokenResp,
		CapabilityState:  profile.CapabilityState,
		Grant:            authorizationGrantInput(adapter),
	})
	if err != nil {
		log.Printf("[FediverseLogin] Failed to save account: %v", err)
		return nil, huma.Error403Forbidden(accountConnectionErrorMessage(err))
	}
	resp := h.accountsConnected(ctx, body.Body.WorkspaceID, []*models.SocialAccount{account})
	return &FediverseLoginOutput{Body: FediverseLoginResponse{AccountConnectionResponse: resp}}, nil
}

func (h *OAuthHandler) savePeerTubeLogin(
	ctx context.Context,
	userID, provider, workspaceID, instanceURL, executionIntent string,
	adapter platform.Adapter,
	tokenResp *platform.TokenResult,
	requestedChannel string,
) (*FediverseLoginOutput, error) {
	selector, ok := adapter.(platform.AccountSelectionAdapter)
	if !ok {
		return nil, huma.Error500InternalServerError("peertube channel selection is unavailable")
	}
	channels, err := selector.ListAccountSelections(ctx, tokenResp)
	if err != nil {
		return nil, huma.Error500InternalServerError("peertube channel listing failed")
	}
	if len(channels) == 0 {
		return nil, huma.Error400BadRequest("This PeerTube account has no channels. Create one there, then connect again.")
	}
	if requestedChannel != "" {
		return h.saveSelectedPeerTubeChannel(ctx, userID, provider, workspaceID, instanceURL, executionIntent, adapter, tokenResp, channels, requestedChannel)
	}
	if len(channels) == 1 {
		return h.saveSelectedPeerTubeChannel(ctx, userID, provider, workspaceID, instanceURL, executionIntent, adapter, tokenResp, channels, channels[0].ID)
	}
	if err := h.requireProviderConnectionCompletion(ctx, provider, instanceURL, executionIntent, userID); err != nil {
		return nil, err
	}
	pending, err := h.createPendingAccountSelection(ctx, userID, provider, workspaceID, instanceURL, executionIntent, tokenResp, channels)
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to save pending channel selection")
	}
	return &FediverseLoginOutput{Body: FediverseLoginResponse{SelectionRequired: true, ConnectionID: pending.ID, Options: channels}}, nil
}

func (h *OAuthHandler) saveSelectedPeerTubeChannel(
	ctx context.Context,
	userID, provider, workspaceID, instanceURL, executionIntent string,
	adapter platform.Adapter,
	tokenResp *platform.TokenResult,
	channels []platform.AccountSelectionOption,
	channelID string,
) (*FediverseLoginOutput, error) {
	selector, ok := adapter.(platform.AccountSelectionAdapter)
	if !ok {
		return nil, huma.Error500InternalServerError("peertube channel selection is unavailable")
	}
	identity, selected, err := platform.VerifySelection(ctx, provider, selector, tokenResp, channels, channelID)
	if err != nil {
		return nil, huma.Error400BadRequest(err.Error())
	}
	if err := h.requireProviderConnectionCompletion(ctx, provider, instanceURL, executionIntent, userID); err != nil {
		return nil, err
	}
	account, err := h.accountSaver.SaveAccountFromInput(ctx, account_saver.SaveAccountInput{
		Actor:            workspaceActor(ctx, userID),
		UserID:           userID,
		WorkspaceID:      workspaceID,
		Identity:         identity,
		AccountUsername:  selected.AccountUsername,
		AccountAvatarURL: selected.AccountAvatarURL,
		Token:            selected.Token,
		CapabilityState:  selected.CapabilityState,
		Grant:            authorizationGrantInput(adapter),
	})
	if err != nil {
		log.Printf("[FediverseLogin] Failed to save account: %v", err)
		return nil, huma.Error403Forbidden(accountConnectionErrorMessage(err))
	}
	resp := h.accountsConnected(ctx, workspaceID, []*models.SocialAccount{account})
	return &FediverseLoginOutput{Body: FediverseLoginResponse{AccountConnectionResponse: resp}}, nil
}

func (h *OAuthHandler) PeerTubeLogin(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "peertube-login",
		Method:      http.MethodPost,
		Path:        "/accounts/peertube/login",
		Summary:     "Connect a PeerTube account using instance credentials",
		Tags:        []string{tagAccounts},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403, 500},
	}, func(ctx context.Context, input *FediverseLoginInput) (*FediverseLoginOutput, error) {
		return h.fediverseLogin(ctx, "peertube", *input)
	})
}

func (h *OAuthHandler) LemmyLogin(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "lemmy-login",
		Method:      http.MethodPost,
		Path:        "/accounts/lemmy/login",
		Summary:     "Connect a Lemmy account using instance credentials",
		Tags:        []string{tagAccounts},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403, 500},
	}, func(ctx context.Context, input *FediverseLoginInput) (*FediverseLoginOutput, error) {
		return h.fediverseLogin(ctx, "lemmy", *input)
	})
}

func (h *OAuthHandler) PieFedLogin(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "piefed-login",
		Method:      http.MethodPost,
		Path:        "/accounts/piefed/login",
		Summary:     "Connect a PieFed account using instance credentials",
		Tags:        []string{tagAccounts},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403, 500},
	}, func(ctx context.Context, input *FediverseLoginInput) (*FediverseLoginOutput, error) {
		return h.fediverseLogin(ctx, "piefed", *input)
	})
}

type DiscordWebhookLoginInput struct {
	Body struct {
		WorkspaceID string `json:"workspace_id" doc:"Workspace ID"`
		WebhookURL  string `json:"webhook_url" doc:"Discord incoming webhook URL"`
		Intent      string `json:"intent,omitempty" enum:"production,certification_test" doc:"Typed execution intent; certification_test requires an unscoped instance administrator"`
	}
}

type DiscordWebhookLoginOutput struct {
	Body AccountConnectionResponse
}

func (h *OAuthHandler) DiscordWebhookLogin(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "discord-webhook-login",
		Method:      http.MethodPost,
		Path:        "/accounts/discord/webhook",
		Summary:     "Connect a Discord channel using an incoming webhook",
		Tags:        []string{tagAccounts},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403},
	}, func(ctx context.Context, input *DiscordWebhookLoginInput) (*DiscordWebhookLoginOutput, error) {
		userID := middleware.GetUserID(ctx)
		intent, err := h.connectionIntent(ctx, input.Body.Intent)
		if err != nil {
			return nil, err
		}
		if err := h.ensureCanStartAccountConnection(ctx, input.Body.WorkspaceID, userID); err != nil {
			return nil, err
		}
		webhookAdapter, _ := h.provider("discord:" + platform.ConnectionModeWebhook)
		adapter, ok := webhookAdapter.(*platform.DiscordAdapter)
		if !ok {
			legacyAdapter, _ := h.provider("discord")
			adapter, ok = legacyAdapter.(*platform.DiscordAdapter)
		}
		if !ok {
			return nil, huma.Error400BadRequest("Discord is not set up on this server. Ask your OpenPost admin.")
		}
		if err := h.requireProviderConnection(ctx, "discord", "", intent); err != nil {
			return nil, err
		}
		webhookURL := strings.TrimSpace(input.Body.WebhookURL)
		token := &platform.TokenResult{AccessToken: webhookURL, TokenType: "Webhook"}
		identity, profile, err := platform.VerifyProfile(ctx, "discord", adapter, token)
		if err != nil {
			h.captureDestinationConnectionFailed(ctx, "discord", "login_failed", input.Body.WorkspaceID)
			return nil, huma.Error400BadRequest(err.Error())
		}
		if err := h.requireProviderConnectionCompletion(
			ctx, "discord", "", string(intent), userID,
		); err != nil {
			return nil, err
		}
		account, err := h.accountSaver.SaveAccountFromInput(ctx, account_saver.SaveAccountInput{
			Actor:            workspaceActor(ctx, userID),
			UserID:           userID,
			WorkspaceID:      input.Body.WorkspaceID,
			Identity:         identity,
			AccountUsername:  textutil.FirstNonEmpty(profile.DisplayName, profile.Username),
			AccountAvatarURL: profile.AvatarURL,
			Token:            token,
			CapabilityState:  profile.CapabilityState,
			Grant:            authorizationGrantInput(adapter),
		})
		if err != nil {
			logAccountConnectionError("discord", "account_save_failed", err)
			return nil, huma.Error403Forbidden(accountConnectionErrorMessage(err))
		}
		resp := h.accountsConnected(ctx, input.Body.WorkspaceID, []*models.SocialAccount{account})
		return &DiscordWebhookLoginOutput{Body: resp}, nil
	})
}
