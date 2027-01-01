package handlers

import (
	"context"
	"net/http"
	"strconv"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/services/providerops"
	"github.com/uptrace/bun"
)

type ProviderHealthInput struct {
	Hours string `query:"hours" default:"24" enum:"1,24,168" doc:"Lookback for publication events and usage"`
}

type ProviderHealthOutput struct {
	CacheControl string `header:"Cache-Control"`
	Body         providerops.ProviderHealthReport
}

func RegisterProviderHealth(api huma.API, db *bun.DB, auth middleware.Authenticator, edition string) {
	huma.Register(api, huma.Operation{
		OperationID: "get-provider-health",
		Method:      http.MethodGet,
		Path:        "/admin/provider-health",
		Summary:     "Get Hosted publishing health",
		Description: "Returns instance-wide publishing events, current delivery and queue health, and estimated X usage for an unscoped Hosted operator browser session.",
		Tags:        []string{"Admin"},
		Security:    middleware.SessionOnlySecurity,
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, auth)},
		Errors:      []int{401, 403},
	}, func(ctx context.Context, input *ProviderHealthInput) (*ProviderHealthOutput, error) {
		if edition != "cloud" {
			return nil, huma.Error403Forbidden("Hosted instance required")
		}
		if err := requireBrowserSessionInstanceAdmin(ctx, db); err != nil {
			return nil, err
		}
		hours, _ := strconv.Atoi(input.Hours)
		report, err := providerops.Read(ctx, db, time.Now().UTC(), hours)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load publishing health")
		}
		return &ProviderHealthOutput{CacheControl: "no-store", Body: report}, nil
	})
}
