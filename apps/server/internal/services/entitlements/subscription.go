package entitlements

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

type SubscriptionService struct {
	db       bun.IDB
	fallback Service
}

func NewSubscriptionService(db *bun.DB, fallback Service) *SubscriptionService {
	return &SubscriptionService{db: db, fallback: fallback}
}

type subscriptionSnapshot struct {
	Limits map[LimitKey]int64 `json:"limits"`
}

func (s *SubscriptionService) Check(ctx context.Context, req Request) (Decision, error) {
	organizationID, err := s.resolveOrganizationID(ctx, req)
	if err != nil {
		return Decision{}, err
	}
	if strings.TrimSpace(req.WorkspaceID) == "" && organizationID == "" {
		return s.checkUnscoped(ctx, req)
	}
	if req.Amount <= 0 {
		return Decision{Allowed: false, Current: req.Current, Amount: req.Amount}, fmt.Errorf("entitlement check amount must be positive")
	}

	sub, err := s.loadSubscription(ctx, organizationID, strings.TrimSpace(req.WorkspaceID))
	if err == sql.ErrNoRows && strings.TrimSpace(req.UserID) != "" && s.userOwnsWorkspaceOrganization(ctx, strings.TrimSpace(req.UserID), strings.TrimSpace(req.WorkspaceID)) {
		sub, err = s.loadActiveUserSubscription(ctx, strings.TrimSpace(req.UserID))
	}
	if err == sql.ErrNoRows {
		return Decision{
			Allowed: false,
			Current: req.Current,
			Amount:  req.Amount,
			Reason:  "active subscription required",
		}, nil
	}
	if err != nil {
		return Decision{}, fmt.Errorf("loading subscription: %w", err)
	}
	if !subscriptionStatusAllowsUsage(sub.Status) {
		return Decision{
			Allowed: false,
			Current: req.Current,
			Amount:  req.Amount,
			Reason:  "active subscription required",
		}, nil
	}

	snapshot, err := parseSubscriptionSnapshot(sub.EntitlementSnapshot)
	if err != nil {
		return Decision{}, err
	}
	snapshot.Limits[LimitAIUsageMonthlyUSD] = aiLimit(sub, snapshot.Limits)
	static := NewStaticService(PlanSnapshot{
		PlanID: sub.PlanID,
		Limits: snapshot.Limits,
	})
	return static.Check(ctx, req)
}

func (s *SubscriptionService) userOwnsWorkspaceOrganization(ctx context.Context, userID, workspaceID string) bool {
	if userID == "" || workspaceID == "" {
		return false
	}
	owned, err := s.db.NewSelect().
		TableExpr("workspaces AS w").
		Join("JOIN organizations AS o ON o.id = w.organization_id").
		Where("w.id = ?", workspaceID).
		Where("o.created_by = ?", userID).
		Exists(ctx)
	return err == nil && owned
}

func (s *SubscriptionService) loadActiveUserSubscription(ctx context.Context, userID string) (models.BillingSubscription, error) {
	var sub models.BillingSubscription
	err := s.db.NewSelect().
		Model(&sub).
		ModelTableExpr("billing_subscriptions AS bs").
		ColumnExpr("bs.*").
		Join("JOIN organization_members AS om ON om.organization_id = bs.organization_id").
		Join("JOIN organizations AS o ON o.id = bs.organization_id").
		Where("om.user_id = ?", userID).
		Where("bs.provider IN (?)", bun.List(models.BillingGrantingProviders)).
		Where("o.created_by = ?", userID).
		Where("om.role IN (?)", bun.List([]string{models.OrganizationRoleOwner, models.OrganizationRoleAdmin})).
		Where("LOWER(bs.status) IN (?)", bun.List([]string{"active", "trialing"})).
		OrderExpr("bs.updated_at DESC").
		Limit(1).
		Scan(ctx)
	return sub, err
}

func (s *SubscriptionService) resolveOrganizationID(ctx context.Context, req Request) (string, error) {
	organizationID := strings.TrimSpace(req.OrganizationID)
	if organizationID != "" || strings.TrimSpace(req.WorkspaceID) == "" {
		return organizationID, nil
	}
	return s.organizationForWorkspace(ctx, strings.TrimSpace(req.WorkspaceID))
}

func (s *SubscriptionService) checkUnscoped(ctx context.Context, req Request) (Decision, error) {
	if req.Limit == LimitWorkspaces && strings.TrimSpace(req.UserID) != "" {
		decision, found, err := s.checkUserWorkspaceLimit(ctx, req)
		if err != nil {
			return Decision{}, err
		}
		if found {
			return decision, nil
		}
	}
	if s.fallback != nil {
		return s.fallback.Check(ctx, req)
	}
	return Decision{Allowed: false, Current: req.Current, Amount: req.Amount}, fmt.Errorf("workspace id is required")
}

func (s *SubscriptionService) loadSubscription(ctx context.Context, organizationID, workspaceID string) (models.BillingSubscription, error) {
	var sub models.BillingSubscription
	// This override belongs only to the named organization. Never include it
	// in creator-wide fallback plans or write it to the provider subscription.
	err := s.db.NewRaw("SELECT plan_id,snapshot AS entitlement_snapshot,'active' AS status FROM owner_access_grants WHERE organization_id=? AND expires_at>now()", organizationID).Scan(ctx, &sub)
	if !errors.Is(err, sql.ErrNoRows) {
		return sub, err
	}
	err = s.db.NewSelect().
		Model(&sub).
		Where("organization_id = ?", organizationID).
		Where("provider IN (?)", bun.List(models.BillingGrantingProviders)).
		Scan(ctx)
	if err == sql.ErrNoRows && workspaceID != "" {
		err = s.db.NewSelect().
			Model(&sub).
			Where("workspace_id = ?", workspaceID).
			Where("(organization_id = '' OR organization_id = ?)", organizationID).
			Where("provider IN (?)", bun.List(models.BillingGrantingProviders)).
			Scan(ctx)
	}
	return sub, err
}

