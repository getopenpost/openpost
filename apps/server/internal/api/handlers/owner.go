package handlers

import (
	"context"
	"net/http"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/diagnostics"
	"github.com/openpost/backend/internal/services/billing"
	"github.com/openpost/backend/internal/services/feedback"
	"github.com/uptrace/bun"
)

// All cross-customer reads and writes use the same server-side grant.
// Neither organization ownership nor being the first signup confers it.
type OwnerHandler struct {
	alerts           *diagnostics.Ingester
	db               *bun.DB
	auth             middleware.Authenticator
	edition, ownerID string
	emailEnabled     bool
	billing          *billing.Service
	feedback         *feedback.Service
	evaluator        ai.Evaluator
	model            string
}

func RegisterOwner(api huma.API, db *bun.DB, auth middleware.Authenticator, edition, id string, bills *billing.Service, chat *feedback.Service, evaluator ai.Evaluator, model string, emailEnabled bool, alerts *diagnostics.Ingester) {
	h := &OwnerHandler{alerts: alerts, db: db, auth: auth, edition: edition, ownerID: id, billing: bills, feedback: chat, evaluator: evaluator, model: model, emailEnabled: emailEnabled}
	h.registerCustomers(api)
	h.registerEmail(api)
	h.registerInbox(api)
	h.registerBilling(api)
	h.registerIssues(api)
}

func isOwnerSession(ctx context.Context, id string) bool {
	return id != "" && middleware.GetUserID(ctx) == id && middleware.IsSessionContext(ctx) && middleware.GetSessionID(ctx) != ""
}

func (h *OwnerHandler) authorize(ctx context.Context) error {
	if h.edition != "cloud" || !isOwnerSession(ctx, h.ownerID) {
		return huma.Error403Forbidden("Cloud owner session required")
	}
	return requireBrowserSessionInstanceAdmin(ctx, h.db)
}

func (h *OwnerHandler) operation(api huma.API, id, method, suffix, summary string) huma.Operation {
	return huma.Operation{
		OperationID: id, Method: method, Path: "/admin/owner" + suffix, Summary: summary, Tags: []string{"Admin"},
		Security: middleware.SessionOnlySecurity,
		Errors:   []int{http.StatusUnauthorized, http.StatusForbidden},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth), func(c huma.Context, next func(huma.Context)) {
			c.SetHeader("Cache-Control", "private, no-store")
			if err := h.authorize(c.Context()); err != nil {
				_ = huma.WriteErr(api, c, http.StatusForbidden, "Cloud owner session required")
				return
			}
			next(c)
		}},
	}
}
