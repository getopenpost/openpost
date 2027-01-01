package handlers

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/google/uuid"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/secondfactor"
	"github.com/openpost/backend/internal/services/accountprovisioning"
	"github.com/openpost/backend/internal/services/auth"
	"github.com/openpost/backend/internal/services/billing"
	"github.com/openpost/backend/internal/services/ratelimit"
	"github.com/openpost/backend/internal/services/sessions"
	"github.com/openpost/backend/internal/textsearch"
	"github.com/uptrace/bun"
)

const (
	instanceAdminTrendDays     = 30
	instanceImpersonationTTL   = 5 * time.Minute
	instanceImpersonationBytes = 32
)

type InstanceAdminHandler struct {
	ownerID       string
	db            *bun.DB
	authenticator middleware.Authenticator
	authService   *auth.Service
	sessions      *sessions.Service
	frontendURL   string
	now           func() time.Time
	limiter       *ratelimit.Limiter
}

type InstanceOverviewResponse struct {
	TotalUsers            int                   `json:"total_users" doc:"Total registered users"`
	NewUsersLast30Days    int                   `json:"new_users_last_30_days" doc:"Users registered during the current 30-day window"`
	TotalWorkspaces       int                   `json:"total_workspaces" doc:"Total workspaces"`
	PublishedLast30Days   int                   `json:"published_last_30_days" doc:"Publications with at least one published rendition during the current 30-day window"`
	UserRegistrationTrend []InstanceDailyMetric `json:"user_registration_trend" doc:"Daily UTC user registrations for the last 30 days"`
	PublicationTrend      []InstanceDailyMetric `json:"publication_trend" doc:"Daily UTC publications with at least one published rendition for the last 30 days"`
}

type InstanceDailyMetric struct {
	Date  string `json:"date" doc:"UTC calendar date" format:"date"`
	Value int    `json:"value" doc:"Count for this date"`
}

type GetInstanceOverviewOutput struct {
	Body InstanceOverviewResponse
}

type ListInstanceUsersInput struct {
	Page      int    `query:"page" default:"1" minimum:"1" doc:"One-based page number"`
	PerPage   int    `query:"per_page" default:"25" minimum:"1" maximum:"100" doc:"Users per page"`
	Search    string `query:"search" maxLength:"200" doc:"Case-insensitive email or display-name search"`
	Sort      string `query:"sort" default:"created_at" enum:"created_at,email,display_name,last_active_at,workspace_count,publication_count" doc:"Directory sort field"`
	Direction string `query:"direction" default:"desc" enum:"asc,desc" doc:"Directory sort direction"`
}

type InstanceUserResponse struct {
	ID                 string   `json:"id" doc:"User ID"`
	Email              string   `json:"email" doc:"User email address"`
	DisplayName        string   `json:"display_name" doc:"User display name"`
	AvatarURL          string   `json:"avatar_url" doc:"Profile avatar URL"`
	IsAdmin            bool     `json:"is_admin" doc:"Whether the user is an instance administrator"`
	PlanIDs            []string `json:"plan_ids" doc:"Active or trialing organization plan IDs available to the user"`
	OrganizationCount  int      `json:"organization_count" doc:"Number of organizations the user belongs to"`
	WorkspaceCount     int      `json:"workspace_count" doc:"Number of workspaces the user can access"`
	SocialAccountCount int      `json:"social_account_count" doc:"Number of social accounts available through the user's workspaces"`
	PublicationCount   int      `json:"publication_count" doc:"Number of publications created by the user"`
	LastActiveAt       string   `json:"last_active_at" doc:"Most recent tracked browser session activity time"`
	CreatedAt          string   `json:"created_at" doc:"Account creation time"`
}

type InstanceUserPage struct {
	Users      []InstanceUserResponse `json:"users"`
	Total      int                    `json:"total" doc:"Total registered users"`
	Page       int                    `json:"page" doc:"Current one-based page"`
	PerPage    int                    `json:"per_page" doc:"Users per page"`
	TotalPages int                    `json:"total_pages" doc:"Total number of pages"`
}

type ListInstanceUsersOutput struct {
	Body InstanceUserPage
}

