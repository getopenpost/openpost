package handlers

import (
	"context"
	"errors"
	"log"
	"net/http"
	"strconv"
	"strings"
	"sync"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

type AccessTokenSource interface {
	GetValidAccessToken(ctx context.Context, accountID string) (string, error)
}

type TelegramChatOptionSource interface {
	ConnectedChatOption(ctx context.Context, account models.SocialAccount) (*platform.DestinationOption, error)
}

type DestinationOptionsHandler struct {
	// ConnectionOptions lists options through an external publishing
	// connection, such as Zernio. Those accounts hold no provider OAuth token.
	ConnectionOptions func(context.Context, models.SocialAccount) (platform.DestinationOptionsProvider, error)

	db          *bun.DB
	auth        middleware.Authenticator
	providers   map[string]platform.Adapter
	providersMu sync.RWMutex
	tokenSource AccessTokenSource
	telegram    TelegramChatOptionSource
}

func (h *DestinationOptionsHandler) SetTelegramChatOptions(source TelegramChatOptionSource) {
	h.telegram = source
}

func (h *DestinationOptionsHandler) SetProvider(name string, adapter platform.Adapter) {
	h.providersMu.Lock()
	defer h.providersMu.Unlock()
	if h.providers == nil {
		h.providers = map[string]platform.Adapter{}
	}
	h.providers[name] = adapter
}

func NewDestinationOptionsHandler(db *bun.DB, auth middleware.Authenticator, providers map[string]platform.Adapter, tokenSource AccessTokenSource) *DestinationOptionsHandler {
	return &DestinationOptionsHandler{
		db:          db,
		auth:        auth,
		providers:   cloneProviderAdapters(providers),
		tokenSource: tokenSource,
	}
}

type DestinationOptionsInput struct {
	AccountID  string `path:"account_id" doc:"Connected social account ID"`
	RegionCode string `query:"region_code" default:"US" doc:"ISO 3166-1 alpha-2 region code"`
	Language   string `query:"language" default:"en" doc:"Language code for provider labels"`
}

type DestinationOptionsOutput struct {
	Body struct {
		Options map[string][]platform.DestinationOption `json:"options"`
	}
}

type PublishingOptionsInput struct {
	AccountID string `path:"account_id" doc:"Connected social account ID"`
	Source    string `path:"source" doc:"Publishing option source"`
	Search    string `query:"search" doc:"Case-insensitive label search. For instagram_professional_accounts, enter one exact professional username with or without @."`
	Locale    string `query:"locale" default:"en" doc:"BCP 47 locale"`
	Region    string `query:"region" default:"US" doc:"ISO 3166-1 alpha-2 region"`
	Cursor    string `query:"cursor" doc:"Opaque pagination cursor"`
	Context   string `query:"context" doc:"Optional output profile or setting context"`
	Limit     int    `query:"limit" default:"25" minimum:"1" maximum:"100" doc:"Page size"`
}

type PublishingOptionsOutput struct {
	Body struct {
		Options    []platform.DestinationOption `json:"options"`
		NextCursor string                       `json:"next_cursor,omitempty"`
	}
}

func (h *DestinationOptionsHandler) RegisterRoutes(api huma.API) {
	h.registerPublishingOptions(api)
	h.registerMentionLookup(api)
	huma.Register(api, huma.Operation{
		OperationID: "get-account-destination-options",
		Method:      http.MethodGet,
		Path:        "/accounts/{account_id}/destination-options",
		Summary:     "List account-specific publishing options",
		Tags:        []string{tagAccounts},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403, 404, 502},
	}, func(ctx context.Context, input *DestinationOptionsInput) (*DestinationOptionsOutput, error) {
		var account models.SocialAccount
		if err := h.db.NewSelect().
			Model(&account).
			Where("id = ? AND is_active = ?", input.AccountID, true).
			Scan(ctx); err != nil {
			return nil, huma.Error404NotFound("connected account not found")
		}
		if err := requireWorkspaceLevel(ctx, h.db, account.WorkspaceID, middleware.GetUserID(ctx), workspaceaccess.LevelRead); err != nil {
			return nil, err
		}

		if account.Platform == "telegram" {
			options, err := h.connectedTelegramChatOptions(ctx, account)
			if err != nil {
				return nil, err
			}
			output := &DestinationOptionsOutput{}
			output.Body.Options = map[string][]platform.DestinationOption{"telegram_chats": options}
			return output, nil
		}
		if account.PublishingConnectionID != "" {
			return h.connectionDestinationOptions(ctx, account, input)
		}

		adapter := h.adapterForDestinationAccount(account)
		if adapter == nil {
			return nil, huma.Error400BadRequest("This network is not set up on this server. Ask your OpenPost admin.")
		}
		optionProvider, ok := adapter.(platform.DestinationOptionsProvider)
		if !ok {
			return nil, huma.Error400BadRequest("This account has no options to choose from here.")
		}
		if h.tokenSource == nil {
			return nil, huma.Error502BadGateway("OpenPost could not sign in to this account. Try again in a moment.")
		}
		accessToken, err := h.tokenSource.GetValidAccessToken(ctx, account.ID)
		if err != nil {
			return nil, huma.Error502BadGateway("OpenPost could not sign in to this account. Reconnect it, then try again.")
		}
		options, err := optionProvider.ListDestinationOptions(ctx, accessToken, platform.DestinationOptionsInput{
			RegionCode: input.RegionCode,
			Language:   input.Language,
		})
		if err != nil {
			return nil, huma.Error502BadGateway("The network did not send its options. Try again in a moment.")
		}

		output := &DestinationOptionsOutput{}
		output.Body.Options = options
		return output, nil
	})
}

