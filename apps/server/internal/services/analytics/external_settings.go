package analytics

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/weblink"
	"github.com/uptrace/bun"
)

var (
	ErrExternalUnsupported = errors.New("external post analytics unavailable")
	ErrExternalInput       = errors.New("invalid external analytics choice")
	ErrExternalLimit       = errors.New("too many pending post links")
	errExternalChanged     = errors.New("external analytics choice changed")
)

// Actor is who asks for an account's tracking. Background work has none.
type Actor = workspaceaccess.ActorFacts

type ExternalAnalyticsChange struct {
	AllowPaidReads bool `json:"allow_paid_reads,omitempty" doc:"Explicit consent to use the workspace X read budget. Required to enable tracking on direct X accounts."`
	Enabled        bool `json:"enabled"`
	Automatic      bool `json:"automatic"`
	HistoryDays    int  `json:"history_days" enum:"-1,0,30,90,365" doc:"-1 for all available history, 0 to start now, or the number of past days"`
}

type ExternalAnalyticsLink struct {
	URL    weblink.Link `json:"url"`
	Status string       `json:"status"`
}

type ExternalAnalyticsState struct {
	Metered     bool                    `json:"metered,omitempty" doc:"This account needs explicit approval for paid timeline reads and cannot track individual links."`
	UpdatesOnly bool                    `json:"updates_only,omitempty" doc:"Only new posts received through verified updates. History and tracking by URL are unavailable."`
	AccountID   string                  `json:"account_id"`
	Supported   bool                    `json:"supported"`
	Reason      string                  `json:"reason,omitempty"`
	Enabled     bool                    `json:"enabled"`
	Automatic   bool                    `json:"automatic"`
	HistoryDays int                     `json:"history_days"`
	Status      string                  `json:"status"`
	Tracked     int                     `json:"tracked"`
	Measured    int                     `json:"measured"`
	LastScanAt  *time.Time              `json:"last_scan_at,omitempty"`
	NextScanAt  *time.Time              `json:"next_scan_at,omitempty"`
	Links       []ExternalAnalyticsLink `json:"links" nullable:"false"`
}

type connectedHistory interface {
	ExternalAnalyticsSupport() platform.NativePostSupport
	ListExternalAnalyticsPosts(context.Context, platform.NativePostRequest) (platform.NativePostPage, error)
}

type externalSource struct {
	account models.SocialAccount
	adapter platform.AnalyticsAdapter
	direct  platform.NativePostReader
	managed connectedHistory
}

// collector is the workspace's own collection of an account's results, which
// runs for nobody in particular.
func collector(workspaceID string) Actor {
	return workspaceaccess.RecordAuthor("", workspaceID).WorkActor()
}

func (s *Service) externalSource(ctx context.Context, actor Actor, workspaceID, accountID string) (externalSource, string, error) {
	var src externalSource
	a := &src.account
	if err := s.db.NewSelect().Model(a).Where("id=? AND workspace_id=? AND is_active", accountID, workspaceID).
		Where("?", externalapps.SeesAccount(actor, "social_account.id")).Scan(ctx); err != nil {
		return src, "", err
	}
	if a.OAuthGrantID != "" {
		var grant models.OAuthGrant
		err := s.db.NewSelect().Model(&grant).Column("granted_scopes", "revoked_at", "validation_status").Where("id=? AND workspace_id=? AND provider=?", a.OAuthGrantID, a.WorkspaceID, a.Platform).Scan(ctx)
		if errors.Is(err, sql.ErrNoRows) || !grant.RevokedAt.IsZero() || grant.ValidationStatus == "revoked" {
			return src, "reconnect", nil
		}
		if err != nil {
			return src, "", err
		}
		a.GrantedScopes = grant.GrantedScopes
	}
	src.adapter = s.analyticsAdapter(ctx, *a)
	if src.adapter == nil {
		return src, "unsupported", nil
	}
	return s.checkExternalSource(ctx, src)
}