type instanceUserRow struct {
	ID                 string    `bun:"id"`
	Email              string    `bun:"email"`
	DisplayName        string    `bun:"display_name"`
	AvatarURL          string    `bun:"avatar_url"`
	IsAdmin            bool      `bun:"is_admin"`
	OrganizationCount  int       `bun:"organization_count"`
	WorkspaceCount     int       `bun:"workspace_count"`
	SocialAccountCount int       `bun:"social_account_count"`
	PublicationCount   int       `bun:"publication_count"`
	CreatedAt          time.Time `bun:"created_at"`
}

type SetUserPlanInput struct {
	UserID string `path:"user_id" doc:"Target user ID"`
	Body   struct {
		PlanID string `json:"plan_id" doc:"Plan ID to assign: founder (Solo), team, agency, or empty string to remove the override"`
	}
}

type SetUserPlanOutput struct {
	Body struct {
		UserID string `json:"user_id" doc:"User ID"`
		PlanID string `json:"plan_id" doc:"Assigned plan ID, empty if override was removed"`
	}
}

type CreateInstanceUserInput struct {
	Body struct {
		Email         string `json:"email" maxLength:"320" doc:"Email address for the new account"`
		Password      string `json:"password" maxLength:"1024" doc:"Initial password; at least 12 characters"`
		DisplayName   string `json:"display_name,omitempty" maxLength:"200" doc:"Optional display name"`
		PlanID        string `json:"plan_id,omitempty" doc:"Optional plan override: founder (Solo), team, or agency. Omit to create only the user."`
		WorkspaceName string `json:"workspace_name,omitempty" maxLength:"100" doc:"Optional workspace name; defaults to the display name or email domain"`
		Timezone      string `json:"timezone,omitempty" maxLength:"100" doc:"Optional IANA timezone for the workspace; defaults to UTC"`
	}
}

type CreateInstanceUserOutput struct {
	Body struct {
		UserID         string `json:"user_id" doc:"New user ID"`
		Email          string `json:"email" doc:"New user email"`
		OrganizationID string `json:"organization_id" doc:"Organization ID, empty when no plan was given"`
		WorkspaceID    string `json:"workspace_id" doc:"Workspace ID, empty when no plan was given"`
		PlanID         string `json:"plan_id" doc:"Assigned plan ID, empty when no plan was given"`
	}
}

type CreateUserImpersonationLinkInput struct {
	UserID string `path:"user_id" doc:"Target user ID"`
}

type CreateUserImpersonationLinkOutput struct {
	Body struct {
		URL       string `json:"url" doc:"One-use private-browser sign-in URL"`
		ExpiresAt string `json:"expires_at" doc:"Link expiration time"`
	}
}

type ConsumeUserImpersonationLinkInput struct {
	Body struct {
		Code string `json:"code" minLength:"1" maxLength:"200" doc:"One-use impersonation code from the URL fragment"`
	}
}

type ConsumeUserImpersonationLinkOutput struct {
	SetCookie string `header:"Set-Cookie"`
	Body      struct {
		Message string `json:"message"`
	}
}

func NewInstanceAdminHandler(
	db *bun.DB,
	authenticator middleware.Authenticator,
	authService *auth.Service,
	sessionService *sessions.Service,
	frontendURL, ownerID string,
) *InstanceAdminHandler {
	return &InstanceAdminHandler{
		ownerID:       ownerID,
		db:            db,
		authenticator: authenticator,
		authService:   authService,
		sessions:      sessionService,
		frontendURL:   strings.TrimRight(strings.TrimSpace(frontendURL), "/"),
		now:           func() time.Time { return time.Now().UTC() },
		limiter:       ratelimit.NewShared(db),
	}
}

