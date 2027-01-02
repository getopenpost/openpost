package handlers

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/services/accountaccess"
	"github.com/openpost/backend/internal/services/billing"
	"github.com/uptrace/bun"
)

type OwnerCustomer struct {
	ID                string     `json:"id"`
	Name              string     `json:"name"`
	AvatarURL         string     `json:"avatar_url,omitempty"`
	EmailAvailability string     `json:"email_availability" enum:"available,unverified,unsubscribed,unavailable"`
	Email             string     `json:"email"`
	Test              bool       `json:"test"`
	Admin             bool       `json:"admin"`
	Joined            time.Time  `json:"joined"`
	Active            *time.Time `json:"active"`
	Status            string     `json:"status"`
	Priority          string     `json:"priority"`
	FollowUpAt        *time.Time `json:"follow_up_at"`
	LastMessageAt     *time.Time `json:"last_message_at"`
	Preview           string     `json:"preview"`
}
type OwnerOrganization struct {
	ID          string     `json:"id"`
	Name        string     `json:"name"`
	UserID      string     `json:"user_id"`
	Role        string     `json:"role"`
	Plan        string     `json:"plan"`
	Provider    string     `json:"provider"`
	Status      string     `json:"status"`
	Canceling   bool       `json:"canceling"`
	PeriodEnd   *time.Time `json:"period_end"`
	GrantPlan   string     `json:"grant_plan"`
	GrantUntil  *time.Time `json:"grant_until"`
	Test        bool       `json:"test"`
	Accounts    int        `json:"accounts"`
	Published   int        `json:"published"`
	Failed      int        `json:"failed"`
	LastFailure string     `json:"last_failure"`
}
type OwnerDirectoryInput struct {
	Search string `query:"search" maxLength:"160"`
	Filter string `query:"filter" default:"all" enum:"all,real,test,active,trialing,canceling,canceled,past_due,none"`
	Offset int    `query:"offset" minimum:"0" maximum:"1000000"`
}
type OwnerCustomerPath struct {
	UserID string `path:"user_id"`
}
type OwnerDirectoryOutput struct {
	Body struct {
		People []OwnerCustomer `json:"people"`
		More   bool            `json:"more"`
	}
}
type OwnerCustomerOutput struct {
	Body struct {
		Person        OwnerCustomer       `json:"person"`
		Organizations []OwnerOrganization `json:"organizations"`
	}
}
type OwnerActionInput struct {
	UserID string `path:"user_id"`
	Body   struct {
		Action         string `json:"action" enum:"mark_test,mark_real,revoke_sessions,grant,clear_grant"`
		OrganizationID string `json:"organization_id,omitempty" maxLength:"120"`
		Plan           string `json:"plan,omitempty" maxLength:"20"`
		Reason         string `json:"reason" minLength:"1" maxLength:"400"`
	}
}

func (h *OwnerHandler) registerCustomers(api huma.API) {
	huma.Register(api, h.operation(api, "owner-overview", http.MethodGet, "/overview", "Review Cloud attention, activation and billing"), h.overview)
	huma.Register(api, h.operation(api, "owner-customers", http.MethodGet, "/customers", "Find Cloud customers and test accounts"), h.customers)
	huma.Register(api, h.operation(api, "owner-customer", http.MethodGet, "/customers/{user_id}", "Inspect a customer and memberships"), h.customer)
	huma.Register(api, h.operation(api, "owner-customer-action", http.MethodPost, "/customers/{user_id}/actions", "Classify an account or update access"), h.customerAction)
	huma.Register(api, h.operation(api, "owner-audit", http.MethodGet, "/audit", "Review recent operator actions"), h.audit)
}