func (s *Service) checkExternalSource(ctx context.Context, src externalSource) (externalSource, string, error) {
	a := &src.account
	if a.Platform == "x" {
		return s.checkExternalX(ctx, src)
	}
	metrics := analyticsSupportForAccount(src.adapter, *a)
	if !metrics.Content {
		return src, "unsupported", nil
	}
	if telegramChannel(*a) {
		if !s.isProviderOperationEnabled(ctx, *a) || !s.readiness.DecideAccountOperation(ctx, *a, providerreadiness.OperationObservation, providerreadiness.ExecutionIntentProduction).Observable {
			return src, "provider_unavailable", nil
		}
		if !s.isAnalyticsEnabled(ctx, a.ID) {
			return src, "analytics_disabled", nil
		}
		return src, "", nil
	}
	sup := src.bindReader()
	if !sup.Supported {
		if a.Platform == "linkedin" && a.PublishingConnectionID == "" && !strings.HasPrefix(a.AccountID, "urn:li:organization:") {
			return src, "linkedin_member_access", nil
		}
		return src, "unsupported", nil
	}
	if len(platform.MissingAnalyticsScopes(a.GrantedScopes, sup.RequiredScopes)) > 0 || len(platform.MissingAnalyticsScopes(a.GrantedScopes, metrics.ContentRequiredScopes)) > 0 {
		return src, "reconnect", nil
	}
	if !s.isProviderOperationEnabled(ctx, *a) {
		return src, "provider_unavailable", nil
	}
	if !s.isAnalyticsEnabled(ctx, a.ID) {
		return src, "analytics_disabled", nil
	}
	return src, "", nil
}

func (s *Service) ExternalStatus(ctx context.Context, actor Actor, workspaceID, accountID string) (ExternalAnalyticsState, error) {
	if workspaceID == "" {
		return ExternalAnalyticsState{}, ErrExternalInput
	}
	src, reason, err := s.externalSource(ctx, actor, workspaceID, accountID)
	if err != nil {
		return ExternalAnalyticsState{}, err
	}
	var st ExternalAnalyticsState
	err = s.db.NewRaw(`SELECT enabled,automatic,history_days,status,last_scan_at,
  GREATEST(retry_at, LEAST(next_scan_at, recent_scan_at, story_scan_at, posts.next_measurement)) AS next_scan_at, posts.tracked, posts.measured
 FROM analytics_external_settings x
 CROSS JOIN LATERAL (
  SELECT count(*) FILTER (WHERE e.last_success_at IS NOT NULL OR NOT e.is_story OR e.published_at>?0::timestamptz) AS tracked,
   count(e.last_success_at) AS measured,
   min(e.next_sync_at) FILTER (WHERE NOT e.is_story OR e.published_at>?0::timestamptz) AS next_measurement
  FROM analytics_external_posts e WHERE e.social_account_id=x.social_account_id AND `+notDeliveredByOpenPost+`
 ) AS posts
 WHERE x.workspace_id=?1 AND x.social_account_id=?2`, s.now().Add(-24*time.Hour), workspaceID, accountID).Scan(ctx, &st)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return st, err
	}
	st.AccountID, st.Supported, st.Reason = accountID, reason == "", reason
	st.Metered = src.account.Platform == "x" && src.account.PublishingConnectionID == ""
	st.UpdatesOnly = telegramChannel(src.account)
	st.Links = []ExternalAnalyticsLink{}
	if st.UpdatesOnly && st.Enabled {
		st.Status, st.NextScanAt = "listening", nil
	}
	if !st.Enabled {
		st.Status = "off"
		st.NextScanAt = nil
		return st, nil
	}
	err = s.db.NewRaw("SELECT url,status FROM analytics_external_links WHERE social_account_id=? ORDER BY created_at DESC,id LIMIT 20", accountID).Scan(ctx, &st.Links)
	return st, err
}

func (s *Service) ConfigureExternal(ctx context.Context, actor Actor, workspaceID, accountID string, change ExternalAnalyticsChange) (ExternalAnalyticsState, error) {
	if !slices.Contains([]int{-1, 0, 30, 90, 365}, change.HistoryDays) || (!change.Enabled && change.Automatic) || (!change.Automatic && change.HistoryDays != 0) {
		return ExternalAnalyticsState{}, ErrExternalInput
	}
	return s.changeExternal(ctx, actor, workspaceID, accountID, change, "")
}