func (h *InstanceAdminHandler) RegisterRoutes(api huma.API) {
	authMiddleware := middleware.AuthMiddleware(api, h.authenticator)
	huma.Register(api, huma.Operation{
		OperationID: "get-instance-overview",
		Method:      http.MethodGet,
		Path:        "/admin/overview",
		Summary:     "Get instance administration overview",
		Description: "Returns instance-wide account, workspace, and publication activity totals for an instance administrator.",
		Tags:        []string{"Admin"},
		Security:    middleware.SessionOnlySecurity,
		Middlewares: huma.Middlewares{authMiddleware},
		Errors:      []int{401, 403},
	}, h.getOverview)

	huma.Register(api, huma.Operation{
		OperationID: "get-instance-ai-spend",
		Method:      http.MethodGet,
		Path:        "/admin/ai-spend",
		Summary:     "Get instance AI spending",
		Description: "Returns estimated spending and unpriced calls by feature, user, model or UTC day. Requires an instance administrator browser session.",
		Tags:        []string{"Admin"},
		Security:    middleware.SessionOnlySecurity,
		Middlewares: huma.Middlewares{authMiddleware},
		Errors:      []int{401, 403},
	}, h.getAISpend)

	huma.Register(api, huma.Operation{
		OperationID: "list-instance-users",
		Method:      http.MethodGet,
		Path:        "/admin/users",
		Summary:     "List instance users",
		Description: "Returns a newest-first, paginated directory of users visible only to an instance administrator.",
		Tags:        []string{"Admin"},
		Security:    middleware.SessionOnlySecurity,
		Middlewares: huma.Middlewares{authMiddleware},
		Errors:      []int{401, 403},
	}, h.listUsers)

	huma.Register(api, huma.Operation{
		OperationID: "create-instance-user",
		Method:      http.MethodPost,
		Path:        "/admin/users",
		Summary:     "Create a user account",
		Description: "Creates a verified, ready-to-use account without registration policy such as the waitlist. With a plan_id it also creates the personal organization and workspace with an administrator-managed plan. The person accepts the Terms on first sign-in.",
		Tags:        []string{"Admin"},
		Security:    middleware.SessionOnlySecurity,
		Middlewares: huma.Middlewares{authMiddleware},
		Errors:      []int{400, 401, 403, 409},
	}, h.createUser)

	huma.Register(api, huma.Operation{
		OperationID: "set-user-plan",
		Method:      http.MethodPut,
		Path:        "/admin/users/{user_id}/plan",
		Summary:     "Set a user plan override",
		Description: "Assigns or removes an administrator plan override for a user. The override creates an admin-managed subscription on the user's personal organization, bypassing Paddle checkout. Pass an empty plan_id to remove the override.",
		Tags:        []string{"Admin"},
		Security:    middleware.SessionOnlySecurity,
		Middlewares: huma.Middlewares{authMiddleware},
		Errors:      []int{400, 401, 403, 404},
	}, h.setUserPlan)

	huma.Register(api, huma.Operation{
		OperationID: "create-user-impersonation-link",
		Method:      http.MethodPost,
		Path:        "/admin/users/{user_id}/impersonation-links",
		Summary:     "Create a user impersonation link",
		Description: "Creates a five-minute, one-use sign-in link for a non-admin user. The caller must use an unscoped instance-admin browser session.",
		Tags:        []string{"Admin"},
		Security:    middleware.SessionOnlySecurity,
		Middlewares: huma.Middlewares{authMiddleware},
		Errors:      []int{401, 403, 404, 409},
	}, h.createImpersonationLink)

	huma.Register(api, huma.Operation{
		OperationID: "consume-user-impersonation-link",
		Method:      http.MethodPost,
		Path:        "/auth/impersonation",
		Summary:     "Consume a user impersonation link",
		Description: "Consumes a five-minute, one-use impersonation code and creates a tracked browser session for the target user.",
		Tags:        []string{"Auth"},
		Middlewares: huma.Middlewares{
			middleware.LimitNetwork(api, h.limiter, ratelimit.Per("impersonation-link", 20, 15*time.Minute)),
			requireAnonymousImpersonationBrowser(api),
		},
		Errors: []int{400, 409, 429},
	}, h.consumeImpersonationLink)
}