const ownerPersonSQL = `SELECT u.id,coalesce(nullif(u.display_name,''),u.username,'') name,u.email,coalesce(u.avatar_url,'') avatar_url,
 CASE WHEN NOT ? OR u.is_admin OR u.id=? OR u.email='' THEN 'unavailable'
 WHEN u.email_verified_at IS NULL THEN 'unverified'
 WHEN EXISTS (SELECT 1 FROM owner_email_optouts p WHERE p.user_id=u.id) THEN 'unsubscribed'
 ELSE 'available' END email_availability, u.is_admin admin,u.created_at joined,
 t.user_id IS NOT NULL AS test, (SELECT max(last_used_at) FROM user_sessions WHERE user_id=u.id) AS active,
 coalesce(i.status,'none') status, coalesce(i.priority,'normal') priority, i.follow_up_at, i.last_message_at,
 left(coalesce(i.last_message,''),150) preview
 FROM users u LEFT JOIN owner_test_accounts t ON t.user_id=u.id LEFT JOIN owner_inbox i ON i.user_id=u.id `

func (h *OwnerHandler) customers(ctx context.Context, in *OwnerDirectoryInput) (*OwnerDirectoryOutput, error) {
	out := new(OwnerDirectoryOutput)
	query := ownerPersonSQL + ` WHERE NOT u.is_break_glass AND u.id<>? AND (strpos(lower(concat_ws(' ',u.email,u.display_name,u.username)),lower(?))>0 OR EXISTS
 (SELECT 1 FROM organization_members m JOIN organizations o ON o.id=m.organization_id WHERE m.user_id=u.id AND strpos(lower(o.name),lower(?))>0)) `
	q := strings.TrimSpace(in.Search)
	args := []any{h.emailEnabled, h.ownerID, h.ownerID, q, q}
	switch in.Filter {
	case "test":
		query += " AND t.user_id IS NOT NULL"
	case "real":
		query += " AND t.user_id IS NULL"
	case "all", "":
	case "none":
		query += " AND t.user_id IS NULL AND NOT EXISTS (SELECT 1 FROM owner_organizations o WHERE o.user_id=u.id AND o.provider='paddle')"
	case "canceling":
		query += " AND t.user_id IS NULL AND EXISTS (SELECT 1 FROM owner_organizations o WHERE o.user_id=u.id AND o.provider='paddle' AND o.canceling AND o.status IN ('trialing','active'))"
	default:
		query += ` AND t.user_id IS NULL AND EXISTS (SELECT 1 FROM owner_organizations o WHERE o.user_id=u.id AND o.provider='paddle' AND o.status=? AND (o.status<>'trialing' OR NOT o.canceling))`
		args = append(args, in.Filter)
	}
	query += " ORDER BY u.created_at DESC,u.id LIMIT 31 OFFSET ?"
	out.Body.People = []OwnerCustomer{}
	if err := h.db.NewRaw(query, append(args, in.Offset)...).Scan(ctx, &out.Body.People); err != nil {
		return nil, huma.Error500InternalServerError("could not load customers")
	}
	if len(out.Body.People) > 30 {
		out.Body.More = true
		out.Body.People = out.Body.People[:30]
	}
	return out, nil
}

func (h *OwnerHandler) customer(ctx context.Context, in *OwnerCustomerPath) (*OwnerCustomerOutput, error) {
	out := new(OwnerCustomerOutput)
	err := h.db.NewRaw(ownerPersonSQL+" WHERE NOT u.is_break_glass AND u.id=?", h.emailEnabled, h.ownerID, in.UserID).Scan(ctx, &out.Body.Person)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, huma.Error404NotFound("customer not found")
	}
	if err != nil {
		return nil, huma.Error500InternalServerError("could not read customer")
	}
	out.Body.Organizations = []OwnerOrganization{}
	err = h.db.NewRaw(`SELECT o.id,o.name,o.user_id,m.role,o.plan,o.provider,o.status,o.canceling,o.period_end,o.grant_plan,o.grant_until,o.test,
 (SELECT count(*) FROM workspaces w JOIN social_accounts a ON a.workspace_id=w.id WHERE w.organization_id=o.id AND a.is_active) accounts,
 activity.published,activity.failed,coalesce(activity.last_failure,'') last_failure
 FROM organization_members m JOIN owner_organizations o ON o.id=m.organization_id
 CROSS JOIN LATERAL (
 SELECT count(distinct p.id) FILTER(WHERE r.status='published') published,count(*) FILTER(WHERE r.status='failed') failed,
 (array_agg(concat_ws(' · ',r.platform,nullif(left(r.error_kind,60),'')) ORDER BY r.updated_at DESC) FILTER(WHERE r.status='failed'))[1] last_failure
 FROM workspaces w JOIN publications p ON p.workspace_id=w.id JOIN renditions r ON r.publication_id=p.id
 WHERE w.organization_id=o.id) activity
 WHERE m.user_id=? ORDER BY m.role='owner' DESC,o.name,o.id`, in.UserID).Scan(ctx, &out.Body.Organizations)
	if err != nil {
		return nil, huma.Error500InternalServerError("could not load memberships")
	}
	return out, nil
}