func (h *DestinationOptionsHandler) registerPublishingOptions(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "search-account-publishing-options",
		Method:      http.MethodGet,
		Path:        "/accounts/{account_id}/publishing-options/{source}",
		Summary:     "Search one account-specific publishing option collection",
		Tags:        []string{tagAccounts},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403, 404, 429, 502},
	}, h.searchAccountPublishingOptions)
}

func (h *DestinationOptionsHandler) searchAccountPublishingOptions(ctx context.Context, input *PublishingOptionsInput) (*PublishingOptionsOutput, error) {
	account, err := h.loadDestinationAccount(ctx, input.AccountID)
	if err != nil {
		return nil, err
	}
	optionContext := map[string]string{"value": input.Context}
	if input.Source == platform.InstagramProfessionalAccounts {
		if err := requireExternalAccountGrants(ctx, h.db, account.WorkspaceID, []string{account.ID}); err != nil {
			return nil, err
		}
		if !canDiscoverInstagramAccounts(account) {
			return nil, huma.Error403Forbidden("Instagram account lookup requires Facebook or Unified Login with Instagram insights access")
		}
		if strings.TrimSpace(input.Search) == "" {
			return &PublishingOptionsOutput{}, nil
		}
		optionContext["instagram_user_id"] = account.AccountID
	}
	return h.searchPublishingOptions(ctx, account, input, optionContext)
}

