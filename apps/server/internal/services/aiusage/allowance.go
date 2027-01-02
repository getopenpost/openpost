package aiusage

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/uptrace/bun"
)

const AllowanceCode = "ai_allowance_used"

type Exhausted struct {
	Reset      time.Time
	Trial      bool
	Background bool
}

func (e *Exhausted) Error() string {
	const manual = " You can keep writing and publishing without AI."
	switch {
	case e.Trial:
		return fmt.Sprintf("Your trial includes $%d of AI. You can use AI again when your paid plan starts.", entitlements.TrialAIUsageUSD) + manual
	case e.Reset.IsZero():
		return "AI needs an active plan." + manual
	case e.Background:
		return "Automatic AI work is paused until " + e.Reset.Format("January 2") + ". The rest of this month's AI allowance is reserved for work you start."
	default:
		return "Your plan's AI allowance for " + e.Reset.AddDate(0, -1, 0).Format("January") + " is used up. It starts again on " + e.Reset.Format("January 2") + "." + manual
	}
}

type payerKey struct{}
type payer struct {
	workspace, feature, key string
}

func (p payer) receipt() string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(p.workspace+"\x00"+p.feature+"\x00"+p.key)))
}

func withPayer(ctx context.Context, workspace, feature, key string) context.Context {
	if _, ok := ctx.Value(payerKey{}).(payer); ok {
		return ctx
	}
	return context.WithValue(ctx, payerKey{}, payer{workspace: workspace, feature: feature, key: key})
}
func ImageContext(ctx context.Context, workspace, runID string) context.Context {
	return withPayer(ctx, workspace, "pictures", runID)
}

type backgroundKey struct{}

func Background(ctx context.Context) context.Context {
	return context.WithValue(ctx, backgroundKey{}, true)
}
func WorkflowContext(ctx context.Context, workspace, key string) context.Context {
	return withPayer(ctx, workspace, "workflows", key)
}

type Allowance struct {
	db      *bun.DB
	notices *notifications.Service
	now     func() time.Time
}

func NewAllowance(db *bun.DB, notices *notifications.Service) *Allowance {
	return &Allowance{db: db, notices: notices, now: time.Now}
}
func periodKey(plan entitlements.AIPlan) string {
	if plan.Trial {
		return "trial"
	}
	return plan.Reset.AddDate(0, -1, 0).Format("2006-01")
}

type hold struct {
	id, org, period string
	limit, amount   int64
	failure         Exhausted
}
type totals struct{ Held, Spent, Notified int64 }

func (a *Allowance) Hold(ctx context.Context, estimate int64) (func(int64), error) {
	p, _ := ctx.Value(payerKey{}).(payer)
	if ai.IsOperatorWork(ctx) {
		return func(int64) {}, nil
	}
	if p.workspace == "" || p.key == "" || p.feature == "" || estimate <= 0 {
		return nil, errors.New("missing AI usage receipt")
	}
	if group, ok := ctx.Value(stageKey{}).(*stage); ok {
		return group.hold(ctx, a, p, estimate)
	}
	h, err := a.reserve(ctx, p, estimate)
	if err != nil {
		return nil, err
	}
	return func(cost int64) { a.finish(ctx, h, cost) }, nil
}

func (a *Allowance) reserve(ctx context.Context, p payer, amount int64) (hold, error) {
	var h hold
	err := a.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		plan, err := entitlements.ResolveAIPlan(ctx, tx, "", p.workspace, a.now())
		if err != nil {
			return err
		}
		background, _ := ctx.Value(backgroundKey{}).(bool)
		h = hold{id: p.receipt(), org: plan.OrganizationID, period: periodKey(plan), limit: plan.USD * 1e6, amount: amount, failure: Exhausted{Reset: plan.Reset, Trial: plan.Trial, Background: background}}
		if h.limit <= 0 {
			return &h.failure
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO ai_allowance_periods (organization_id,period) VALUES (?,?) ON CONFLICT DO NOTHING", h.org, h.period); err != nil {
			return err
		}
		if err := h.increase(ctx, tx, amount); err != nil {
			return err
		}
		result, err := tx.ExecContext(ctx, "INSERT INTO ai_allowance_calls (receipt,organization_id,period,feature,amount) VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING", h.id, h.org, h.period, p.feature, amount)
		if err != nil {
			return err
		}
		if n, err := result.RowsAffected(); err != nil {
			return err
		} else if n == 0 {
			return errors.New("AI request already dispatched")
		}
		return nil
	})
	return h, err
}

// PostgreSQL rechecks the predicate on the latest row after a competing
// update. No database lock is kept over a provider call.
func (h hold) increase(ctx context.Context, tx bun.Tx, amount int64) error {
	limit := h.limit
	if h.failure.Background {
		limit = limit * 4 / 5
	}
	res, err := tx.ExecContext(ctx, `UPDATE ai_allowance_periods SET held=held+?
 WHERE organization_id=? AND period=? AND held+spent+?<=?`, amount, h.org, h.period, amount, limit)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err == nil && n == 0 {
		return &h.failure
	}
	return err
}

