package engagement

import (
	"context"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/openpost/backend/internal/services/inboxchanges"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

func (s *Service) AuthorizeTriageAdmin(ctx context.Context, actor Actor, workspaceID string) error {
	return s.authorize(ctx, workspaceID, actor, workspaceaccess.LevelAdminister)
}

func (s *Service) TriageEnabled(ctx context.Context, actor Actor, workspaceID string) (bool, error) {
	if err := s.authorize(ctx, workspaceID, actor, workspaceaccess.LevelRead); err != nil {
		return false, err
	}
	return s.triageEnabled(ctx, workspaceID)
}

func (s *Service) triageEnabled(ctx context.Context, workspaceID string) (bool, error) {
	return s.db.NewSelect().Table("workspace_triage_settings").Where("workspace_id=? AND enabled_at IS NOT NULL", workspaceID).Exists(ctx)
}

func (s *Service) changeTriage(ctx context.Context, actor Actor, workspaceID string, level workspaceaccess.Level, change func(bun.Tx) error) error {
	return s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockWorkspace(ctx, tx, workspaceID); err != nil {
			return err
		}
		decision, err := workspaceaccess.NewAuthorizer(tx).Authorize(ctx, workspaceID, actor, level)
		if err != nil {
			return err
		}
		if !decision.Allowed {
			return ErrAccessDenied
		}
		return change(tx)
	})
}

func (s *Service) SetTriageEnabled(ctx context.Context, actor Actor, workspaceID string, enabled bool) error {
	return s.changeTriage(ctx, actor, workspaceID, workspaceaccess.LevelAdminister, func(tx bun.Tx) error {
		res, err := tx.ExecContext(ctx, `INSERT INTO workspace_triage_settings(workspace_id,enabled_at)
 VALUES (?,CASE WHEN ? THEN ?::timestamptz END)
 ON CONFLICT (workspace_id) DO UPDATE SET enabled_at=EXCLUDED.enabled_at
 WHERE (workspace_triage_settings.enabled_at IS NULL)<>(EXCLUDED.enabled_at IS NULL)`, workspaceID, enabled, s.now())
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err == nil && n > 0 {
			return inboxchanges.Append(ctx, tx, workspaceID, inboxchanges.Change{Kind: "engagement"})
		}
		return nil
	})
}

func (s *Service) DismissTriage(ctx context.Context, actor Actor, workspaceID, itemID, field string, dismiss bool) error {
	column, other := "spam_dismissed", "labels_dismissed"
	if field == "labels" {
		column, other = other, column
	} else if field != "spam" {
		return ErrNotFound
	}
	return s.changeTriage(ctx, actor, workspaceID, workspaceaccess.LevelEdit, func(tx bun.Tx) error {
		res, err := tx.ExecContext(ctx, `UPDATE engagement_comment_triage SET ?=?,updated_at=now(),
 dismissed_at=CASE WHEN ? THEN now() WHEN NOT ? THEN NULL ELSE dismissed_at END,
 dismissed_by_user_id=CASE WHEN ? THEN ? WHEN NOT ? THEN NULL ELSE dismissed_by_user_id END
 WHERE workspace_id=? AND engagement_item_id=? AND ?`, bun.Ident(column), dismiss, dismiss, bun.Ident(other), dismiss, actor.UserID, bun.Ident(other), workspaceID, itemID,
			externalapps.SeesAccount(actor, "(SELECT social_account_id FROM engagement_items WHERE id=engagement_item_id)"))
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if n == 0 {
			return ErrNotFound
		}
		return appendEngagementChange(ctx, tx, models.EngagementItem{WorkspaceID: workspaceID, ID: itemID})
	})
}

const visibleTriage = ` FROM engagement_comment_triage t
 JOIN workspace_triage_settings s ON s.workspace_id=t.workspace_id
 JOIN engagement_items e ON e.id=t.engagement_item_id AND e.workspace_id=t.workspace_id
 WHERE t.intent IS NOT NULL AND ` + eligibleVisibleComment

func filterTriage(query *bun.SelectQuery, filter string) *bun.SelectQuery {
	predicate := "NOT t.labels_dismissed AND "
	switch filter {
	case "needs_reply":
		predicate += "t.needs_reply AND e.replied_at IS NULL"
	case "leads":
		predicate += "t.intent='lead'"
	case "questions":
		predicate += "t.intent='question'"
	case "support":
		predicate += "t.intent='support'"
	case "suspected_spam":
		predicate = "t.suspected_spam AND NOT t.spam_dismissed"
	default:
		return query.Where("FALSE")
	}
	return query.Where("EXISTS (SELECT 1" + visibleTriage + " AND t.workspace_id=engagement_item.workspace_id AND t.engagement_item_id=engagement_item.id AND " + predicate + ")")
}

func (s *Service) hydrateTriage(ctx context.Context, items []models.EngagementItem) error {
	ids := make([]string, 0, len(items))
	for _, item := range items {
		if item.Kind == "comment" {
			ids = append(ids, item.ID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	var rows []struct {
		ID            string
		Intent        string
		NeedsReply    bool
		SuspectedSpam bool
	}
	if err := s.db.NewRaw(`SELECT e.id, CASE WHEN t.labels_dismissed THEN '' ELSE t.intent END AS intent,
 t.needs_reply AND NOT t.labels_dismissed AND e.replied_at IS NULL AS needs_reply,
 t.suspected_spam AND NOT t.spam_dismissed AS suspected_spam`+visibleTriage+` AND t.workspace_id=? AND e.id IN (?)`, items[0].WorkspaceID, bun.List(ids)).Scan(ctx, &rows); err != nil {
		return err
	}
	byID := make(map[string]*models.CommentTriage, len(rows))
	for _, row := range rows {
		if row.Intent != "" || row.SuspectedSpam {
			byID[row.ID] = &models.CommentTriage{Intent: row.Intent, NeedsReply: row.NeedsReply, SuspectedSpam: row.SuspectedSpam}
		}
	}
	for i := range items {
		items[i].Triage = byID[items[i].ID]
	}
	return nil
}