func (h *DestinationOptionsHandler) searchPublishingOptions(ctx context.Context, account models.SocialAccount, input *PublishingOptionsInput, optionContext map[string]string) (*PublishingOptionsOutput, error) {
	if account.Platform == "telegram" {
		return h.telegramPublishingOptions(ctx, account, input)
	}
	if account.PublishingConnectionID != "" {
		return h.connectionPublishingOptions(ctx, account, input)
	}
	adapter := h.adapterForDestinationAccount(account)
	if adapter == nil {
		return nil, huma.Error400BadRequest("This network is not set up on this server. Ask your OpenPost admin.")
	}
	if input.Source == "threads_locations" && strings.TrimSpace(input.Search) == "" {
		return &PublishingOptionsOutput{}, nil
	}
	if requiredScope := publishingOptionsRequiredScope(account.Platform, input.Source); requiredScope != "" && !accountHasGrantedScope(account, requiredScope) {
		return nil, huma.Error403Forbidden("Reconnect this Threads account and allow locations to search for places.")
	}
	if h.tokenSource == nil {
		return nil, huma.Error502BadGateway("OpenPost could not sign in to this account. Try again in a moment.")
	}
	accessToken, err := h.tokenSource.GetValidAccessToken(ctx, account.ID)
	if err != nil {
		return nil, huma.Error502BadGateway("OpenPost could not sign in to this account. Reconnect it, then try again.")
	}
	limit := publishingOptionsPageLimit(input.Limit)

	var page platform.PublishingOptionsPage
	if searchProvider, ok := adapter.(platform.PublishingOptionsProvider); ok {
		page, err = searchProvider.SearchPublishingOptions(ctx, accessToken, platform.PublishingOptionsInput{
			Source:     input.Source,
			Search:     input.Search,
			Locale:     input.Locale,
			RegionCode: input.Region,
			Cursor:     input.Cursor,
			Context:    optionContext,
			Limit:      limit,
		})
	} else if broadProvider, ok := adapter.(platform.DestinationOptionsProvider); ok {
		var groups map[string][]platform.DestinationOption
		groups, err = broadProvider.ListDestinationOptions(ctx, accessToken, platform.DestinationOptionsInput{
			RegionCode: input.Region,
			Language:   localeLanguage(input.Locale),
		})
		if err == nil {
			page = paginatePublishingOptions(groups[input.Source], input.Search, input.Cursor, limit)
		}
	} else {
		return nil, huma.Error400BadRequest("This account has no options to choose from here.")
	}
	if err != nil {
		return nil, publishingOptionsError(account, input.Source, err)
	}
	output := &PublishingOptionsOutput{}
	output.Body.Options = page.Options
	output.Body.NextCursor = page.NextCursor
	return output, nil
}

func publishingOptionsError(account models.SocialAccount, source string, err error) error {
	var upstream *platform.HTTPError
	if source == platform.InstagramProfessionalAccounts && errors.As(err, &upstream) {
		switch upstream.StatusCode {
		case http.StatusUnauthorized, http.StatusForbidden:
			return huma.Error403Forbidden("Instagram has not granted account lookup access")
		case http.StatusTooManyRequests:
			return huma.Error429TooManyRequests("Instagram account lookup is temporarily rate limited. Try again later")
		}
	}
	log.Printf("failed to load provider publishing options account=%s provider=%s source=%s: %v", account.ID, account.Platform, source, err)
	return huma.Error502BadGateway("The network did not send its options. Try again in a moment.")
}

func (h *DestinationOptionsHandler) telegramPublishingOptions(ctx context.Context, account models.SocialAccount, input *PublishingOptionsInput) (*PublishingOptionsOutput, error) {
	if input.Source != "telegram_chats" {
		return nil, huma.Error400BadRequest("unknown Telegram publishing option source")
	}
	options, err := h.connectedTelegramChatOptions(ctx, account)
	if err != nil {
		return nil, err
	}
	limit := publishingOptionsPageLimit(input.Limit)
	page := paginatePublishingOptions(options, input.Search, input.Cursor, limit)
	output := &PublishingOptionsOutput{}
	output.Body.Options = page.Options
	output.Body.NextCursor = page.NextCursor
	return output, nil
}

func (h *DestinationOptionsHandler) connectionDestinationOptions(ctx context.Context, account models.SocialAccount, input *DestinationOptionsInput) (*DestinationOptionsOutput, error) {
	if h.ConnectionOptions == nil {
		return nil, huma.Error400BadRequest("This account has no options to choose from here.")
	}
	provider, err := h.ConnectionOptions(ctx, account)
	if err != nil {
		return nil, huma.Error502BadGateway("OpenPost could not sign in to this account. Reconnect it, then try again.")
	}
	options, err := provider.ListDestinationOptions(ctx, "", platform.DestinationOptionsInput{
		RegionCode: input.RegionCode,
		Language:   input.Language,
	})
	if err != nil {
		log.Printf("failed to load connection destination options account=%s provider=%s: %v", account.ID, account.Platform, err)
		return nil, huma.Error502BadGateway("The network did not send its options. Try again in a moment.")
	}
	output := &DestinationOptionsOutput{}
	output.Body.Options = options
	return output, nil
}