func (h *InstanceAdminHandler) getOverview(ctx context.Context, _ *struct{}) (*GetInstanceOverviewOutput, error) {
	if err := requireBrowserSessionInstanceAdmin(ctx, h.db); err != nil {
		return nil, err
	}

	now := h.now().UTC()
	start := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC).
		AddDate(0, 0, -(instanceAdminTrendDays - 1))
	end := start.AddDate(0, 0, instanceAdminTrendDays)

	totalUsers, err := h.db.NewSelect().Model((*models.User)(nil)).Count(ctx)
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to count users")
	}
	totalWorkspaces, err := h.db.NewSelect().Model((*models.Workspace)(nil)).Count(ctx)
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to count workspaces")
	}

	var registrationTimes []time.Time
	if err := h.db.NewSelect().
		Model((*models.User)(nil)).
		Column("created_at").
		Where("created_at >= ?", start).
		Where("created_at < ?", end).
		Order("created_at ASC").
		Scan(ctx, &registrationTimes); err != nil {
		return nil, huma.Error500InternalServerError("failed to load user registration trend")
	}

	var publicationTimes []time.Time
	if err := h.db.NewSelect().
		TableExpr("publications AS publication").
		Column("publication.actual_run_at").
		Where("publication.actual_run_at >= ?", start).
		Where("publication.actual_run_at < ?", end).
		Where("EXISTS (SELECT 1 FROM renditions AS rendition WHERE rendition.publication_id = publication.id AND rendition.status = ?)", models.RenditionStatusPublished).
		Order("publication.actual_run_at ASC").
		Scan(ctx, &publicationTimes); err != nil {
		return nil, huma.Error500InternalServerError("failed to load publication trend")
	}

	return &GetInstanceOverviewOutput{Body: InstanceOverviewResponse{
		TotalUsers:            int(totalUsers),
		NewUsersLast30Days:    len(registrationTimes),
		TotalWorkspaces:       int(totalWorkspaces),
		PublishedLast30Days:   len(publicationTimes),
		UserRegistrationTrend: instanceDailyMetrics(start, registrationTimes),
		PublicationTrend:      instanceDailyMetrics(start, publicationTimes),
	}}, nil
}

func (h *InstanceAdminHandler) listUsers(ctx context.Context, input *ListInstanceUsersInput) (*ListInstanceUsersOutput, error) {
	if err := requireBrowserSessionInstanceAdmin(ctx, h.db); err != nil {
		return nil, err
	}

	search := strings.TrimSpace(input.Search)
	countQuery := h.db.NewSelect().TableExpr("users AS instance_user")
	countQuery = applyInstanceUserSearch(countQuery, search)
	total, err := countQuery.Count(ctx)
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to count users")
	}

	var rows []instanceUserRow
	query := h.db.NewSelect().
		TableExpr("users AS instance_user").
		Column(
			"instance_user.id",
			"instance_user.email",
			"instance_user.display_name",
			"instance_user.avatar_url",
			"instance_user.is_admin",
			"instance_user.created_at",
		).
		ColumnExpr("(SELECT COUNT(*) FROM organization_members AS member WHERE member.user_id = instance_user.id) AS organization_count").
		ColumnExpr("(SELECT COUNT(*) FROM workspace_members AS member WHERE member.user_id = instance_user.id AND member.status = 'active') AS workspace_count").
		ColumnExpr("(SELECT COUNT(*) FROM social_accounts AS account WHERE account.workspace_id IN (SELECT member.workspace_id FROM workspace_members AS member WHERE member.user_id = instance_user.id AND member.status = 'active')) AS social_account_count").
		ColumnExpr("(SELECT COUNT(*) FROM publications AS publication WHERE publication.created_by = instance_user.id) AS publication_count")
	query = applyInstanceUserSearch(query, search)
	orderExpr, direction := instanceUserOrder(input.Sort, input.Direction)
	if err := query.
		OrderExpr(orderExpr+" "+direction).
		OrderExpr("instance_user.id ASC").
		Limit(int64(input.PerPage)).
		Offset(int64((input.Page-1)*input.PerPage)).
		Scan(ctx, &rows); err != nil {
		return nil, huma.Error500InternalServerError("failed to list users")
	}

	userIDs := make([]string, 0, len(rows))
	for _, row := range rows {
		userIDs = append(userIDs, row.ID)
	}
	planIDsByUser, err := h.loadInstanceUserPlans(ctx, userIDs)
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to load user plans")
	}
	lastActiveByUser, err := h.loadInstanceUserActivity(ctx, userIDs)
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to load user activity")
	}

	users := make([]InstanceUserResponse, 0, len(rows))
	for _, row := range rows {
		users = append(users, InstanceUserResponse{
			ID:                 row.ID,
			Email:              row.Email,
			DisplayName:        row.DisplayName,
			AvatarURL:          row.AvatarURL,
			IsAdmin:            row.IsAdmin,
			PlanIDs:            planIDsByUser[row.ID],
			OrganizationCount:  row.OrganizationCount,
			WorkspaceCount:     row.WorkspaceCount,
			SocialAccountCount: row.SocialAccountCount,
			PublicationCount:   row.PublicationCount,
			LastActiveAt:       formatInstanceAdminTime(lastActiveByUser[row.ID]),
			CreatedAt:          formatInstanceAdminTime(row.CreatedAt),
		})
	}

	totalPages := 0
	if total > 0 {
		totalPages = int((total + int64(input.PerPage) - 1) / int64(input.PerPage))
	}
	return &ListInstanceUsersOutput{Body: InstanceUserPage{
		Users: users, Total: int(total), Page: input.Page, PerPage: input.PerPage, TotalPages: totalPages,
	}}, nil
}