func (h *OwnerHandler) customerAction(ctx context.Context, in *OwnerActionInput) (*struct{}, error) {
	b := in.Body
	reason := strings.TrimSpace(b.Reason)
	if reason == "" || in.UserID == h.ownerID {
		return nil, huma.Error400BadRequest("select a customer and provide a reason")
	}
	err := h.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		var admin bool
		if err := tx.NewRaw("SELECT is_admin FROM users WHERE NOT is_break_glass AND id=? FOR UPDATE", in.UserID).Scan(ctx, &admin); err != nil {
			return err
		}
		target := in.UserID
		var err error
		switch b.Action {
		case "mark_test":
			_, err = tx.ExecContext(ctx, "INSERT INTO owner_test_accounts(user_id) VALUES (?) ON CONFLICT DO NOTHING", target)
		case "mark_real":
			_, err = tx.ExecContext(ctx, "DELETE FROM owner_test_accounts WHERE user_id=?", target)
		case "revoke_sessions":
			if admin {
				return huma.Error403Forbidden("cannot revoke administrator sessions")
			}
			_, err = accountaccess.End(ctx, tx, target, time.Now().UTC(), accountaccess.Keep{})
		case "grant", "clear_grant":
			target = b.OrganizationID
			err = changeOwnerGrant(ctx, tx, in)
			if b.Action == "clear_grant" {
				break
			}
			target += " · " + b.Plan
		default:
			return huma.Error400BadRequest("invalid operation")
		}
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO owner_actions(actor_id,target,action,reason) VALUES (?,?,?,?)", middleware.GetUserID(ctx), target, b.Action, reason)
		return err
	})
	if errors.Is(err, sql.ErrNoRows) {
		return nil, huma.Error409Conflict("customer or organization ownership changed")
	}
	var status huma.StatusError
	if errors.As(err, &status) {
		return nil, status
	}
	if err != nil {
		return nil, huma.Error500InternalServerError("could not update access")
	}
	return nil, nil
}

func changeOwnerGrant(ctx context.Context, tx bun.Tx, in *OwnerActionInput) error {
	b := in.Body
	target := b.OrganizationID
	var err error
	if target == "" {
		return huma.Error400BadRequest("choose an organization")
	}
	var owner string
	if err := tx.NewRaw("SELECT user_id FROM organization_members WHERE organization_id=? AND user_id=? AND role='owner' FOR UPDATE", target, in.UserID).Scan(ctx, &owner); err != nil {
		return err
	}
	if b.Action == "clear_grant" {
		_, err = tx.ExecContext(ctx, "DELETE FROM owner_access_grants WHERE organization_id=?", target)
		return err
	}
	p, ok := billing.GetPlanConfig(b.Plan)
	if !ok {
		return huma.Error400BadRequest("unsupported plan")
	}
	snapshot, errJSON := json.Marshal(map[string]any{"limits": p.Limits})
	if errJSON != nil {
		return errJSON
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO owner_access_grants(organization_id,plan_id,snapshot,expires_at) VALUES (?,?,?,now()+interval '7 days')
 ON CONFLICT (organization_id) DO UPDATE SET plan_id=excluded.plan_id,snapshot=excluded.snapshot,expires_at=excluded.expires_at`, target, b.Plan, string(snapshot))
	return err
}