func (h *DestinationOptionsHandler) connectionPublishingOptions(ctx context.Context, account models.SocialAccount, input *PublishingOptionsInput) (*PublishingOptionsOutput, error) {
	if h.ConnectionOptions == nil {
		return nil, huma.Error400BadRequest("This account has no options to choose from here.")
	}
	provider, err := h.ConnectionOptions(ctx, account)
	if err != nil {
		return nil, huma.Error502BadGateway("OpenPost could not sign in to this account. Reconnect it, then try again.")
	}
	groups, err := provider.ListDestinationOptions(ctx, "", platform.DestinationOptionsInput{RegionCode: input.Region, Language: localeLanguage(input.Locale)})
	if err != nil {
		log.Printf("failed to load connection publishing options account=%s provider=%s source=%s: %v", account.ID, account.Platform, input.Source, err)
		return nil, huma.Error502BadGateway("The network did not send its options. Try again in a moment.")
	}
	page := paginatePublishingOptions(groups[input.Source], input.Search, input.Cursor, publishingOptionsPageLimit(input.Limit))
	output := &PublishingOptionsOutput{}
	output.Body.Options = page.Options
	output.Body.NextCursor = page.NextCursor
	return output, nil
}

func publishingOptionsPageLimit(limit int) int {
	if limit <= 0 || limit > 100 {
		return 25
	}
	return limit
}

func (h *DestinationOptionsHandler) connectedTelegramChatOptions(ctx context.Context, account models.SocialAccount) ([]platform.DestinationOption, error) {
	if h.telegram == nil {
		return nil, huma.Error502BadGateway("Telegram publishing options are unavailable")
	}
	option, err := h.telegram.ConnectedChatOption(ctx, account)
	if err != nil {
		log.Printf("failed to load Telegram publishing options account=%s: %v", account.ID, err)
		return nil, huma.Error502BadGateway("failed to load Telegram publishing options")
	}
	if option == nil {
		return []platform.DestinationOption{}, nil
	}
	return []platform.DestinationOption{*option}, nil
}

func publishingOptionsRequiredScope(provider, source string) string {
	if provider == "threads" && source == "threads_locations" {
		return "threads_location_tagging"
	}
	return ""
}

func accountHasGrantedScope(account models.SocialAccount, required string) bool {
	for _, granted := range strings.Fields(account.GrantedScopes) {
		if granted == required {
			return true
		}
	}
	return false
}

func (h *DestinationOptionsHandler) loadDestinationAccount(ctx context.Context, accountID string) (models.SocialAccount, error) {
	var account models.SocialAccount
	if err := h.db.NewSelect().
		Model(&account).
		Where("id = ? AND is_active = ?", accountID, true).
		Scan(ctx); err != nil {
		return models.SocialAccount{}, huma.Error404NotFound("connected account not found")
	}
	if err := requireWorkspaceLevel(ctx, h.db, account.WorkspaceID, middleware.GetUserID(ctx), workspaceaccess.LevelRead); err != nil {
		return models.SocialAccount{}, err
	}
	return account, nil
}

func (h *DestinationOptionsHandler) adapterForDestinationAccount(account models.SocialAccount) platform.Adapter {
	if account.PublishingConnectionID != "" {
		return nil
	}
	key := platform.AccountProviderKey(account.Platform, account.InstanceURL, account.CapabilityState)
	h.providersMu.RLock()
	defer h.providersMu.RUnlock()
	return h.providers[key]
}

func paginatePublishingOptions(options []platform.DestinationOption, search, cursor string, limit int) platform.PublishingOptionsPage {
	filtered := make([]platform.DestinationOption, 0, len(options))
	query := strings.ToLower(strings.TrimSpace(search))
	for _, option := range options {
		if query == "" || strings.Contains(strings.ToLower(option.Label), query) {
			filtered = append(filtered, option)
		}
	}
	offset, _ := strconv.Atoi(cursor)
	if offset < 0 || offset > len(filtered) {
		offset = 0
	}
	end := min(offset+limit, len(filtered))
	page := platform.PublishingOptionsPage{Options: filtered[offset:end]}
	if end < len(filtered) {
		page.NextCursor = strconv.Itoa(end)
	}
	return page
}

func localeLanguage(locale string) string {
	locale = strings.TrimSpace(locale)
	if index := strings.IndexAny(locale, "-_"); index >= 0 {
		return locale[:index]
	}
	return locale
}