func (h *InstanceAdminHandler) loadInstanceUserPlans(
	ctx context.Context,
	userIDs []string,
) (map[string][]string, error) {
	plans := make(map[string][]string, len(userIDs))
	for _, userID := range userIDs {
		plans[userID] = []string{}
	}
	if len(userIDs) == 0 {
		return plans, nil
	}

	var rows []struct {
		UserID string `bun:"user_id"`
		PlanID string `bun:"plan_id"`
	}
	if err := h.db.NewSelect().
		TableExpr("organization_members AS member").
		ColumnExpr("DISTINCT member.user_id AS user_id").
		ColumnExpr("subscription.plan_id AS plan_id").
		Join("JOIN billing_subscriptions AS subscription ON subscription.organization_id = member.organization_id").
		Where("member.user_id IN (?)", bun.List(userIDs)).
		Where("subscription.provider IN (?)", bun.List(models.BillingGrantingProviders)).
		Where("LOWER(subscription.status) IN ('active', 'trialing')").
		Where("subscription.plan_id != ''").
		OrderExpr("member.user_id ASC").
		OrderExpr("subscription.plan_id ASC").
		Scan(ctx, &rows); err != nil {
		return nil, err
	}
	for _, row := range rows {
		plans[row.UserID] = append(plans[row.UserID], row.PlanID)
	}
	for userID := range plans {
		sort.Strings(plans[userID])
	}
	return plans, nil
}

func (h *InstanceAdminHandler) loadInstanceUserActivity(
	ctx context.Context,
	userIDs []string,
) (map[string]time.Time, error) {
	lastActive := make(map[string]time.Time, len(userIDs))
	if len(userIDs) == 0 {
		return lastActive, nil
	}

	var rows []models.UserSession
	if err := h.db.NewSelect().
		Model(&rows).
		Column("user_id", "last_used_at").
		Where("user_id IN (?)", bun.List(userIDs)).
		Where("last_used_at IS NOT NULL").
		OrderExpr("user_id ASC").
		OrderExpr("last_used_at DESC").
		Scan(ctx); err != nil {
		return nil, err
	}
	for _, row := range rows {
		if _, exists := lastActive[row.UserID]; !exists {
			lastActive[row.UserID] = row.LastUsedAt
		}
	}
	return lastActive, nil
}

func applyInstanceUserSearch(query *bun.SelectQuery, search string) *bun.SelectQuery {
	if search == "" {
		return query
	}
	pattern := textsearch.ContainsPattern(search)
	return query.WhereGroup(" AND ", func(group *bun.SelectQuery) *bun.SelectQuery {
		return group.
			Where(textsearch.Contains("instance_user.email"), pattern).
			WhereOr(textsearch.Contains("instance_user.display_name"), pattern)
	})
}

func instanceUserOrder(field, direction string) (string, string) {
	expressions := map[string]string{
		"created_at":        "instance_user.created_at",
		"email":             "instance_user.email",
		"display_name":      "COALESCE(NULLIF(LOWER(instance_user.display_name), ''), LOWER(instance_user.email))",
		"last_active_at":    "COALESCE((SELECT MAX(session.last_used_at) FROM user_sessions AS session WHERE session.user_id = instance_user.id), instance_user.created_at)",
		"workspace_count":   "(SELECT COUNT(*) FROM workspace_members AS member WHERE member.user_id = instance_user.id AND member.status = 'active')",
		"publication_count": "(SELECT COUNT(*) FROM publications AS publication WHERE publication.created_by = instance_user.id)",
	}
	expression, ok := expressions[strings.TrimSpace(field)]
	if !ok {
		expression = expressions["created_at"]
	}
	normalizedDirection := strings.ToUpper(strings.TrimSpace(direction))
	if normalizedDirection != "ASC" {
		normalizedDirection = "DESC"
	}
	return expression, normalizedDirection
}