func (s *SubscriptionService) organizationForWorkspace(ctx context.Context, workspaceID string) (string, error) {
	var workspace models.Workspace
	err := s.db.NewSelect().
		Model(&workspace).
		Column("id", "organization_id").
		Where("id = ?", workspaceID).
		Scan(ctx)
	if err == sql.ErrNoRows {
		return "org_" + workspaceID, nil
	}
	if err != nil {
		return "", fmt.Errorf("loading workspace organization: %w", err)
	}
	if strings.TrimSpace(workspace.OrganizationID) != "" {
		return strings.TrimSpace(workspace.OrganizationID), nil
	}
	return "org_" + workspaceID, nil
}

func (s *SubscriptionService) checkUserWorkspaceLimit(ctx context.Context, req Request) (Decision, bool, error) {
	var subscriptions []models.BillingSubscription
	query := s.db.NewSelect().
		Model(&subscriptions).
		ModelTableExpr("billing_subscriptions AS bs").
		ColumnExpr("bs.*").
		Join("JOIN organization_members AS om ON om.organization_id = bs.organization_id").
		Where("om.user_id = ?", req.UserID).
		Where("bs.provider IN (?)", bun.List(models.BillingGrantingProviders))
	err := query.Scan(ctx)
	if err != nil && strings.Contains(strings.ToLower(err.Error()), "organization_members") {
		err = s.db.NewSelect().
			Model(&subscriptions).
			ModelTableExpr("billing_subscriptions AS bs").
			ColumnExpr("bs.*").
			Join("JOIN workspace_members AS wm ON wm.workspace_id = bs.workspace_id").
			Where("wm.user_id = ? AND wm.status = ?", req.UserID, models.WorkspaceMemberStatusActive).
			Where("bs.provider IN (?)", bun.List(models.BillingGrantingProviders)).
			Scan(ctx)
	}
	if err != nil {
		return Decision{}, false, fmt.Errorf("loading user subscriptions: %w", err)
	}

	var maxLimit int64
	foundLimit := false
	for _, sub := range subscriptions {
		if !subscriptionStatusAllowsUsage(sub.Status) {
			continue
		}
		snapshot, err := parseSubscriptionSnapshot(sub.EntitlementSnapshot)
		if err != nil {
			return Decision{}, false, err
		}
		limit, ok := snapshot.Limits[LimitWorkspaces]
		if !ok {
			continue
		}
		if !foundLimit || limit > maxLimit {
			maxLimit = limit
			foundLimit = true
		}
	}
	if !foundLimit {
		return Decision{}, false, nil
	}

	static := NewStaticService(PlanSnapshot{
		PlanID: "user-subscription",
		Limits: map[LimitKey]int64{
			LimitWorkspaces: maxLimit,
		},
	})
	decision, err := static.Check(ctx, req)
	return decision, true, err
}

func subscriptionStatusAllowsUsage(status string) bool {
	switch strings.ToLower(strings.TrimSpace(status)) {
	case "active", "trialing":
		return true
	default:
		return false
	}
}

func parseSubscriptionSnapshot(raw string) (subscriptionSnapshot, error) {
	if strings.TrimSpace(raw) == "" {
		return subscriptionSnapshot{Limits: map[LimitKey]int64{}}, nil
	}
	var decoded struct {
		Limits map[string]any `json:"limits"`
	}
	if err := json.Unmarshal([]byte(raw), &decoded); err != nil {
		return subscriptionSnapshot{}, fmt.Errorf("invalid entitlement snapshot: %w", err)
	}
	limits := make(map[LimitKey]int64, len(decoded.Limits))
	for key, value := range decoded.Limits {
		amount, ok := limitValueAsInt64(value)
		if !ok {
			return subscriptionSnapshot{}, fmt.Errorf("invalid limit value for %s", key)
		}
		limits[LimitKey(key)] = amount
	}
	return subscriptionSnapshot{Limits: limits}, nil
}

func limitValueAsInt64(value any) (int64, bool) {
	switch typed := value.(type) {
	case float64:
		return int64(typed), typed >= 0 && typed == float64(int64(typed))
	case int64:
		return typed, typed >= 0
	case int:
		return int64(typed), typed >= 0
	case json.Number:
		parsed, err := typed.Int64()
		return parsed, err == nil && parsed >= 0
	default:
		return 0, false
	}
}

// CheckWithDB evaluates stored entitlements through the mutation's transaction.
// Static policies have no database state and retain their ordinary Check path.
func CheckWithDB(ctx context.Context, service Service, db bun.IDB, req Request) (Decision, error) {
	if subscription, ok := service.(*SubscriptionService); ok {
		bound := *subscription
		bound.db = db
		return bound.Check(ctx, req)
	}
	return service.Check(ctx, req)
}

// RequiresTransactionalAdmission reports whether quota checks for service are
// backed by mutable stored state and must therefore run inside a locked
// workspace transaction rather than an unlocked preflight shortcut.
func RequiresTransactionalAdmission(service Service) bool {
	_, stored := service.(*SubscriptionService)
	return stored
}
