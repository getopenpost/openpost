package handlers

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/engagement"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

type ExternalCommentsHandler struct {
	db         *bun.DB
	auth       middleware.Authenticator
	engagement *engagement.Service
}

func NewExternalCommentsHandler(db *bun.DB, auth middleware.Authenticator, engagementService *engagement.Service) *ExternalCommentsHandler {
	return &ExternalCommentsHandler{
		db:         db,
		auth:       auth,
		engagement: engagementService,
	}
}

type ExternalCommentSettingResponse struct {
	SocialAccountID      string     `json:"social_account_id" doc:"Social account ID"`
	Supported            bool       `json:"supported" doc:"Whether external post comment collection is supported for this account"`
	DefaultEnabledForNew bool       `json:"default_enabled_for_new" doc:"Whether newly connected accounts default external comment collection on"`
	Reason               string     `json:"reason,omitempty" doc:"Stable reason code when external comment collection is unsupported"`
	StoredExists         bool       `json:"stored_exists" doc:"Whether an explicit external comment preference has been stored for this account"`
	Enabled              bool       `json:"enabled" doc:"Stored opt-in choice for external post comments"`
	EnabledAt            *time.Time `json:"enabled_at,omitempty" doc:"UTC timestamp when external comment collection was last enabled"`
	EffectiveEnabled     bool       `json:"effective_enabled" doc:"Effective external comment collection state"`
}

type ReadExternalCommentSettingsInput struct {
	WorkspaceID string `query:"workspace_id" required:"true" doc:"Workspace ID"`
	AccountIDs  string `query:"account_ids" required:"true" doc:"Comma-separated account IDs"`
}

type ReadExternalCommentSettingsOutput struct {
	Body struct {
		Settings []ExternalCommentSettingResponse `json:"settings" doc:"External comment settings for the requested accounts"`
	}
}

type SetAccountExternalCommentsInput struct {
	AccountID string `path:"account_id" doc:"Social account ID"`
	Body      struct {
		Enabled bool `json:"enabled" doc:"Whether to collect comments on posts published outside OpenPost"`
	}
}

type SetAccountExternalCommentsOutput struct {
	Body struct {
		Setting ExternalCommentSettingResponse `json:"setting" doc:"Updated external comment setting"`
	}
}

func (h *ExternalCommentsHandler) RegisterRoutes(api huma.API) {
	auth := huma.Middlewares{middleware.AuthMiddleware(api, h.auth)}

	huma.Register(api, huma.Operation{
		OperationID: "read-external-comment-settings",
		Method:      http.MethodGet,
		Path:        "/external-comment-settings",
		Summary:     "Read external post comment settings for selected accounts",
		Tags:        []string{tagAccounts},
		Middlewares: auth,
		Errors:      []int{400, 403, 500, 503},
	}, h.readExternalCommentSettings)

	huma.Register(api, huma.Operation{
		OperationID: "set-account-external-comments",
		Method:      http.MethodPut,
		Path:        "/accounts/{account_id}/external-comments",
		Summary:     "Enable or disable external post comment collection for an account",
		Tags:        []string{tagAccounts},
		Middlewares: auth,
		Errors:      []int{400, 403, 404, 500, 503},
	}, h.setAccountExternalComments)
}

const (
	maxExternalCommentSettingAccountIDs    = 100
	maxExternalCommentSettingAccountIDsRaw = 16 * 1024
)

func (h *ExternalCommentsHandler) readExternalCommentSettings(ctx context.Context, input *ReadExternalCommentSettingsInput) (*ReadExternalCommentSettingsOutput, error) {
	workspaceID := strings.TrimSpace(input.WorkspaceID)
	if workspaceID == "" {
		return nil, huma.Error400BadRequest("workspace_id is required")
	}
	accountIDs, ok := parseCommaSeparatedIDs(input.AccountIDs, maxExternalCommentSettingAccountIDs)
	if !ok {
		return nil, huma.Error400BadRequest("At most 100 account_ids may be requested at once.")
	}
	if len(accountIDs) == 0 {
		return nil, huma.Error400BadRequest("Select at least one social account.")
	}
	if h.db == nil {
		return nil, huma.Error503ServiceUnavailable("engagement service is unavailable")
	}
	if err := requireWorkspaceLevel(ctx, h.db, workspaceID, middleware.GetUserID(ctx), workspaceaccess.LevelRead); err != nil {
		return nil, err
	}
	if h.engagement == nil {
		return nil, huma.Error503ServiceUnavailable("engagement service is unavailable")
	}
	accountIDs, err := filterGrantedExternalAccountIDs(ctx, h.db, workspaceID, accountIDs)
	if err != nil {
		return nil, err
	}
	if len(accountIDs) == 0 {
		out := &ReadExternalCommentSettingsOutput{}
		out.Body.Settings = []ExternalCommentSettingResponse{}
		return out, nil
	}

	requestedActiveIDs, err := h.filterActiveAccountIDs(ctx, workspaceID, accountIDs)
	if err != nil {
		return nil, err
	}
	if len(requestedActiveIDs) == 0 {
		out := &ReadExternalCommentSettingsOutput{}
		out.Body.Settings = []ExternalCommentSettingResponse{}
		return out, nil
	}

	states, err := h.engagement.GetExternalCommentSettings(ctx, workspaceID, requestedActiveIDs)
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to read external comment settings")
	}

	settings := make([]ExternalCommentSettingResponse, 0, len(requestedActiveIDs))
	for _, id := range requestedActiveIDs {
		state, ok := states[id]
		if !ok {
			continue
		}
		settings = append(settings, toExternalCommentSettingResponse(state))
	}

	out := &ReadExternalCommentSettingsOutput{}
	out.Body.Settings = settings
	return out, nil
}