func (h *InstanceAdminHandler) createUser(ctx context.Context, input *CreateInstanceUserInput) (*CreateInstanceUserOutput, error) {
	if err := requireBrowserSessionInstanceAdmin(ctx, h.db); err != nil {
		return nil, err
	}
	if strings.TrimSpace(input.Body.PlanID) != "" && !isOwnerSession(ctx, h.ownerID) {
		return nil, huma.Error403Forbidden("Cloud owner session required")
	}
	result, err := accountprovisioning.Provision(ctx, h.db, h.authService, accountprovisioning.Input{
		Email:         input.Body.Email,
		Password:      input.Body.Password,
		DisplayName:   input.Body.DisplayName,
		PlanID:        input.Body.PlanID,
		WorkspaceName: input.Body.WorkspaceName,
		Timezone:      input.Body.Timezone,
	}, h.now())
	switch {
	case err == nil:
	case errors.Is(err, accountprovisioning.ErrEmailExists), errors.Is(err, accountprovisioning.ErrUsernameExists):
		return nil, huma.Error409Conflict(err.Error())
	case accountprovisioning.IsInputError(err):
		return nil, huma.Error400BadRequest(err.Error())
	default:
		return nil, huma.Error500InternalServerError("failed to create user")
	}
	out := &CreateInstanceUserOutput{}
	out.Body.UserID = result.UserID
	out.Body.Email = result.Email
	out.Body.OrganizationID = result.OrganizationID
	out.Body.WorkspaceID = result.WorkspaceID
	out.Body.PlanID = result.PlanID
	return out, nil
}

func (h *InstanceAdminHandler) setUserPlan(ctx context.Context, input *SetUserPlanInput) (*SetUserPlanOutput, error) {
	if !isOwnerSession(ctx, h.ownerID) {
		return nil, huma.Error403Forbidden("Cloud owner session required")
	}
	if err := requireBrowserSessionInstanceAdmin(ctx, h.db); err != nil {
		return nil, err
	}

	userID := strings.TrimSpace(input.UserID)
	if userID == "" {
		return nil, huma.Error400BadRequest("user_id is required")
	}

	target := new(models.User)
	if err := h.db.NewSelect().Model(target).Where("id = ?", userID).Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, huma.Error404NotFound("user not found")
		}
		return nil, huma.Error500InternalServerError("failed to load user")
	}

	planID := strings.ToLower(strings.TrimSpace(input.Body.PlanID))

	if planID == "" {
		return h.removeUserPlanOverride(ctx, userID)
	}

	if _, ok := billing.GetPlanConfig(planID); !ok {
		return nil, huma.Error400BadRequest(fmt.Sprintf("unknown plan %q; valid plans: founder (Solo), team, agency", planID))
	}

	organizationID, err := h.resolvePersonalOrganizationID(ctx, userID)
	if err != nil {
		return nil, err
	}

	if err := billing.UpsertAdminSubscription(ctx, h.db, organizationID, planID, h.now()); err != nil {
		if errors.Is(err, billing.ErrProviderSubscription) {
			return nil, huma.Error409Conflict("provider subscription already exists")
		}
		return nil, huma.Error500InternalServerError("failed to set user plan")
	}

	out := &SetUserPlanOutput{}
	out.Body.UserID = userID
	out.Body.PlanID = planID
	return out, nil
}

func (h *InstanceAdminHandler) removeUserPlanOverride(ctx context.Context, userID string) (*SetUserPlanOutput, error) {
	organizationID, err := h.resolvePersonalOrganizationID(ctx, userID)
	if err != nil {
		return nil, err
	}

	result, err := h.db.NewDelete().
		Model((*models.BillingSubscription)(nil)).
		Where("organization_id = ?", organizationID).
		Where("provider_subscription_id = ?", billing.AdminOverrideSubscriptionID(organizationID)).
		Exec(ctx)
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to remove user plan override")
	}
	_, _ = result.RowsAffected()

	out := &SetUserPlanOutput{}
	out.Body.UserID = userID
	out.Body.PlanID = ""
	return out, nil
}

func (h *InstanceAdminHandler) resolvePersonalOrganizationID(ctx context.Context, userID string) (string, error) {
	var ids []string
	err := h.db.NewRaw("SELECT organization_id FROM organization_members WHERE user_id=? AND role='owner' LIMIT 2", userID).Scan(ctx, &ids)
	if err != nil {
		return "", huma.Error500InternalServerError("failed to resolve user organization")
	}
	if len(ids) == 0 {
		return "", huma.Error404NotFound("user has no personal organization")
	}
	if len(ids) > 1 {
		return "", huma.Error409Conflict("choose an organization in the owner console")
	}
	return ids[0], nil
}