// Keep only identity parameters. The submitted URL is compared with provider
// results locally, never dereferenced or forwarded to another service.
func trackingURL(raw string) string {
	raw = strings.TrimSpace(raw)
	if len(raw) > 2000 || !platform.IsSafeContentURL(raw) {
		return ""
	}
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || u.Path == "" || u.Path == "/" {
		return ""
	}
	values := u.Query()
	for name := range values {
		switch name {
		case "v", "id", "story_fbid", "fbid", "video_id", "post_id", "photo_id", "item_id":
		default:
			values.Del(name)
		}
	}
	u.RawQuery = values.Encode()
	u.Fragment = ""
	u.ForceQuery = false
	return u.String()
}

func (s *Service) TrackExternal(ctx context.Context, actor Actor, workspaceID, accountID, raw string) (ExternalAnalyticsState, error) {
	link := trackingURL(raw)
	if link == "" {
		return ExternalAnalyticsState{}, ErrExternalInput
	}
	return s.changeExternal(ctx, actor, workspaceID, accountID, ExternalAnalyticsChange{Enabled: true}, link)
}

func (st ExternalAnalyticsState) allows(change ExternalAnalyticsChange, link string) bool {
	if st.Metered {
		return st.Supported && link == "" && change.Automatic && change.AllowPaidReads
	}
	return st.Supported && (!st.UpdatesOnly || (link == "" && change.Automatic && change.HistoryDays == 0))
}

func (s *Service) changeExternal(ctx context.Context, actor Actor, workspaceID, accountID string, change ExternalAnalyticsChange, link string) (ExternalAnalyticsState, error) {
	before, err := s.ExternalStatus(ctx, actor, workspaceID, accountID)
	if err != nil {
		return before, err
	}
	if change.Enabled && !before.allows(change, link) {
		return before, ErrExternalUnsupported
	}
	now := s.now().UTC()
	since := now.AddDate(0, 0, -change.HistoryDays)
	if change.HistoryDays == -1 {
		since = time.Unix(0, 0).UTC()
	}
	err = s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockWorkspace(ctx, tx, workspaceID); err != nil {
			return err
		}
		var active bool
		if err := tx.NewRaw("SELECT is_active FROM social_accounts WHERE workspace_id=? AND id=? AND ? FOR UPDATE", workspaceID, accountID, externalapps.SeesAccount(actor, "social_accounts.id")).Scan(ctx, &active); err != nil {
			return err
		}
		if !active {
			return sql.ErrNoRows
		}
		// Adding a single link must not opt the account into bulk discovery or
		// widen an existing account's chosen history window.
		update := `automatic=excluded.automatic,history_days=excluded.history_days,since_at=excluded.since_at,
      cycle_at=excluded.cycle_at,page_cursor='',full_scan=false,recent_scan_at=NULL,story_scan_at=NULL,story_cursor=''
    WHERE (x.enabled,x.automatic,x.history_days) IS DISTINCT FROM
    (excluded.enabled,excluded.automatic,excluded.history_days)`
		if link != "" {
			update = "automatic=x.automatic"
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO analytics_external_settings AS x
    (workspace_id,social_account_id,generation,enabled,automatic,history_days,since_at,cycle_at,next_scan_at)
    VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(social_account_id) DO UPDATE SET generation=excluded.generation, enabled=excluded.enabled,
      next_scan_at=excluded.next_scan_at,
      status=CASE WHEN x.retry_at>excluded.next_scan_at THEN x.status ELSE 'pending' END,
      `+update,
			workspaceID, accountID, uuid.NewString(), change.Enabled, change.Automatic, change.HistoryDays, since, now, now)
		if err != nil {
			return err
		}
		if !change.Enabled {
			_, err = tx.ExecContext(ctx, "DELETE FROM analytics_external_links WHERE social_account_id=? AND status='pending'", accountID)
			return err
		}
		if before.UpdatesOnly {
			return nil
		}
		if link != "" {
			if err := queueExternalLink(ctx, tx, accountID, link, now); err != nil {
				return err
			}
		}
		_, err = enqueueExternalJob(ctx, tx, accountID, now)
		return err
	})
	if err != nil {
		return before, err
	}
	return s.ExternalStatus(ctx, actor, workspaceID, accountID)
}

func queueExternalLink(ctx context.Context, tx bun.Tx, accountID, link string, now time.Time) error {
	var pending int
	if err := tx.NewRaw("SELECT count(*) FROM analytics_external_links WHERE social_account_id=? AND status='pending' AND url<>?", accountID, link).Scan(ctx, &pending); err != nil {
		return err
	}
	if pending >= 20 {
		return ErrExternalLimit
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO analytics_external_links AS l (id,social_account_id,url,created_at,needs_rescan)
 SELECT ?,social_account_id,?,?,page_cursor<>'' FROM analytics_external_settings WHERE social_account_id=?
 ON CONFLICT (social_account_id,url) DO UPDATE SET status='pending',created_at=excluded.created_at,needs_rescan=excluded.needs_rescan`, uuid.NewString(), link, now, accountID)
	return err
}

