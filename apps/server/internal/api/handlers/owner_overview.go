package handlers

import (
	"context"
	"time"

	"github.com/danielgtaylor/huma/v2"
)

type OwnerAttention struct {
	UserID         string     `json:"user_id"`
	OrganizationID string     `json:"organization_id"`
	Name           string     `json:"name"`
	Organization   string     `json:"organization"`
	Reason         string     `json:"reason"`
	Preview        string     `json:"preview"`
	Priority       string     `json:"priority"`
	Since          *time.Time `json:"since"`
}
type OwnerSignal struct {
	ID       string `json:"id"`
	Title    string `json:"title"`
	Source   string `json:"source"`
	Priority string `json:"priority"`
	Impact   int    `json:"impact"`
}

type OwnerDailyActivity struct {
	Date      string `json:"date" doc:"UTC calendar date, YYYY-MM-DD"`
	Signups   int    `json:"signups"`
	Published int    `json:"published"`
	Messages  int    `json:"messages"`
}

type OwnerOverviewOutput struct {
	Body struct {
		AlertDelivery string               `json:"alert_delivery,omitempty" enum:"rejected,retrying" doc:"Discord alert delivery problem, if any"`
		Replies       int                  `json:"replies"`
		Trials        int                  `json:"trials"`
		Active        int                  `json:"active"`
		PastDue       int                  `json:"past_due"`
		Canceling     int                  `json:"canceling"`
		Canceled      int                  `json:"canceled"`
		TestAccounts  int                  `json:"test_accounts"`
		MonthlyUSD    float64              `json:"monthly_usd"`
		UnknownPrices int                  `json:"unknown_prices"`
		Attention     []OwnerAttention     `json:"attention" nullable:"false"`
		Signals       []OwnerSignal        `json:"signals" nullable:"false"`
		Billing       []OwnerAttention     `json:"billing" nullable:"false"`
		Activity      []OwnerDailyActivity `json:"activity" nullable:"false" doc:"Last 14 UTC days, oldest first, including today"`
		AI            bool                 `json:"ai"`
	}
}

// Use the publication's recorded run time, with one success sufficient for
// the post to count. Aggregate each stream before joining the UTC calendar.
const ownerActivitySQL = `WITH bounds AS (
    SELECT ((now() AT TIME ZONE 'UTC')::date - 13)::timestamp AT TIME ZONE 'UTC' AS start_at,
           now() AS end_at, ?::text AS operator_id
), signups AS (
    SELECT (u.created_at AT TIME ZONE 'UTC')::date AS day, count(*) AS total
    FROM users u CROSS JOIN bounds b
    WHERE u.created_at BETWEEN b.start_at AND b.end_at
      AND NOT u.is_admin AND NOT u.is_break_glass AND u.id<>b.operator_id
      AND NOT EXISTS (SELECT 1 FROM owner_test_accounts t WHERE t.user_id=u.id)
    GROUP BY 1
), published AS (
    SELECT (p.actual_run_at AT TIME ZONE 'UTC')::date AS day, count(*) AS total
    FROM publications p JOIN workspaces w ON w.id=p.workspace_id CROSS JOIN bounds b
    WHERE p.actual_run_at BETWEEN b.start_at AND b.end_at
      AND EXISTS (SELECT 1 FROM owner_organizations o
                  WHERE o.id=w.organization_id AND NOT o.test AND o.user_id<>b.operator_id)
      AND EXISTS (SELECT 1 FROM renditions r WHERE r.publication_id=p.id AND r.status='published')
    GROUP BY 1
), messages AS (
    SELECT (m.created_at AT TIME ZONE 'UTC')::date AS day, count(*) AS total
    FROM founder_messages m CROSS JOIN bounds b
    WHERE m.created_at BETWEEN b.start_at AND b.end_at AND NOT m.from_founder AND m.user_id<>b.operator_id
      AND NOT EXISTS (SELECT 1 FROM owner_test_accounts t WHERE t.user_id=m.user_id)
    GROUP BY 1
)
SELECT to_char(d.day,'YYYY-MM-DD') AS date, coalesce(s.total,0) AS signups,
       coalesce(p.total,0) AS published, coalesce(m.total,0) AS messages
FROM bounds b CROSS JOIN generate_series(b.start_at AT TIME ZONE 'UTC',b.end_at AT TIME ZONE 'UTC',interval '1 day') d(day)
LEFT JOIN signups s ON s.day=d.day
LEFT JOIN published p ON p.day=d.day
LEFT JOIN messages m ON m.day=d.day
ORDER BY d.day`