func (a *Allowance) finish(ctx context.Context, h hold, amount int64) {
	write, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	if err := a.settle(write, h, amount, false); err != nil {
		slog.ErrorContext(write, "AI cost could not be settled. The reservation still counts.", "error", err)
	}
}

func (a *Allowance) settle(ctx context.Context, h hold, cost int64, reconcile bool) error {
	return a.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		var current totals
		if err := tx.NewRaw("SELECT held,spent,notified FROM ai_allowance_periods WHERE organization_id=? AND period=? FOR UPDATE", h.org, h.period).Scan(ctx, &current); err != nil {
			return err
		}
		var previous struct {
			Amount int64
			Held   bool
		}
		if err := tx.NewRaw("SELECT amount,held FROM ai_allowance_calls WHERE receipt=? AND organization_id=? AND period=?", h.id, h.org, h.period).Scan(ctx, &previous); err != nil {
			return err
		}
		if !previous.Held && !reconcile {
			return nil
		}
		if previous.Held {
			current.Held -= previous.Amount
		} else {
			current.Spent -= previous.Amount
		}
		current.Spent += cost
		if _, err := tx.ExecContext(ctx, "UPDATE ai_allowance_calls SET amount=?,held=false WHERE receipt=?", cost, h.id); err != nil {
			return err
		}
		for _, threshold := range []int64{80, 100} {
			if h.limit > 0 && threshold > current.Notified && current.Spent*100 >= threshold*h.limit {
				if a.notices != nil {
					// A broken notification must never undo a provider charge.
					err := tx.RunInTx(ctx, nil, func(ctx context.Context, savepoint bun.Tx) error {
						return a.notices.RecordAIAllowance(ctx, savepoint, h.org, h.period, threshold)
					})
					if err != nil {
						slog.WarnContext(ctx, "AI allowance notice could not be recorded", "error", err)
						break
					}
				}
				current.Notified = threshold
			}
		}
		_, err := tx.ExecContext(ctx, "UPDATE ai_allowance_periods SET held=?,spent=?,notified=? WHERE organization_id=? AND period=?", current.Held, current.Spent, current.Notified, h.org, h.period)
		return err
	})
}

// ReconcileImage replaces the original estimate, even across a month change.
func (a *Allowance) ReconcileImage(ctx context.Context, cost int64) error {
	p, _ := ctx.Value(payerKey{}).(payer)
	h := hold{id: p.receipt()}
	err := a.db.NewRaw("SELECT organization_id,period FROM ai_allowance_calls WHERE receipt=?", h.id).Scan(ctx, &h.org, &h.period)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	} // Submitted before metering.
	if err != nil {
		return err
	}
	plan, err := entitlements.ResolveAIPlan(ctx, a.db, h.org, p.workspace, a.now())
	if err != nil {
		return err
	}
	if periodKey(plan) == h.period {
		h.limit = plan.USD * 1e6
	}
	return a.settle(ctx, h, cost, true)
}

type AllowanceStatus struct {
	Available    bool             `json:"available"`
	LimitUSD     int64            `json:"limit_usd,omitempty"`
	UsedMicrousd int64            `json:"used_microusd,omitempty"`
	ByFeature    map[string]int64 `json:"by_feature_microusd,omitempty"`
	ResetAt      string           `json:"reset_at,omitempty"`
	Trial        bool             `json:"trial,omitempty"`
}

func (a *Allowance) Status(ctx context.Context, org, workspace string, details bool) (*AllowanceStatus, error) {
	plan, err := entitlements.ResolveAIPlan(ctx, a.db, org, workspace, a.now())
	if err != nil {
		return nil, err
	}
	status := &AllowanceStatus{}
	if plan.USD <= 0 {
		return status, nil
	}
	if !details || org != plan.OrganizationID {
		err := a.db.NewRaw("SELECT COALESCE((SELECT held+spent FROM ai_allowance_periods WHERE organization_id=? AND period=?),0) < ?", plan.OrganizationID, periodKey(plan), plan.USD*1e6).Scan(ctx, &status.Available)
		return status, err
	}
	var rows []struct {
		Feature string
		Amount  int64
	}
	err = a.db.NewRaw("SELECT feature,sum(amount) AS amount FROM ai_allowance_calls WHERE organization_id=? AND period=? GROUP BY feature", plan.OrganizationID, periodKey(plan)).Scan(ctx, &rows)
	if err != nil {
		return nil, err
	}
	var used int64
	for _, row := range rows {
		used += row.Amount
	}
	status.Available = used < plan.USD*1e6
	status.LimitUSD, status.UsedMicrousd, status.Trial = plan.USD, used, plan.Trial
	if !plan.Reset.IsZero() {
		status.ResetAt = plan.Reset.Format(time.RFC3339)
	}
	status.ByFeature = map[string]int64{}
	for _, row := range rows {
		if row.Amount > 0 {
			status.ByFeature[row.Feature] = row.Amount
		}
	}
	return status, nil
}

func Prune(ctx context.Context, db bun.IDB, now time.Time) error {
	_, err := db.ExecContext(ctx, "DELETE FROM ai_allowance_periods WHERE created_at < ?", now.UTC().AddDate(0, -13, 0))
	return err
}