func enqueueExternalJob(ctx context.Context, db bun.IDB, accountID string, now time.Time) (bool, error) {
	payload, err := json.Marshal(struct {
		AccountID string `json:"account_id"`
	}{accountID})
	if err != nil {
		return false, err
	}
	_, ok, err := jobregistry.Enqueue(ctx, db, jobregistry.Spec{Type: JobTypeExternalSync, Payload: string(payload), RunAt: now, Coalesce: true, Identity: jobregistry.Identity{ScopeID: accountID, DedupeKey: "external"}})
	return ok, err
}

func (s *Service) enqueueExternal(ctx context.Context, workspaceID string, now time.Time, force bool) (int, error) {
	var ids []string
	err := s.db.NewRaw(`SELECT x.social_account_id FROM analytics_external_settings x JOIN social_accounts a ON a.id=x.social_account_id
 WHERE x.workspace_id=? AND a.is_active AND a.platform<>'telegram' AND x.enabled AND (x.retry_at IS NULL OR x.retry_at<=?) AND (? OR LEAST(x.next_scan_at,x.recent_scan_at,x.story_scan_at)<=? OR EXISTS(
 SELECT 1 FROM analytics_external_posts e WHERE e.social_account_id=x.social_account_id AND e.next_sync_at<=? AND (NOT e.is_story OR e.published_at>?)
 AND `+notDeliveredByOpenPost+`))`, workspaceID, now, force, now, now, now.Add(-24*time.Hour)).Scan(ctx, &ids)
	if err != nil {
		return 0, err
	}
	var combined error
	count := 0
	for _, id := range ids {
		ok, err := enqueueExternalJob(ctx, s.db, id, now)
		if err != nil {
			combined = errors.Join(combined, err)
		} else if ok {
			count++
		}
	}
	return count, combined
}

func (src *externalSource) bindReader() platform.NativePostSupport {
	a := src.account
	if a.PublishingConnectionID != "" {
		src.managed, _ = src.adapter.(connectedHistory)
		if src.managed == nil {
			return platform.NativePostSupport{}
		}
		return src.managed.ExternalAnalyticsSupport()
	}
	src.direct, _ = src.adapter.(platform.NativePostReader)
	if src.direct == nil {
		return platform.NativePostSupport{}
	}
	if resolver, ok := src.direct.(platform.AccountNativePostSupportResolver); ok {
		return resolver.ResolveAccountNativePostSupport(platform.NativePostAccountContext{AccountID: a.AccountID, GrantedScopes: a.GrantedScopes})
	}
	return src.direct.NativePostSupport()
}

// Only a first connection can request the default. An explicit setting (even
// "off") always wins over a delayed or retried connection job.
func (s *Service) startExternalOnConnect(ctx context.Context, id string) error {
	var workspaceID string
	err := s.db.NewRaw("SELECT workspace_id FROM social_accounts WHERE id=? AND is_active AND platform NOT IN ('x','telegram')", id).Scan(ctx, &workspaceID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	_, reason, err := s.externalSource(ctx, collector(workspaceID), workspaceID, id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil || reason != "" {
		return err
	}
	now := s.now().UTC()
	_, err = s.db.ExecContext(ctx, `INSERT INTO analytics_external_settings
 (workspace_id,social_account_id,generation,enabled,automatic,history_days,since_at,cycle_at,next_scan_at)
 SELECT workspace_id,id,?,true,true,90,?,?,? FROM social_accounts WHERE id=? AND workspace_id=? AND is_active
 ON CONFLICT (social_account_id) DO NOTHING`, uuid.NewString(), now.AddDate(0, 0, -90), now, now, id, workspaceID)
	return err
}