func (h *InstanceAdminHandler) createImpersonationLink(
	ctx context.Context,
	input *CreateUserImpersonationLinkInput,
) (*CreateUserImpersonationLinkOutput, error) {
	if err := requireBrowserSessionInstanceAdmin(ctx, h.db); err != nil {
		return nil, err
	}
	adminUserID := middleware.GetUserID(ctx)
	if input.UserID == adminUserID {
		return nil, huma.Error409Conflict("instance administrators cannot impersonate themselves")
	}

	target := new(models.User)
	if err := h.db.NewSelect().Model(target).Where("id = ?", input.UserID).Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, huma.Error404NotFound("user not found")
		}
		return nil, huma.Error500InternalServerError("failed to load user")
	}
	if target.IsAdmin {
		return nil, huma.Error409Conflict("instance administrators cannot be impersonated")
	}

	rawCode, tokenHash, err := newInstanceImpersonationCode()
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to create impersonation link")
	}
	now := h.now().UTC()
	expiresAt := now.Add(instanceImpersonationTTL)
	grant := &models.UserImpersonationGrant{
		ID:               uuid.NewString(),
		TokenHash:        tokenHash,
		AdminUserID:      adminUserID,
		TargetUserID:     target.ID,
		ExpiresAt:        expiresAt,
		CreatedIPAddress: middleware.GetClientIP(ctx),
		CreatedUserAgent: middleware.GetUserAgent(ctx),
		CreatedAt:        now,
	}
	if err := h.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		if _, err := tx.NewInsert().Model(grant).Exec(txCtx); err != nil {
			return err
		}
		var organizationIDs []string
		if err := tx.NewSelect().Model((*models.OrganizationMember)(nil)).
			Column("organization_id").
			Where("user_id = ?", target.ID).
			Scan(txCtx, &organizationIDs); err != nil {
			return err
		}
		if len(organizationIDs) == 0 {
			return nil
		}
		scopes := make([]models.UserImpersonationGrantOrganization, 0, len(organizationIDs))
		for _, organizationID := range organizationIDs {
			scopes = append(scopes, models.UserImpersonationGrantOrganization{GrantID: grant.ID, OrganizationID: organizationID})
		}
		_, err := tx.NewInsert().Model(&scopes).Exec(txCtx)
		return err
	}); err != nil {
		return nil, huma.Error500InternalServerError("failed to store impersonation link")
	}

	base := h.frontendURL
	if base == "" {
		base = ""
	}
	out := &CreateUserImpersonationLinkOutput{}
	out.Body.URL = base + "/impersonate#code=" + rawCode
	out.Body.ExpiresAt = formatInstanceAdminTime(expiresAt)
	return out, nil
}

func (h *InstanceAdminHandler) consumeImpersonationLink(
	ctx context.Context,
	input *ConsumeUserImpersonationLinkInput,
) (*ConsumeUserImpersonationLinkOutput, error) {
	if h.authService == nil || h.sessions == nil {
		return nil, huma.Error500InternalServerError("impersonation is not configured")
	}
	code := strings.TrimSpace(input.Body.Code)
	if code == "" {
		return nil, huma.Error400BadRequest("impersonation link is invalid or expired")
	}

	now := h.now().UTC()
	grant := new(models.UserImpersonationGrant)
	if err := h.db.NewSelect().
		Model(grant).
		Where("token_hash = ?", hashInstanceImpersonationCode(code)).
		Where("used_at IS NULL").
		Where("expires_at > ?", now).
		Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, huma.Error400BadRequest("impersonation link is invalid or expired")
		}
		return nil, huma.Error500InternalServerError("failed to validate impersonation link")
	}

	var adminIsAdmin bool
	if err := h.db.NewSelect().
		Model((*models.User)(nil)).
		Column("is_admin").
		Where("id = ?", grant.AdminUserID).
		Scan(ctx, &adminIsAdmin); err != nil || !adminIsAdmin {
		return nil, huma.Error400BadRequest("impersonation link is invalid or expired")
	}
	target := new(models.User)
	if err := h.db.NewSelect().Model(target).Where("id = ?", grant.TargetUserID).Scan(ctx); err != nil || target.IsAdmin {
		return nil, huma.Error400BadRequest("impersonation link is invalid or expired")
	}

	result, err := h.db.NewUpdate().
		Model((*models.UserImpersonationGrant)(nil)).
		Set("used_at = ?", now).
		Set("consumed_ip_address = ?", middleware.GetClientIP(ctx)).
		Set("consumed_user_agent = ?", middleware.GetUserAgent(ctx)).
		Where("id = ? AND used_at IS NULL AND expires_at > ?", grant.ID, now).
		Exec(ctx)
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to consume impersonation link")
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to consume impersonation link")
	}
	if affected != 1 {
		return nil, huma.Error400BadRequest("impersonation link is invalid or expired")
	}

	sessionExpiresAt := now.Add(auth.TokenTTL)
	answer := secondfactor.ByAdministrator(target.ID)
	session, err := h.sessions.CreateSession(ctx, answer, sessions.CreateInput{
		UserAgent: middleware.GetUserAgent(ctx),
		IPAddress: middleware.GetClientIP(ctx),
		ExpiresAt: sessionExpiresAt,
	})
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to create impersonated session")
	}
	token, err := h.authService.GenerateTokenWithSession(
		answer,
		target.Email,
		session.ID,
		sessionExpiresAt,
	)
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to create impersonated session")
	}

	out := &ConsumeUserImpersonationLinkOutput{}
	out.SetCookie = sessionCookie(token, sessionExpiresAt, middleware.IsSecureRequest(ctx)).String()
	out.Body.Message = "Impersonated session created"
	return out, nil
}