// Each cue has one owner and a timestamp that explains its position. The
// queue prefers a conversation over a second row for the same person.
// Serious service incidents are separate so a long inbox can't bury them.
const ownerAttentionSQL = `WITH cues AS (
 SELECT i.user_id,'' organization_id,'' organization,
 CASE WHEN i.status='needs_reply' THEN 'reply' ELSE 'reminder' END reason,
 CASE WHEN i.status='needs_reply' THEN left(i.last_message,150) ELSE '' END preview,
 CASE WHEN i.priority='urgent' THEN 0 WHEN i.priority='high' OR (i.status='needs_reply' AND i.needs_reply_since<=now()-interval '4 hours') THEN 1
 WHEN i.priority='low' THEN 3 ELSE 2 END rank,
 CASE WHEN i.status='needs_reply' THEN i.needs_reply_since ELSE i.follow_up_at END since
 FROM owner_inbox i WHERE i.status='needs_reply' OR i.follow_up_at<=now()
 UNION ALL
 SELECT o.user_id,o.id,o.name,
 CASE WHEN o.status='past_due' THEN 'payment' WHEN activity.failed THEN 'blocked' WHEN NOT activity.connected THEN 'connect' ELSE 'trial' END,
 '',CASE WHEN activity.failed THEN 1 ELSE 2 END,CASE WHEN o.status='past_due' THEN o.changed_at ELSE o.period_end END
 FROM owner_organizations o LEFT JOIN owner_inbox i ON i.user_id=o.user_id
 CROSS JOIN LATERAL (
 SELECT EXISTS(SELECT 1 FROM workspaces w JOIN social_accounts a ON a.workspace_id=w.id WHERE w.organization_id=o.id AND a.is_active) connected,
 EXISTS(SELECT 1 FROM workspaces w JOIN publications p ON p.workspace_id=w.id JOIN renditions r ON r.publication_id=p.id
 WHERE w.organization_id=o.id AND r.status='failed' AND r.updated_at>now()-interval '48 hours') failed,
 EXISTS(SELECT 1 FROM workspaces w JOIN publications p ON p.workspace_id=w.id JOIN renditions r ON r.publication_id=p.id
 WHERE w.organization_id=o.id AND r.status='published') published
 ) activity
 WHERE o.provider='paddle' AND NOT o.test AND (
 (o.status='past_due' AND (i.last_message_at IS NULL OR i.last_message_at<o.changed_at))
 OR (o.status='trialing' AND NOT o.canceling AND o.period_end>now() AND NOT activity.published AND i.follow_up_at IS NULL AND
 ((activity.failed AND (i.last_message_at IS NULL OR i.last_message_at<now()-interval '24 hours')) OR
 (o.period_end<=now()+interval '48 hours' AND i.last_message_at IS NULL))))
), ranked AS (
 SELECT c.*,coalesce(nullif(u.display_name,''),u.email) name,
 row_number() OVER (PARTITION BY c.user_id ORDER BY (reason='reply') DESC,rank,since,organization_id) n
 FROM cues c JOIN users u ON u.id=c.user_id LEFT JOIN owner_test_accounts t ON t.user_id=u.id
 WHERE t.user_id IS NULL AND u.id<>?)
 SELECT user_id,organization_id,organization,name,reason,preview,since,
 (ARRAY['urgent','high','normal','low'])[rank+1] AS priority FROM ranked WHERE n=1 ORDER BY rank,since,user_id LIMIT 40`

