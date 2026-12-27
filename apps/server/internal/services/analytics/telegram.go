package analytics

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/uptrace/bun"
)

func telegramChannel(a models.SocialAccount) bool {
	return a.Platform == "telegram" && a.PublishingConnectionID == "" && analyticsCapabilityState(a.CapabilityState)["chat_type"] == "channel"
}

// ObserveTelegramChannel handles verified bot updates. A delayed job must still
// belong to the same active channel, connection and workspace at processing time.
func (s *Service) ObserveTelegramChannel(ctx context.Context, e models.BotIngressEvent) error {
	if e.Provider != "telegram" || (e.Kind != "telegram.channel_post" && e.Kind != "telegram.reaction_count") || e.OccurredAt.IsZero() || e.SocialAccountID == "" || e.WorkspaceID == "" {
		return nil
	}
	if !s.isAnalyticsEnabled(ctx, e.SocialAccountID) {
		return nil
	}
	return s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		var a models.SocialAccount
		err := tx.NewSelect().Model(&a).
			Join("JOIN telegram_connections tc ON tc.social_account_id=social_account.id AND tc.workspace_id=social_account.workspace_id AND tc.chat_id=social_account.account_id").
			Where("social_account.id=? AND social_account.workspace_id=? AND social_account.is_active AND tc.chat_type='channel' AND tc.chat_id=?", e.SocialAccountID, e.WorkspaceID, e.SubjectReference).
			Where("tc.coverage_started_at<=? AND tc.created_at<=?", e.OccurredAt, e.CreatedAt).For("UPDATE").Scan(ctx)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if !telegramChannel(a) || !s.isProviderOperationEnabled(ctx, a) || !s.readiness.DecideAccountOperation(ctx, a, providerreadiness.OperationObservation, providerreadiness.ExecutionIntentProduction).Observable {
			return nil
		}
		return s.saveChannelUpdate(ctx, tx, a, e)
	})
}

func (s *Service) saveChannelUpdate(ctx context.Context, tx bun.Tx, a models.SocialAccount, e models.BotIngressEvent) error {
	var r models.Rendition
	err := tx.NewSelect().Model(&r).Where("social_account_id=? AND platform='telegram'", a.ID).
		Where("(external_id=? OR EXISTS (SELECT 1 FROM telegram_publish_receipts tr WHERE tr.rendition_id=rendition.id AND tr.status='accepted' AND tr.message_id=?))", e.ParentReference, e.ParentReference).Limit(1).Scan(ctx)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if r.ID != "" && e.Kind == "telegram.channel_post" {
		return nil
	}
	if r.ID == "" {
		var since time.Time
		err = tx.NewRaw(`SELECT since_at FROM analytics_external_settings WHERE social_account_id=? AND workspace_id=? AND enabled AND automatic
            AND since_at<=? AND since_at<=? FOR UPDATE`, a.ID, a.WorkspaceID, e.OccurredAt, e.CreatedAt).Scan(ctx, &since)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
	}
	if e.Kind == "telegram.channel_post" {
		item, err := platform.NormalizeNativePostItem(platform.NativePostItem{ProviderPostID: e.ParentReference, PublishedAt: e.OccurredAt, Text: e.ContentText, Origin: platform.ImportedPostOriginExternal})
		if err != nil {
			return err
		}
		run := externalRun{source: externalSource{account: a}, now: s.now().UTC()}
		if err = run.persistItem(ctx, tx, item, true); err != nil {
			return err
		}
	} else {
		changed, err := saveReactionCount(ctx, tx, a.ID, e)
		if err != nil || !changed {
			return err
		}
	}
	if r.ID != "" {
		return s.recordTelegramRendition(ctx, tx, a, &r, e)
	}
	return recordTelegramExternal(ctx, tx, a, e.ParentReference)
}