func filterGrantedExternalAccountIDs(ctx context.Context, db *bun.DB, workspaceID string, accountIDs []string) ([]string, error) {
	granted, err := grantedExternalAccountIDs(ctx, db, workspaceID, accountIDs)
	if err != nil {
		return nil, err
	}
	if granted == nil {
		return accountIDs, nil
	}
	filtered := make([]string, 0, len(accountIDs))
	for _, id := range accountIDs {
		if _, allowed := granted[id]; allowed {
			filtered = append(filtered, id)
		}
	}
	return filtered, nil
}

func (h *ExternalCommentsHandler) filterActiveAccountIDs(ctx context.Context, workspaceID string, accountIDs []string) ([]string, error) {
	var activeIDs []string
	if err := h.db.NewSelect().
		Model((*models.SocialAccount)(nil)).
		Column("id").
		Where("workspace_id = ? AND is_active = ? AND id IN (?)", workspaceID, true, bun.List(accountIDs)).
		Scan(ctx, &activeIDs); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, huma.Error500InternalServerError("failed to read external comment settings")
	}
	if len(activeIDs) == 0 {
		return nil, nil
	}
	activeSet := make(map[string]struct{}, len(activeIDs))
	for _, id := range activeIDs {
		activeSet[id] = struct{}{}
	}
	requestedActiveIDs := make([]string, 0, len(activeIDs))
	for _, id := range accountIDs {
		if _, ok := activeSet[id]; ok {
			requestedActiveIDs = append(requestedActiveIDs, id)
		}
	}
	return requestedActiveIDs, nil
}

func (h *ExternalCommentsHandler) setAccountExternalComments(ctx context.Context, input *SetAccountExternalCommentsInput) (*SetAccountExternalCommentsOutput, error) {
	accountID := strings.TrimSpace(input.AccountID)
	if accountID == "" {
		return nil, huma.Error400BadRequest("account_id is required")
	}
	if h.db == nil {
		return nil, huma.Error503ServiceUnavailable("engagement service is unavailable")
	}

	var account models.SocialAccount
	err := h.db.NewSelect().Model(&account).
		Where("id = ?", accountID).
		Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, huma.Error404NotFound("account not found")
	}
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to load social account")
	}

	userID := middleware.GetUserID(ctx)
	if err := requireWorkspaceLevel(ctx, h.db, account.WorkspaceID, userID, workspaceaccess.LevelEdit); err != nil {
		var problem *ErrorModel
		if errors.As(err, &problem) && problem.Code == problemWorkspaceAccessDenied {
			return nil, huma.Error404NotFound("account not found")
		}
		return nil, err
	}
	if err := requireExternalAccountGrants(ctx, h.db, account.WorkspaceID, []string{account.ID}); err != nil {
		return nil, err
	}
	if !account.IsActive {
		return nil, huma.Error404NotFound("account not found")
	}
	if h.engagement == nil {
		return nil, huma.Error503ServiceUnavailable("engagement service is unavailable")
	}

	state, err := h.engagement.SetExternalCommentSetting(ctx, account.WorkspaceID, account.ID, userID, input.Body.Enabled)
	if err != nil {
		switch {
		case errors.Is(err, engagement.ErrExternalCommentsUnsupported):
			return nil, huma.Error400BadRequest("External post comments are not supported for this account.")
		case errors.Is(err, engagement.ErrNotFound):
			return nil, huma.Error404NotFound("account not found")
		default:
			return nil, huma.Error500InternalServerError("failed to save external comment setting")
		}
	}

	out := &SetAccountExternalCommentsOutput{}
	out.Body.Setting = toExternalCommentSettingResponse(state)
	return out, nil
}

func toExternalCommentSettingResponse(state engagement.ExternalCommentSettingState) ExternalCommentSettingResponse {
	var enabledAt *time.Time
	if !state.EnabledAt.IsZero() {
		ts := state.EnabledAt.UTC()
		enabledAt = &ts
	}
	return ExternalCommentSettingResponse{
		SocialAccountID:      state.SocialAccountID,
		Supported:            state.Support.Supported,
		DefaultEnabledForNew: state.Support.DefaultEnabledForNew,
		Reason:               state.Support.Reason,
		StoredExists:         state.StoredExists,
		Enabled:              state.Enabled,
		EnabledAt:            enabledAt,
		EffectiveEnabled:     state.EffectiveEnabled,
	}
}

func parseCommaSeparatedIDs(raw string, maxIDs int) ([]string, bool) {
	if len(raw) > maxExternalCommentSettingAccountIDsRaw {
		return nil, false
	}
	seen := make(map[string]struct{})
	ids := make([]string, 0)
	maxParts := maxIDs * 4
	parts := 0
	for rest := raw; ; {
		parts++
		if parts > maxParts {
			return nil, false
		}
		part, after, found := strings.Cut(rest, ",")
		if id := strings.TrimSpace(part); id != "" {
			if _, ok := seen[id]; !ok {
				if len(ids) >= maxIDs {
					return nil, false
				}
				seen[id] = struct{}{}
				ids = append(ids, id)
			}
		}
		if !found {
			break
		}
		rest = after
	}
	return ids, true
}