func (h *OwnerHandler) overview(ctx context.Context, _ *struct{}) (*OwnerOverviewOutput, error) {
	out := new(OwnerOverviewOutput)
	b := &out.Body
	b.AlertDelivery = h.alerts.AlertStatus()
	b.Attention = []OwnerAttention{}
	b.Signals = []OwnerSignal{}
	b.Billing = []OwnerAttention{}
	b.AI = h.evaluator != nil && h.model != ""
	fail := func() (*OwnerOverviewOutput, error) {
		return nil, huma.Error500InternalServerError("could not load Cloud overview")
	}
	if err := h.loadOwnerRevenue(ctx, out); err != nil {
		return fail()
	}
	if err := h.db.NewRaw(`SELECT count(*) FROM owner_inbox i WHERE status='needs_reply' AND user_id<>? AND NOT EXISTS(SELECT 1 FROM owner_test_accounts t WHERE t.user_id=i.user_id)`, h.ownerID).Scan(ctx, &b.Replies); err != nil {
		return fail()
	}
	if err := h.db.NewRaw("SELECT count(*) FROM owner_test_accounts").Scan(ctx, &b.TestAccounts); err != nil {
		return fail()
	}
	if err := h.db.NewRaw(ownerActivitySQL, h.ownerID).Scan(ctx, &b.Activity); err != nil {
		return fail()
	}
	if err := h.db.NewRaw(ownerAttentionSQL, h.ownerID).Scan(ctx, &b.Attention); err != nil {
		return fail()
	}
	if err := h.db.NewRaw(`SELECT id,title,source,priority,impact FROM owner_issues i WHERE state='open' AND priority IN ('urgent','high')
 AND NOT EXISTS (SELECT 1 FROM owner_test_accounts t WHERE t.user_id=i.user_id)
 ORDER BY priority='urgent' DESC,impact DESC,last_seen DESC LIMIT 8`).Scan(ctx, &b.Signals); err != nil {
		return fail()
	}
	if err := h.db.NewRaw(`SELECT o.user_id,o.id organization_id,o.name organization,coalesce(nullif(u.display_name,''),u.email) name,
 CASE WHEN o.canceling AND o.status IN ('active','trialing') THEN 'canceling' ELSE o.status END reason,o.plan preview,o.changed_at since
 FROM owner_organizations o JOIN users u ON u.id=o.user_id WHERE o.provider='paddle' AND NOT o.test AND o.user_id<>? ORDER BY o.changed_at DESC LIMIT 25`, h.ownerID).Scan(ctx, &b.Billing); err != nil {
		return fail()
	}
	return out, nil
}

type OwnerAuditEntry struct {
	At     time.Time `json:"at"`
	Actor  string    `json:"actor"`
	Target string    `json:"target"`
	Action string    `json:"action"`
	Reason string    `json:"reason"`
	Status string    `json:"status"`
}
type OwnerAuditOutput struct {
	Body struct {
		Events []OwnerAuditEntry `json:"events" nullable:"false"`
	}
}

func (h *OwnerHandler) audit(ctx context.Context, _ *struct{}) (*OwnerAuditOutput, error) {
	out := new(OwnerAuditOutput)
	out.Body.Events = []OwnerAuditEntry{}
	err := h.db.NewRaw(`SELECT e.at,e.actor,coalesce(u.email,i.title,e.target) AS target,e.action,e.reason,e.status FROM (
 SELECT created_at AS at,actor_id AS actor,target,action,reason,'confirmed' AS status FROM owner_actions
 UNION ALL SELECT updated_at,actor_id,recipient,'email',subject,status FROM owner_emails
 UNION ALL SELECT updated_at,actor_user_id,concat_ws(' · ',environment,nullif(organization_id,''),target),action,reason,status FROM owner_billing_operations
 UNION ALL SELECT created_at,operator_id,user_id,'reply','','confirmed' FROM founder_messages WHERE operator_id IS NOT NULL AND from_founder
 UNION ALL SELECT created_at,operator_id,user_id,'note','','confirmed' FROM owner_inbox_notes
 UNION ALL SELECT created_at,operator_id,issue_id,'triage',priority || ' · ' || state,'confirmed' FROM owner_issue_notes
 ) e
 LEFT JOIN users u ON e.target=u.id AND e.action IN ('reply','note','mark_real','mark_test','revoke_sessions')
 LEFT JOIN owner_issues i ON e.target=i.id AND e.action='triage'
 ORDER BY e.at DESC LIMIT 100`).Scan(ctx, &out.Body.Events)
	if err != nil {
		return nil, huma.Error500InternalServerError("could not read operator log")
	}
	return out, nil
}

func (h *OwnerHandler) loadOwnerRevenue(ctx context.Context, out *OwnerOverviewOutput) error {
	b := &out.Body
	var prices []struct {
		Plan, PriceID, Status string
		Canceling             bool
		N                     int
	}
	if err := h.db.NewRaw(`SELECT plan,price_id,status,canceling,count(*) n FROM owner_organizations WHERE NOT test AND user_id<>? AND provider='paddle' GROUP BY plan,price_id,status,canceling`, h.ownerID).Scan(ctx, &prices); err != nil {
		return err
	}
	for _, p := range prices {
		if p.Canceling && (p.Status == "active" || p.Status == "trialing") {
			b.Canceling += p.N
		}
		switch p.Status {
		case "active":
			b.Active += p.N
			if usd, ok := h.billing.MonthlyListUSD(p.Plan, p.PriceID); ok {
				b.MonthlyUSD += usd * float64(p.N)
			} else {
				b.UnknownPrices += p.N
			}
		case "past_due":
			b.PastDue += p.N
		case "trialing":
			if !p.Canceling {
				b.Trials += p.N
			}
		case "canceled":
			b.Canceled += p.N
		}
	}
	return nil
}