func newInstanceImpersonationCode() (string, string, error) {
	bytes := make([]byte, instanceImpersonationBytes)
	if _, err := rand.Read(bytes); err != nil {
		return "", "", err
	}
	raw := base64.RawURLEncoding.EncodeToString(bytes)
	return raw, hashInstanceImpersonationCode(raw), nil
}

func hashInstanceImpersonationCode(raw string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(raw)))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func requireAnonymousImpersonationBrowser(api huma.API) func(huma.Context, func(huma.Context)) {
	return func(ctx huma.Context, next func(huma.Context)) {
		if strings.TrimSpace(ctx.Header("Authorization")) != "" {
			_ = huma.WriteErr(api, ctx, http.StatusConflict, "open this link in a private browser window")
			return
		}

		request := &http.Request{Header: http.Header{"Cookie": []string{ctx.Header("Cookie")}}}
		if cookie, err := request.Cookie("openpost_session"); err == nil && strings.TrimSpace(cookie.Value) != "" {
			_ = huma.WriteErr(api, ctx, http.StatusConflict, "open this link in a private browser window")
			return
		}
		next(ctx)
	}
}

func requireUnscopedInstanceAdmin(ctx context.Context, db *bun.DB) error {
	userID := middleware.GetUserID(ctx)
	if userID == "" {
		return huma.Error401Unauthorized("unauthorized")
	}
	if middleware.GetWorkspaceID(ctx) != "" {
		return huma.Error403Forbidden("instance admin API requires unscoped credentials")
	}

	var isAdmin bool
	if err := db.NewSelect().
		Model((*models.User)(nil)).
		Column("is_admin").
		Where("id = ?", userID).
		Scan(ctx, &isAdmin); err != nil {
		return huma.Error500InternalServerError("failed to load user")
	}
	if !isAdmin {
		return huma.Error403Forbidden("instance admin role required")
	}
	return nil
}

func requireBrowserSessionInstanceAdmin(ctx context.Context, db *bun.DB) error {
	if strings.TrimSpace(middleware.GetSessionID(ctx)) == "" {
		return huma.Error403Forbidden("instance admin API requires a browser session")
	}
	return requireUnscopedInstanceAdmin(ctx, db)
}

func instanceDailyMetrics(start time.Time, values []time.Time) []InstanceDailyMetric {
	counts := make(map[string]int, instanceAdminTrendDays)
	for _, value := range values {
		if value.IsZero() {
			continue
		}
		counts[value.UTC().Format(time.DateOnly)]++
	}
	metrics := make([]InstanceDailyMetric, 0, instanceAdminTrendDays)
	for day := 0; day < instanceAdminTrendDays; day++ {
		date := start.AddDate(0, 0, day).Format(time.DateOnly)
		metrics = append(metrics, InstanceDailyMetric{Date: date, Value: counts[date]})
	}
	return metrics
}

func formatInstanceAdminTime(value time.Time) string {
	if value.IsZero() {
		return ""
	}
	return value.UTC().Format(time.RFC3339)
}
