package handlers

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/providerpolicy"
	"github.com/openpost/backend/internal/services/workspaceaccess"
)

type MentionLookupInput struct {
	AccountID string `path:"account_id" doc:"Connected destination account"`
	Query     string `query:"query" maxLength:"100" doc:"Use 2 to 100 characters, or an exact LinkedIn company vanity name. For Discord bots, omit the query to list roles and broadcast mentions."`
}
type MentionLookupOutput struct {
	Body struct {
		Candidates []platform.MentionCandidate `json:"candidates"`
		Mode       string                      `json:"mode" enum:"accounts,exact_company"`
	}
}

func (h *DestinationOptionsHandler) registerMentionLookup(api huma.API) {
	huma.Register(api, huma.Operation{OperationID: "lookup-account-mentions", Method: http.MethodGet, Path: "/accounts/{account_id}/mentions", Summary: "Find native mention targets for one destination", Tags: []string{tagAccounts}, Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)}, Errors: []int{400, 403, 404, 429, 502}}, func(ctx context.Context, input *MentionLookupInput) (*MentionLookupOutput, error) {
		return h.lookupAccountMentions(ctx, input, middleware.GetUserID(ctx))
	})
}
func (h *DestinationOptionsHandler) lookupAccountMentions(ctx context.Context, input *MentionLookupInput, userID string) (*MentionLookupOutput, error) {
	input.Query = strings.TrimSpace(input.Query)
	var account models.SocialAccount
	if err := h.db.NewSelect().Model(&account).Where("id = ? AND is_active = ?", input.AccountID, true).Scan(ctx); err != nil {
		return nil, huma.Error404NotFound("connected account not found")
	}
	if err := h.authorizeMentionLookupAccount(ctx, account, userID); err != nil {
		return nil, err
	}
	if !validAccountMentionQuery(account, input.Query) {
		return nil, huma.Error400BadRequest("Type 2 to 100 characters to search for a mention.")
	}
	adapter, ok := h.providers.ForAccount(ctx, h.db, account).(platform.MentionLookupAdapter)
	if !ok {
		return nil, huma.Error400BadRequest("This destination does not support account mention lookup")
	}
	if h.tokenSource == nil {
		return nil, huma.Error502BadGateway("Mention lookup is unavailable")
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	token, err := h.tokenSource.GetValidAccessToken(ctx, account.ID)
	if err != nil {
		return nil, huma.Error403Forbidden("Reconnect this account to search mentions")
	}
	candidates, err := adapter.LookupMentions(ctx, token, input.Query)
	if err != nil {
		var upstream *platform.HTTPError
		if errors.As(err, &upstream) {
			if upstream.StatusCode == 401 || upstream.StatusCode == 403 {
				return nil, huma.Error403Forbidden("The provider has not granted mention lookup access for this account")
			}
			if upstream.StatusCode == 429 {
				return nil, huma.Error429TooManyRequests("Mention search is temporarily rate limited. Try again later")
			}
		}
		return nil, huma.Error502BadGateway("Could not search mentions. Try again")
	}
	output := &MentionLookupOutput{}
	output.Body.Mode = "accounts"
	if account.Platform == "linkedin" {
		output.Body.Mode = "exact_company"
	}
	output.Body.Candidates = candidates
	if candidates == nil {
		output.Body.Candidates = []platform.MentionCandidate{}
	}
	return output, nil
}

func validAccountMentionQuery(account models.SocialAccount, query string) bool {
	length := utf8.RuneCountInString(query)
	discordBot := account.Platform == "discord" && providerpolicy.AccountKind(account) == platform.ConnectionModeBot
	return length <= 100 && (length >= 2 || discordBot)
}

func (h *DestinationOptionsHandler) authorizeMentionLookupAccount(ctx context.Context, account models.SocialAccount, userID string) error {
	if err := requireWorkspaceLevel(ctx, h.db, account.WorkspaceID, userID, workspaceaccess.LevelRead); err != nil {
		return err
	}
	return requireExternalAccountGrants(ctx, h.db, account.WorkspaceID, []string{account.ID})
}