// Counts are absolute, including legitimate decreases and zero. Update IDs
// order events within a second only, as Telegram can reset them after a gap.
func saveReactionCount(ctx context.Context, tx bun.Tx, accountID string, e models.BotIngressEvent) (bool, error) {
	id, err := strconv.ParseInt(e.ProviderEventID, 10, 64)
	if err != nil {
		return false, err
	}
	var values platform.AnalyticsValues
	if err = json.Unmarshal([]byte(e.MetricsJSON), &values); err != nil {
		return false, err
	}
	n, ok := values[platform.MetricReactions]
	if !ok || n < 0 {
		return false, nil
	}
	result, err := tx.ExecContext(ctx, `INSERT INTO analytics_telegram_reactions AS current_count
 (social_account_id,message_id,reactions,occurred_at,update_id) VALUES(?,?,?,?,?)
 ON CONFLICT(social_account_id,message_id) DO UPDATE SET reactions=excluded.reactions,
 occurred_at=excluded.occurred_at, update_id=excluded.update_id
 WHERE (current_count.occurred_at,current_count.update_id)<(excluded.occurred_at,excluded.update_id)`, accountID, e.ParentReference, n, e.OccurredAt, id)
	if err != nil {
		return false, err
	}
	rows, err := result.RowsAffected()
	return rows == 1, err
}

// A reaction update can be processed before its post. Only project a reading
// once we have both, and never count an unseen or pre-activation message.
// Telegram timestamps have second precision. Keep snapshots ordered even
// when several updates share a second and their UUIDs sort out of order.
func recordTelegramExternal(ctx context.Context, tx bun.Tx, a models.SocialAccount, messageID string) error {
	_, err := tx.ExecContext(ctx, `WITH recorded AS (
 UPDATE analytics_external_posts AS e SET status='ok',error_code='',metrics_json=jsonb_build_object('reactions',t.reactions),
 last_success_at=GREATEST(t.occurred_at,e.last_success_at+interval '1 microsecond'),last_attempted_at=t.occurred_at FROM analytics_telegram_reactions AS t
 JOIN analytics_external_settings AS x ON x.social_account_id=t.social_account_id
 WHERE e.social_account_id=? AND e.workspace_id=? AND e.provider_post_id=?
 AND t.social_account_id=e.social_account_id AND t.message_id=e.provider_post_id AND t.occurred_at>=x.since_at
 AND t.occurred_at>=e.published_at AND (e.last_success_at IS NULL OR e.last_success_at<t.occurred_at
 OR e.metrics_json<>jsonb_build_object('reactions',t.reactions))
 RETURNING e.id,e.metrics_json,e.last_success_at)
 INSERT INTO analytics_external_snapshots(id,external_post_id,workspace_id,social_account_id,platform,metrics_json,captured_at)
 SELECT ?,id,?,?, 'telegram',metrics_json,last_success_at FROM recorded`, a.ID, a.WorkspaceID, messageID, uuid.NewString(), a.WorkspaceID, a.ID)
	return err
}

func (s *Service) recordTelegramRendition(ctx context.Context, tx bun.Tx, a models.SocialAccount, r *models.Rendition, e models.BotIngressEvent) error {
	var total int64
	err := tx.NewRaw(`SELECT sum(reactions) FROM analytics_telegram_reactions t WHERE social_account_id=? AND
 (message_id=? OR EXISTS (SELECT 1 FROM telegram_publish_receipts tr WHERE tr.rendition_id=? AND tr.status='accepted' AND tr.message_id=t.message_id))`, a.ID, r.ExternalID, r.ID).Scan(ctx, &total)
	if err != nil {
		return err
	}
	data, err := json.Marshal(platform.AnalyticsValues{platform.MetricReactions: total})
	if err != nil {
		return err
	}
	now := s.now().UTC()
	if err = storeRenditionAnalyticsSnapshot(ctx, tx, a, r, string(data), "{}", "telegram:"+e.ProviderEventID, now); err != nil {
		return err
	}
	return upsertState(ctx, tx, &models.AnalyticsSyncState{
		ID: stateID(subjectRendition, r.ID), WorkspaceID: a.WorkspaceID, SubjectType: subjectRendition, SubjectID: r.ID,
		SocialAccountID: a.ID, Platform: a.Platform, Status: string(platform.AnalyticsStatusOK),
		MetricsJSON: string(data), MetricMetadataJSON: "{}", LastAttemptedAt: now, LastSuccessAt: now, CreatedAt: now, UpdatedAt: now,
	})
}
