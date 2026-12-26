package handlers

import (
	"context"
	"strconv"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/services/aiusage"
)

type InstanceAISpendInput struct {
	Days   string `query:"days" default:"30" enum:"1,7,30,90" doc:"UTC calendar days including today"`
	Group  string `query:"group" default:"feature" enum:"feature,user,model,day" doc:"Breakdown dimension"`
	UserID string `query:"user_id" maxLength:"255" doc:"Limit the breakdown to this user"`
	Page   int    `query:"page" default:"1" minimum:"1" maximum:"1000000" doc:"Page of 20 groups, starting at 1"`
}

type InstanceAISpendOutput struct {
	CacheControl string `header:"Cache-Control"`
	Body         aiusage.SpendReport
}

func (h *InstanceAdminHandler) getAISpend(ctx context.Context, input *InstanceAISpendInput) (*InstanceAISpendOutput, error) {
	if err := requireBrowserSessionInstanceAdmin(ctx, h.db); err != nil {
		return nil, err
	}
	days, _ := strconv.Atoi(input.Days)
	report, err := aiusage.NewService(h.db).Spend(ctx, h.now(), days, input.Group, input.UserID, input.Page)
	if err != nil {
		return nil, huma.Error500InternalServerError("failed to load AI spend")
	}
	return &InstanceAISpendOutput{CacheControl: "no-store", Body: report}, nil
}
