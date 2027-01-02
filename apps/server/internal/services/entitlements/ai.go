package entitlements

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

func aiLimit(sub models.BillingSubscription, limits map[LimitKey]int64) int64 {
	if strings.EqualFold(sub.Status, "trialing") {
		return TrialAIUsageUSD
	}
	if limit, ok := limits[LimitAIUsageMonthlyUSD]; ok {
		return limit
	}
	switch sub.PlanID {
	case "starter":
		return 10
	case "pro":
		return 20
	}
	return monthlyAIUsageUSD[sub.PlanID]
}

// AIPlan belongs to the paying organization, including when a legacy
// workspace is covered by its creator's subscription in another organization.
type AIPlan struct {
	OrganizationID string
	USD            int64
	Trial          bool
	Reset          time.Time
}

func ResolveAIPlan(ctx context.Context, db bun.IDB, organizationID, workspaceID string, now time.Time) (AIPlan, error) {
	s := SubscriptionService{db: db}
	if organizationID == "" {
		var err error
		organizationID, err = s.organizationForWorkspace(ctx, workspaceID)
		if err != nil {
			return AIPlan{}, err
		}
	}
	sub, err := s.loadSubscription(ctx, organizationID, workspaceID)
	if errors.Is(err, sql.ErrNoRows) {
		var creator string
		if err := db.NewSelect().Table("organizations").Column("created_by").Where("id = ?", organizationID).Scan(ctx, &creator); err != nil {
			return AIPlan{}, err
		}
		sub, err = s.loadActiveUserSubscription(ctx, creator)
	}
	if errors.Is(err, sql.ErrNoRows) || (err == nil && !subscriptionStatusAllowsUsage(sub.Status)) {
		return AIPlan{}, nil
	}
	if err != nil {
		return AIPlan{}, err
	}
	snapshot, err := parseSubscriptionSnapshot(sub.EntitlementSnapshot)
	if err != nil {
		return AIPlan{}, err
	}
	if sub.OrganizationID != "" {
		organizationID = sub.OrganizationID
	}
	now = now.UTC()
	plan := AIPlan{OrganizationID: organizationID, USD: aiLimit(sub, snapshot.Limits), Trial: strings.EqualFold(sub.Status, "trialing"), Reset: time.Date(now.Year(), now.Month()+1, 1, 0, 0, 0, 0, time.UTC)}
	if plan.Trial {
		plan.Reset = sub.CurrentPeriodEnd.UTC()
	}
	return plan, nil
}
