package handlers

import (
	"context"
	"net/http"
	"strings"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/account_saver"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/publishingconnections"
)

type slackChannelProvider interface {
	platform.Adapter
	Channel(context.Context, string, string) (*platform.UserProfile, error)
}

type SlackChannelInput struct {
	Body struct {
		WorkspaceID string `json:"workspace_id" minLength:"1"`
		ChannelID   string `json:"channel_id" minLength:"1" maxLength:"32"`
		BotToken    string `json:"bot_token" minLength:"1" maxLength:"4096" writeOnly:"true"`
	}
}

type SlackChannelOutput struct{ Body AccountConnectionResponse }

func (h *OAuthHandler) RegisterSlack(api huma.API) {
	api = credentialAPI{api}
	huma.Register(api, huma.Operation{
		OperationID: "connect-slack-channel", Method: http.MethodPost, Path: "/accounts/slack/channel",
		Tags: []string{tagAccounts}, Summary: "Connect one Slack channel using a bot token", Description: adminConnectionAccess,
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)}, MaxBodyBytes: 16384, Errors: []int{400, 403, 409, 503},
	}, h.connectSlack)
}

func (h *OAuthHandler) connectSlack(ctx context.Context, input *SlackChannelInput) (*SlackChannelOutput, error) {
	user := middleware.GetUserID(ctx)
	actor := workspaceActor(ctx, user)
	workspace := input.Body.WorkspaceID
	if publishingconnections.AuthorizeManagement(ctx, h.db, actor, workspace) != nil {
		return nil, huma.Error403Forbidden("Slack setup requires an instance administrator with workspace admin access.")
	}
	adapter, _ := h.provider("slack")
	slack, ok := adapter.(slackChannelProvider)
	if !ok {
		return nil, huma.Error503ServiceUnavailable("Slack is unavailable.")
	}
	if err := h.requireProviderConnection(ctx, "slack", "", providerreadiness.ExecutionIntentProduction); err != nil {
		return nil, err
	}
	token := strings.TrimSpace(input.Body.BotToken)
	channel, err := slack.Channel(ctx, token, strings.TrimSpace(input.Body.ChannelID))
	if err != nil {
		return nil, huma.Error400BadRequest("Check the bot token, channel ID and bot membership.")
	}
	if publishingconnections.AuthorizeManagement(ctx, h.db, actor, workspace) != nil {
		return nil, huma.Error403Forbidden("Slack setup is no longer allowed.")
	}
	if err := h.requireProviderConnectionCompletion(ctx, "slack", "", string(providerreadiness.ExecutionIntentProduction), user); err != nil {
		return nil, err
	}
	saved, err := h.accountSaver.SaveAccountFromInput(ctx, account_saver.SaveAccountInput{
		Actor: actor, UserID: user, WorkspaceID: workspace, PlatformName: "slack", AccountID: channel.ID, AccountUsername: channel.Username,
		Token: &platform.TokenResult{AccessToken: token, TokenType: "Bearer"}, CapabilityState: channel.CapabilityState,
		Grant: authorizationGrantInput(slack, channel.ID),
	})
	if err != nil {
		return nil, huma.Error403Forbidden(accountConnectionErrorMessage(err))
	}
	return &SlackChannelOutput{Body: h.normalizedAccountConnectionResponse(workspace, []*models.SocialAccount{saved}, saved.ClaimedFirst)}, nil
}
