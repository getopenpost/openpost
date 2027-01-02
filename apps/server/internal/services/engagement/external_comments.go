package engagement

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/inboxactivity"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/zernio"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/ownpostidentity"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/textutil"
	"github.com/openpost/backend/internal/weblink"
	"github.com/uptrace/bun"
)

const (
	zernioCommentHourlyBudget              = 1500
	externalDiscoveryCadence               = 15 * time.Minute
	maxExternalPostSyncsPerAccountPerSweep = 5
	maxYouTubeExternalPostSyncsPerSweep    = 2
	maxDirectExternalDiscoveryPosts        = 15
	maxYouTubeExternalDiscoveryPosts       = 5
	maxZernioDiscoveryPagesPerRun          = 3
	maxExternalReplyFeedPagesPerRun        = 3
	zernioBudgetExhaustedMessage           = "Comment collection reached the hourly read budget. OpenPost will resume next hour."
)

var (
	// ErrExternalCommentsUnsupported reports that an account cannot collect
	// comments on posts published outside OpenPost.
	ErrExternalCommentsUnsupported = errors.New("external post comments are not supported for this account")

	// errExternalPublishPending defers Zernio webhook intake for an unknown
	// post while an OpenPost publish on the same account is still reconciling.
	errExternalPublishPending = errors.New("external comment deferred while OpenPost publish is pending")

	// errExternalDiscoveryCursorLoop signals a repeated pagination cursor during
	// external comment discovery so the stuck cursor can be reset cleanly.
	errExternalDiscoveryCursorLoop = errors.New("provider repeated external reply feed cursor")
)

func mintExternalDiscoveryGeneration(settingGen int64) string {
	return fmt.Sprintf("%d:%s", settingGen, uuid.NewString())
}

func externalDiscoveryGenerationMatchesSetting(generation string, settingGen int64) bool {
	prefix := strconv.FormatInt(settingGen, 10) + ":"
	return strings.HasPrefix(generation, prefix) && len(generation) > len(prefix)
}

func authorityMatches(current, expected activityAuthority) bool {
	return current.Account.OAuthGrantID == expected.Account.OAuthGrantID &&
		current.GrantConsentedAt.Equal(expected.GrantConsentedAt) &&
		current.FeatureDecidedAt.Equal(expected.FeatureDecidedAt) &&
		current.Account.GrantedScopes == expected.Account.GrantedScopes &&
		current.Account.PublishingConnectionID == expected.Account.PublishingConnectionID
}

func shouldResetExternalDiscoveryCursor(failure error, hasCursor bool) bool {
	if !hasCursor {
		return false
	}
	if errors.Is(failure, errExternalDiscoveryCursorLoop) {
		return true
	}
	var providerErr *platform.HTTPError
	if errors.As(failure, &providerErr) {
		switch providerErr.StatusCode {
		case http.StatusBadRequest, http.StatusNotFound, http.StatusGone:
			return true
		}
	}
	return false
}

// ExternalCommentSupport describes whether an account can collect comments on
// posts published outside OpenPost and whether new accounts default it on.
type ExternalCommentSupport struct {
	Supported            bool   `json:"supported"`
	DefaultEnabledForNew bool   `json:"default_enabled_for_new"`
	Reason               string `json:"reason,omitempty"`
}

// ExternalCommentSettingState combines capability support with the stored and
// effective external-comment intake state for one social account.
type ExternalCommentSettingState struct {
	SocialAccountID  string                 `json:"social_account_id"`
	Support          ExternalCommentSupport `json:"support"`
	StoredExists     bool                   `json:"stored_exists"`
	Enabled          bool                   `json:"enabled"`
	EnabledAt        time.Time              `json:"enabled_at,omitempty,omitzero"`
	Generation       int64                  `json:"generation"`
	EffectiveEnabled bool                   `json:"effective_enabled"`
}

type externalPostSyncJob struct {
	ID         string `json:"id"`
	Generation int64  `json:"generation,omitempty"`
}

type zernioCommentedPostsReader interface {
	ListCommentedPosts(context.Context, time.Time, string) (zernio.CommentedPostsPage, error)
}

// externalCommentsSupport reports whether external-post comment intake is
// supported for account and its default opt-in posture for newly connected
// accounts.
func (s *Service) externalCommentsSupport(ctx context.Context, db bun.IDB, account models.SocialAccount) ExternalCommentSupport {
	if account.PublishingConnectionID != "" {
		features := s.ConnectionFeatures.For(account)
		if features == nil || !features.EngagementSupport().Enabled {
			return ExternalCommentSupport{Supported: false, Reason: "external_comments_unsupported"}
		}
		if account.Platform == "linkedin" && strings.HasPrefix(account.AccountID, "urn:li:person:") {
			return ExternalCommentSupport{Supported: false, Reason: "linkedin_personal_external_unsupported"}
		}
		if account.Platform == "x" {
			return ExternalCommentSupport{Supported: true, DefaultEnabledForNew: false}
		}
		return ExternalCommentSupport{Supported: true, DefaultEnabledForNew: true}
	}

	if account.Platform == "x" {
		return ExternalCommentSupport{Supported: false, Reason: "x_external_unsupported"}
	}
	adapter := s.adapterWithDB(ctx, db, account)
	if adapter == nil || !adapter.EngagementSupport().Enabled {
		return ExternalCommentSupport{Supported: false, Reason: "external_comments_unsupported"}
	}
	if _, ok := adapter.(platform.CommentAdapter); !ok {
		return ExternalCommentSupport{Supported: false, Reason: "external_comments_unsupported"}
	}
	hasReplyFeed := externalReplyActivityAdapter(adapter) != nil
	hasNativeReader := nativePostReaderSupported(account, adapter)
	if !hasReplyFeed && !hasNativeReader {
		return ExternalCommentSupport{Supported: false, Reason: "external_comments_unsupported"}
	}
	return ExternalCommentSupport{
		Supported:            true,
		DefaultEnabledForNew: account.Platform != "youtube",
	}
}

func externalReplyActivityAdapter(adapter platform.EngagementAdapter) platform.ExternalReplyActivityAdapter {
	if ext, ok := adapter.(platform.ExternalReplyActivityAdapter); ok && ext.SupportsExternalReplyFeed() {
		return ext
	}
	return nil
}

func nativePostReaderSupported(account models.SocialAccount, adapter platform.EngagementAdapter) bool {
	reader, ok := adapter.(platform.NativePostReader)
	if !ok {
		return false
	}
	if resolver, ok := adapter.(platform.AccountNativePostSupportResolver); ok {
		return resolver.ResolveAccountNativePostSupport(platform.NativePostAccountContext{
			AccountID:     account.AccountID,
			GrantedScopes: account.GrantedScopes,
		}).Supported
	}
	return reader.NativePostSupport().Supported
}

func (s *Service) isEngagementEnabledWithDB(ctx context.Context, db bun.IDB, accountID string) (bool, error) {
	return engagementEnabled(ctx, db, s.featureGate, accountID)
}

// engagementEnabled reads the setting through db, so a transaction keeps to its
// own connection.
func engagementEnabled(ctx context.Context, db bun.IDB, gate FeatureGate, accountID string) (bool, error) {
	if gate == nil {
		return false, nil
	}
	if scoped, ok := gate.(interface {
		IsEffectiveEnabledWithDB(context.Context, bun.IDB, string, string) (bool, error)
	}); ok {
		return scoped.IsEffectiveEnabledWithDB(ctx, db, accountID, "engagement")
	}
	return gate.IsEffectiveEnabled(ctx, accountID, "engagement")
}

// GetExternalCommentSettings returns support and stored setting state for the
// requested accounts in workspaceID (or all active accounts when accountIDs is
// empty).
func (s *Service) GetExternalCommentSettings(ctx context.Context, workspaceID string, accountIDs []string) (map[string]ExternalCommentSettingState, error) {
	result := make(map[string]ExternalCommentSettingState)
	if strings.TrimSpace(workspaceID) == "" {
		return result, nil
	}
	var accounts []models.SocialAccount
	query := s.db.NewSelect().Model(&accounts).Where("workspace_id = ?", workspaceID)
	if len(accountIDs) > 0 {
		query = query.Where("id IN (?)", bun.List(accountIDs))
	} else {
		query = query.Where("is_active = ?", true)
	}
	if err := query.Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("load external comment accounts: %w", err)
	}
	if len(accounts) == 0 {
		return result, nil
	}
	ids := make([]string, 0, len(accounts))
	for _, account := range accounts {
		ids = append(ids, account.ID)
	}
	var stored []models.AccountExternalCommentSetting
	if err := s.db.NewSelect().Model(&stored).
		Where("workspace_id = ? AND social_account_id IN (?)", workspaceID, bun.List(ids)).
		Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("load external comment settings: %w", err)
	}
	byAccount := make(map[string]models.AccountExternalCommentSetting, len(stored))
	for _, row := range stored {
		byAccount[row.SocialAccountID] = row
	}
	listing := *s
	listing.Adapters = s.Adapters.ForListing(ctx, s.db, slices.Values(accounts))
	for _, account := range accounts {
		support := listing.externalCommentsSupport(ctx, s.db, account)
		row, storedExists := byAccount[account.ID]
		engagementOn := account.IsActive && s.isEngagementEnabled(ctx, account.ID)
		result[account.ID] = ExternalCommentSettingState{
			SocialAccountID:  account.ID,
			Support:          support,
			StoredExists:     storedExists,
			Enabled:          row.Enabled,
			EnabledAt:        row.EnabledAt,
			Generation:       row.Generation,
			EffectiveEnabled: engagementOn && support.Supported && row.Enabled,
		}
	}
	return result, nil
}

func nextExternalCommentSetting(
	existing models.AccountExternalCommentSetting,
	exists bool,
	account models.SocialAccount,
	actorUserID string,
	enabled bool,
	now time.Time,
) (models.AccountExternalCommentSetting, bool) {
	generation := int64(1)
	var enabledAt time.Time
	transitionedToEnabled := false
	if exists {
		generation = max(existing.Generation, int64(1))
		if existing.Enabled != enabled {
			generation++
		}
		enabledAt = existing.EnabledAt
		if enabled && !existing.Enabled {
			enabledAt = now
			transitionedToEnabled = true
		}
	} else if enabled {
		enabledAt = now
		transitionedToEnabled = true
	}
	return models.AccountExternalCommentSetting{
		SocialAccountID: account.ID,
		WorkspaceID:     account.WorkspaceID,
		Enabled:         enabled,
		EnabledAt:       enabledAt,
		Generation:      generation,
		DecidedByUserID: strings.TrimSpace(actorUserID),
		UpdatedAt:       now,
	}, transitionedToEnabled
}

func (s *Service) syncExternalDiscoveryOnToggleTx(
	txCtx context.Context,
	tx bun.Tx,
	account models.SocialAccount,
	setting models.AccountExternalCommentSetting,
	enabled, transitionedToEnabled, engagementOn bool,
	now time.Time,
) error {
	if transitionedToEnabled && engagementOn {
		syncState, err := s.prepareExternalDiscoveryStateTx(txCtx, tx, account, setting, true)
		if err != nil && !errors.Is(err, errActivityInactive) {
			return err
		}
		if err == nil && syncState.Status != "permission_required" {
			payload, _ := json.Marshal(accountActivityJob{
				AccountID:  account.ID,
				Feed:       platform.AccountActivityFeedExternalComments,
				Generation: syncState.Generation,
			})
			if _, _, err := jobregistry.Enqueue(txCtx, tx, jobregistry.Spec{
				Type:     jobregistry.TypeEngagementAccountSync,
				Payload:  string(payload),
				RunAt:    now,
				Identity: jobregistry.Identity{ScopeID: account.WorkspaceID},
				Coalesce: true,
			}); err != nil {
				return fmt.Errorf("enqueue initial external comments discovery: %w", err)
			}
		}
		return nil
	}
	if !enabled {
		if _, err := tx.NewUpdate().Model((*models.EngagementAccountSyncState)(nil)).
			Set("status = 'disabled'").
			Set("generation = ?", mintExternalDiscoveryGeneration(setting.Generation)).
			Set("updated_at = ?", now).
			Where("social_account_id = ? AND feed = ?", account.ID, platform.AccountActivityFeedExternalComments).
			Exec(txCtx); err != nil {
			return fmt.Errorf("disable external comments discovery state: %w", err)
		}
	}
	return nil
}

// SetExternalCommentSetting toggles external-post comment collection for one
// active social account. Enabling bumps generation on transition, preserves
// enabled_at when already enabled, and enqueues initial discovery when
// engagement is active.
func (s *Service) SetExternalCommentSetting(ctx context.Context, workspaceID, accountID, actorUserID string, enabled bool) (ExternalCommentSettingState, error) {
	var state ExternalCommentSettingState
	err := s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockWorkspace(txCtx, tx, workspaceID); err != nil {
			return err
		}
		var account models.SocialAccount
		if err := tx.NewSelect().Model(&account).
			Where("id = ? AND workspace_id = ? AND is_active = ?", accountID, workspaceID, true).
			Scan(txCtx); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return ErrNotFound
			}
			return fmt.Errorf("load social account: %w", err)
		}
		support := s.externalCommentsSupport(txCtx, tx, account)
		if enabled && !support.Supported {
			return ErrExternalCommentsUnsupported
		}

		var existing models.AccountExternalCommentSetting
		exists := true
		if err := tx.NewSelect().Model(&existing).Where("social_account_id = ?", account.ID).Scan(txCtx); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				exists = false
			} else {
				return fmt.Errorf("load external comment setting: %w", err)
			}
		}

		now := s.now()
		setting, transitionedToEnabled := nextExternalCommentSetting(existing, exists, account, actorUserID, enabled, now)
		if _, err := tx.NewInsert().Model(&setting).
			On("CONFLICT (social_account_id) DO UPDATE").
			Set("workspace_id = EXCLUDED.workspace_id").
			Set("enabled = EXCLUDED.enabled").
			Set("enabled_at = EXCLUDED.enabled_at").
			Set("generation = EXCLUDED.generation").
			Set("decided_by_user_id = EXCLUDED.decided_by_user_id").
			Set("updated_at = EXCLUDED.updated_at").
			Exec(txCtx); err != nil {
			return fmt.Errorf("save external comment setting: %w", err)
		}

		engagementOn, err := s.isEngagementEnabledWithDB(txCtx, tx, account.ID)
		if err != nil {
			return err
		}
		if err := s.syncExternalDiscoveryOnToggleTx(txCtx, tx, account, setting, enabled, transitionedToEnabled, engagementOn, now); err != nil {
			return err
		}

		state = ExternalCommentSettingState{
			SocialAccountID:  account.ID,
			Support:          support,
			StoredExists:     true,
			Enabled:          setting.Enabled,
			EnabledAt:        setting.EnabledAt,
			Generation:       setting.Generation,
			EffectiveEnabled: engagementOn && support.Supported && setting.Enabled,
		}
		return nil
	})
	return state, err
}

func (s *Service) isExternalCommentsEffective(ctx context.Context, db bun.IDB, account models.SocialAccount) (models.AccountExternalCommentSetting, bool, error) {
	if !account.IsActive {
		return models.AccountExternalCommentSetting{}, false, nil
	}
	engagementOn, err := s.isEngagementEnabledWithDB(ctx, db, account.ID)
	if err != nil || !engagementOn {
		return models.AccountExternalCommentSetting{}, false, err
	}
	if !s.externalCommentsSupport(ctx, db, account).Supported {
		return models.AccountExternalCommentSetting{}, false, nil
	}
	var setting models.AccountExternalCommentSetting
	err = db.NewSelect().Model(&setting).Where("social_account_id = ?", account.ID).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return models.AccountExternalCommentSetting{}, false, nil
	}
	if err != nil {
		return models.AccountExternalCommentSetting{}, false, fmt.Errorf("load external comment setting: %w", err)
	}
	return setting, setting.Enabled, nil
}

func zernioBudgetKey(account models.SocialAccount) string {
	if account.InstanceManaged() {
		return "instance"
	}
	return "conn:" + account.PublishingConnectionID
}

func zernioNextHour(now time.Time) time.Time {
	return now.UTC().Truncate(time.Hour).Add(time.Hour)
}

func (s *Service) reserveZernioCommentRead(ctx context.Context, account models.SocialAccount) (bool, error) {
	now := s.now().UTC()
	windowStart := now.Truncate(time.Hour)
	key := zernioBudgetKey(account)
	result, err := s.db.ExecContext(ctx, `
INSERT INTO zernio_comment_read_budgets (budget_key, window_start, requests_used, updated_at)
VALUES (?, ?, 1, ?)
ON CONFLICT (budget_key, window_start) DO UPDATE SET
  requests_used = zernio_comment_read_budgets.requests_used + EXCLUDED.requests_used,
  updated_at = EXCLUDED.updated_at
WHERE zernio_comment_read_budgets.requests_used + EXCLUDED.requests_used <= ?
`, key, windowStart, now, zernioCommentHourlyBudget)
	if err != nil {
		return false, fmt.Errorf("reserve zernio comment read budget: %w", err)
	}
	rows, err := result.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("inspect zernio comment read budget reservation: %w", err)
	}
	return rows > 0, nil
}

func (s *Service) refreshExternalComments(ctx context.Context, actor Actor, workspaceID string, force bool) (int, error) {
	var accounts []models.SocialAccount
	if err := s.db.NewSelect().
		Model(&accounts).
		Join("JOIN account_external_comment_settings AS ecs ON ecs.social_account_id = social_account.id").
		Where("social_account.workspace_id = ? AND social_account.is_active = ? AND ecs.enabled = ?", workspaceID, true, true).
		Where("?", externalapps.SeesAccount(actor, "social_account.id")).
		Order("social_account.id ASC").
		Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return 0, nil
		}
		return 0, err
	}
	if len(accounts) == 0 {
		return 0, nil
	}

	now := s.now()
	queued := 0
	var combined error
	for _, account := range accounts {
		n, err := s.refreshAccountExternalComments(ctx, workspaceID, account, force, now)
		queued += n
		if err != nil {
			combined = errors.Join(combined, err)
		}
	}
	return queued, combined
}

func (s *Service) refreshAccountExternalComments(
	ctx context.Context,
	workspaceID string,
	account models.SocialAccount,
	force bool,
	now time.Time,
) (int, error) {
	setting, effective, err := s.isExternalCommentsEffective(ctx, s.db, account)
	if err != nil || !effective {
		return 0, err
	}

	discoveryState, err := s.prepareExternalDiscoveryState(ctx, account, setting, force)
	if errors.Is(err, errActivityInactive) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}

	queued := 0
	var combined error
	dueForDiscovery := discoveryState.NextSyncAt.IsZero() || !discoveryState.NextSyncAt.After(now)
	if discoveryState.Status != "permission_required" && (dueForDiscovery || (force && discoveryState.Status != "budget_exhausted")) {
		payload, _ := json.Marshal(accountActivityJob{
			AccountID:  account.ID,
			Feed:       platform.AccountActivityFeedExternalComments,
			Generation: discoveryState.Generation,
		})
		inserted, enqueueErr := s.enqueue(ctx, workspaceID, jobregistry.TypeEngagementAccountSync, string(payload), now)
		if enqueueErr != nil {
			combined = errors.Join(combined, enqueueErr)
		} else if inserted {
			queued++
		}
	}

	postQueued, postErr := s.enqueueDueExternalPosts(ctx, workspaceID, account, setting.Generation, force, now)
	return queued + postQueued, errors.Join(combined, postErr)
}

func (s *Service) enqueueDueExternalPosts(
	ctx context.Context,
	workspaceID string,
	account models.SocialAccount,
	generation int64,
	force bool,
	now time.Time,
) (int, error) {
	limit := maxExternalPostSyncsPerAccountPerSweep
	if account.PublishingConnectionID == "" && account.Platform == "youtube" {
		limit = maxYouTubeExternalPostSyncsPerSweep
	}
	var duePosts []models.ExternalPostEngagementSyncState
	query := s.db.NewSelect().
		Model(&duePosts).
		Where("workspace_id = ? AND social_account_id = ?", workspaceID, account.ID)
	if force {
		query = query.Where("(status NOT IN ('permission_required', 'budget_exhausted') OR next_sync_at IS NULL OR next_sync_at <= ?)", now)
	} else {
		query = query.Where("(next_sync_at IS NULL OR next_sync_at <= ?)", now)
	}
	if err := query.
		OrderExpr("last_attempted_at ASC NULLS FIRST, created_at ASC").
		Limit(int64(limit)).
		Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return 0, err
	}
	queued := 0
	var combined error
	for _, postState := range duePosts {
		payload, _ := json.Marshal(externalPostSyncJob{
			ID:         postState.ID,
			Generation: generation,
		})
		inserted, enqueueErr := s.enqueue(ctx, workspaceID, JobTypeEngagementExternalSync, string(payload), now)
		if enqueueErr != nil {
			combined = errors.Join(combined, enqueueErr)
			continue
		}
		if inserted {
			queued++
		}
	}
	return queued, combined
}

func (s *Service) prepareExternalDiscoveryState(
	ctx context.Context,
	account models.SocialAccount,
	setting models.AccountExternalCommentSetting,
	force bool,
) (models.EngagementAccountSyncState, error) {
	var state models.EngagementAccountSyncState
	err := s.db.RunInTx(ctx, nil, func(txCtx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockWorkspace(txCtx, tx, account.WorkspaceID); err != nil {
			return err
		}
		var err error
		state, err = s.prepareExternalDiscoveryStateTx(txCtx, tx, account, setting, force)
		return err
	})
	return state, err
}

func (s *Service) prepareExternalDiscoveryStateTx(
	ctx context.Context,
	tx bun.Tx,
	account models.SocialAccount,
	setting models.AccountExternalCommentSetting,
	force bool,
) (models.EngagementAccountSyncState, error) {
	var state models.EngagementAccountSyncState
	authority, err := s.loadActivityAuthority(ctx, tx, account.ID)
	if err != nil {
		return state, err
	}
	err = tx.NewSelect().Model(&state).
		Where("social_account_id = ? AND feed = ?", account.ID, platform.AccountActivityFeedExternalComments).
		Scan(ctx)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return state, err
	}
	if !externalDiscoveryGenerationMatchesSetting(state.Generation, setting.Generation) || activityGrantChanged(state, authority) {
		state.Generation = mintExternalDiscoveryGeneration(setting.Generation)
		state.Cursor, state.CycleStartedAt, state.PendingWatermark, state.Watermark = "", time.Time{}, time.Time{}, time.Time{}
		state.NextSyncAt = time.Time{}
		state.Status, state.ErrorCode, state.ErrorMessage = "pending", "", ""
	}
	state.SocialAccountID = account.ID
	state.WorkspaceID = account.WorkspaceID
	state.Platform = account.Platform
	state.Feed = platform.AccountActivityFeedExternalComments
	state.GrantID = authority.Account.OAuthGrantID
	state.GrantConsentedAt = authority.GrantConsentedAt
	state.FeatureDecidedAt = authority.FeatureDecidedAt

	hasScopes := s.hasExternalDiscoveryScopes(ctx, tx, authority.Account)
	if state.Status == "permission_required" && hasScopes && (state.ErrorCode == "missing_scope" || force || !state.NextSyncAt.After(s.now())) {
		state.Status, state.ErrorCode, state.ErrorMessage = "pending", "", ""
		state.NextSyncAt = time.Time{}
	}
	if !hasScopes {
		state.Status = "permission_required"
		state.ErrorCode = "missing_scope"
		state.ErrorMessage = "Reconnect this account and grant access to external post comments."
	}
	state.UpdatedAt = s.now()
	_, err = tx.NewInsert().Model(&state).On("CONFLICT (social_account_id, feed) DO UPDATE").
		Set("generation = EXCLUDED.generation").
		Set("grant_id = EXCLUDED.grant_id").
		Set("grant_consented_at = EXCLUDED.grant_consented_at").
		Set("feature_decided_at = EXCLUDED.feature_decided_at").
		Set("cursor = EXCLUDED.cursor").
		Set("cycle_started_at = EXCLUDED.cycle_started_at").
		Set("watermark = EXCLUDED.watermark").
		Set("pending_watermark = EXCLUDED.pending_watermark").
		Set("status = EXCLUDED.status").
		Set("error_code = EXCLUDED.error_code").
		Set("error_message = EXCLUDED.error_message").
		Set("next_sync_at = EXCLUDED.next_sync_at").
		Set("updated_at = EXCLUDED.updated_at").
		Exec(ctx)
	return state, err
}

func (s *Service) hasExternalDiscoveryScopes(ctx context.Context, db bun.IDB, account models.SocialAccount) bool {
	if account.PublishingConnectionID != "" {
		return true
	}
	adapter := s.adapterWithDB(ctx, db, account)
	if adapter == nil {
		return false
	}
	if missing := platform.MissingAnalyticsScopes(account.GrantedScopes, adapter.EngagementSupport().RequiredScopes); len(missing) > 0 {
		return false
	}
	if extReply := externalReplyActivityAdapter(adapter); extReply != nil {
		for _, sup := range extReply.AccountActivitySupport() {
			if !sup.HasRequiredScopes(account.GrantedScopes) {
				return false
			}
		}
		return true
	}
	if reader, ok := adapter.(platform.NativePostReader); ok {
		var support platform.NativePostSupport
		if resolver, ok := adapter.(platform.AccountNativePostSupportResolver); ok {
			support = resolver.ResolveAccountNativePostSupport(platform.NativePostAccountContext{
				AccountID:     account.AccountID,
				GrantedScopes: account.GrantedScopes,
			})
		} else {
			support = reader.NativePostSupport()
		}
		if !support.Supported {
			return false
		}
		if len(platform.MissingAnalyticsScopes(account.GrantedScopes, support.RequiredScopes)) > 0 {
			return false
		}
	}
	return true
}

func (s *Service) verifyExternalCommentTxFence(
	ctx context.Context,
	tx bun.Tx,
	authority activityAuthority,
	expectedGeneration int64,
) (activityAuthority, models.AccountExternalCommentSetting, error) {
	if err := organizationguard.LockWorkspace(ctx, tx, authority.Account.WorkspaceID); err != nil {
		return activityAuthority{}, models.AccountExternalCommentSetting{}, err
	}
	if err := providerwrite.RequireCurrentJobExecution(ctx, tx, ""); err != nil {
		return activityAuthority{}, models.AccountExternalCommentSetting{}, errActivityChanged
	}
	currentAuthority, err := s.loadActivityAuthority(ctx, tx, authority.Account.ID)
	if err != nil || !authorityMatches(currentAuthority, authority) {
		return activityAuthority{}, models.AccountExternalCommentSetting{}, errActivityChanged
	}
	currentSetting, effective, err := s.isExternalCommentsEffective(ctx, tx, currentAuthority.Account)
	if err != nil {
		return activityAuthority{}, models.AccountExternalCommentSetting{}, err
	}
	if !effective || currentSetting.Generation != expectedGeneration {
		return activityAuthority{}, models.AccountExternalCommentSetting{}, errActivityChanged
	}
	return currentAuthority, currentSetting, nil
}

func loadFencedExternalDiscoveryStateTx(
	ctx context.Context,
	tx bun.Tx,
	accountID, genToken string,
	currentAuthority activityAuthority,
) (models.EngagementAccountSyncState, error) {
	var currentState models.EngagementAccountSyncState
	if err := tx.NewSelect().Model(&currentState).
		Where("social_account_id = ? AND feed = ?", accountID, platform.AccountActivityFeedExternalComments).
		Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return models.EngagementAccountSyncState{}, errActivityChanged
		}
		return models.EngagementAccountSyncState{}, err
	}
	if currentState.Generation != genToken || activityGrantChanged(currentState, currentAuthority) {
		return models.EngagementAccountSyncState{}, errActivityChanged
	}
	return currentState, nil
}

func (s *Service) notifyExternalCommentIfLiveTx(
	ctx context.Context,
	tx bun.Tx,
	account models.SocialAccount,
	item models.EngagementItem,
	backfilled, isNew, deleted bool,
) error {
	if backfilled || !isNew || deleted || item.ID == "" || s.notifications == nil {
		return nil
	}
	return s.notifyAccountActivity(ctx, tx, account, item)
}

func (s *Service) resolveExternalDiscoveryGeneration(
	ctx context.Context,
	authority activityAuthority,
	setting models.AccountExternalCommentSetting,
	requestedGen string,
) (string, bool, error) {
	var state models.EngagementAccountSyncState
	err := s.db.NewSelect().Model(&state).
		Where("social_account_id = ? AND feed = ?", authority.Account.ID, platform.AccountActivityFeedExternalComments).
		Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		if requestedGen != "" {
			return "", false, nil
		}
		state, err = s.prepareExternalDiscoveryState(ctx, authority.Account, setting, false)
		if errors.Is(err, errActivityInactive) {
			return "", false, nil
		}
	}
	if err != nil {
		return "", false, err
	}

	if requestedGen == "" {
		if !externalDiscoveryGenerationMatchesSetting(state.Generation, setting.Generation) || activityGrantChanged(state, authority) {
			state, err = s.prepareExternalDiscoveryState(ctx, authority.Account, setting, false)
			if errors.Is(err, errActivityInactive) {
				return "", false, nil
			}
			if err != nil {
				return "", false, err
			}
		}
		return state.Generation, true, nil
	}
	if state.Generation != requestedGen ||
		!externalDiscoveryGenerationMatchesSetting(requestedGen, setting.Generation) ||
		activityGrantChanged(state, authority) {
		return "", false, nil
	}
	return requestedGen, true, nil
}

func (s *Service) syncExternalCommentsDiscovery(ctx context.Context, input accountActivityJob) error {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()

	if err := providerwrite.RequireCurrentJobExecution(ctx, s.db, ""); err != nil {
		return nil
	}
	authority, err := s.loadActivityAuthority(ctx, s.db, input.AccountID)
	if errors.Is(err, errActivityInactive) {
		return nil
	}
	if err != nil {
		return err
	}
	setting, effective, err := s.isExternalCommentsEffective(ctx, s.db, authority.Account)
	if err != nil || !effective {
		return err
	}

	genToken, ok, err := s.resolveExternalDiscoveryGeneration(ctx, authority, setting, input.Generation)
	if err != nil || !ok {
		return err
	}

	ownIDs, err := ownpostidentity.LoadPublishedIDs(ctx, s.db, authority.Account)
	if err != nil {
		return err
	}

	if authority.Account.PublishingConnectionID != "" {
		return s.syncZernioExternalDiscovery(ctx, authority, setting, genToken, ownIDs)
	}
	adapter := s.adapter(ctx, authority.Account)
	if extReply := externalReplyActivityAdapter(adapter); extReply != nil {
		return s.syncDirectExternalReplyFeed(ctx, authority, setting, genToken, extReply, ownIDs)
	}
	if reader, ok := adapter.(platform.NativePostReader); ok {
		return s.syncDirectNativePostDiscovery(ctx, authority, setting, genToken, reader, ownIDs)
	}
	return nil
}

func (s *Service) syncZernioExternalDiscovery(
	ctx context.Context,
	authority activityAuthority,
	setting models.AccountExternalCommentSetting,
	genToken string,
	ownIDs map[string]struct{},
) error {
	reader, ok := s.ConnectionFeatures.For(authority.Account).(zernioCommentedPostsReader)
	if !ok || reader == nil {
		return nil
	}

	now := s.now()
	since := now.AddDate(0, 0, -30)
	cursor := ""
	seenCursors := make(map[string]bool)

	for pageIdx := range maxZernioDiscoveryPagesPerRun {
		nextCursor, done, err := s.runZernioDiscoveryPage(ctx, reader, authority, setting, genToken, ownIDs, since, cursor, pageIdx, seenCursors, now)
		if err != nil || done {
			return err
		}
		cursor = nextCursor
	}
	return nil
}

func (s *Service) runZernioDiscoveryPage(
	ctx context.Context,
	reader zernioCommentedPostsReader,
	authority activityAuthority,
	setting models.AccountExternalCommentSetting,
	genToken string,
	ownIDs map[string]struct{},
	since time.Time,
	cursor string,
	pageIdx int,
	seenCursors map[string]bool,
	now time.Time,
) (string, bool, error) {
	account := authority.Account
	latestSetting, effective, err := s.isExternalCommentsEffective(ctx, s.db, account)
	if err != nil {
		return "", true, err
	}
	if !effective || latestSetting.Generation != setting.Generation {
		return "", true, nil
	}
	allowed, err := s.reserveZernioCommentRead(ctx, account)
	if err != nil {
		return "", true, err
	}
	if !allowed {
		return "", true, s.recordExternalDiscoveryDeferred(ctx, authority, setting, genToken, "budget_exhausted", "hourly_read_budget", zernioBudgetExhaustedMessage, zernioNextHour(s.now()))
	}

	page, err := reader.ListCommentedPosts(ctx, since, cursor)
	if err != nil {
		return "", true, s.recordExternalDiscoveryFailure(ctx, authority, setting, genToken, err)
	}
	seenCursors[cursor] = true
	if page.HasMore && (page.NextCursor == "" || seenCursors[page.NextCursor]) {
		return "", true, s.recordExternalDiscoveryFailure(ctx, authority, setting, genToken, errExternalDiscoveryCursorLoop)
	}

	candidates, err := s.filterZernioDiscoveryCandidates(ctx, account, page.Posts, ownIDs, now)
	if err != nil {
		return "", true, err
	}

	isFinalPage := !page.HasMore || page.NextCursor == "" || pageIdx == maxZernioDiscoveryPagesPerRun-1
	if err := s.commitZernioDiscoveryPage(ctx, authority, setting, genToken, candidates, isFinalPage); err != nil {
		return "", true, err
	}
	return page.NextCursor, isFinalPage, nil
}

func (s *Service) filterZernioDiscoveryCandidates(
	ctx context.Context,
	account models.SocialAccount,
	posts []zernio.CommentedPost,
	ownIDs map[string]struct{},
	now time.Time,
) ([]zernio.CommentedPost, error) {
	candidates := make([]zernio.CommentedPost, 0, len(posts))
	for _, post := range posts {
		postID := strings.TrimSpace(post.ID)
		if postID == "" || ownpostidentity.MatchesPublished(account.Platform, postID, nil, ownIDs) {
			continue
		}
		var (
			unresolved bool
			err        error
		)
		if !post.CreatedTime.IsZero() {
			unresolved, err = ownpostidentity.HasUnresolvedOverlap(ctx, s.db, account, post.CreatedTime, now)
		} else {
			unresolved, err = ownpostidentity.HasActiveUnresolvedPublish(ctx, s.db, account, now)
		}
		if err != nil {
			return nil, err
		}
		if unresolved {
			continue
		}
		post.ID = postID
		candidates = append(candidates, post)
	}
	return candidates, nil
}

func (s *Service) commitZernioDiscoveryPage(
	ctx context.Context,
	authority activityAuthority,
	setting models.AccountExternalCommentSetting,
	genToken string,
	candidates []zernio.CommentedPost,
	isFinalPage bool,
) error {
	if len(candidates) == 0 && !isFinalPage {
		return nil
	}
	account := authority.Account
	err := s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		currentAuthority, _, err := s.verifyExternalCommentTxFence(txCtx, tx, authority, setting.Generation)
		if err != nil {
			return err
		}
		if _, err := loadFencedExternalDiscoveryStateTx(txCtx, tx, account.ID, genToken, currentAuthority); err != nil {
			return err
		}
		writeNow := s.now()
		for _, post := range candidates {
			if err := upsertZernioDiscoveredPostTx(txCtx, tx, currentAuthority.Account, post, writeNow); err != nil {
				return err
			}
		}
		if isFinalPage {
			if _, err := tx.NewUpdate().Model((*models.EngagementAccountSyncState)(nil)).
				Set("cursor = ''").
				Set("watermark = NULL").
				Set("cycle_started_at = NULL").
				Set("pending_watermark = NULL").
				Set("status = 'ok'").
				Set("error_code = ''").
				Set("error_message = ''").
				Set("last_attempted_at = ?", writeNow).
				Set("last_success_at = ?", writeNow).
				Set("next_sync_at = ?", writeNow.Add(externalDiscoveryCadence)).
				Set("updated_at = ?", writeNow).
				Where("social_account_id = ? AND feed = ? AND generation = ?", account.ID, platform.AccountActivityFeedExternalComments, genToken).
				Exec(txCtx); err != nil {
				return err
			}
		}
		return nil
	})
	if errors.Is(err, errActivityChanged) {
		return nil
	}
	return err
}

func upsertZernioDiscoveredPostTx(
	ctx context.Context,
	tx bun.Tx,
	account models.SocialAccount,
	post zernio.CommentedPost,
	now time.Time,
) error {
	excerpt := boundedText(post.Content, 280)
	postURL := safeExternalURL(post.Permalink)

	var existing models.ExternalPostEngagementSyncState
	err := tx.NewSelect().Model(&existing).
		Where("social_account_id = ? AND external_post_id = ?", account.ID, post.ID).
		Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		row := &models.ExternalPostEngagementSyncState{
			ID:                uuid.NewString(),
			WorkspaceID:       account.WorkspaceID,
			SocialAccountID:   account.ID,
			Platform:          account.Platform,
			ExternalPostID:    post.ID,
			PostExcerpt:       excerpt,
			PostURL:           postURL,
			PostPublishedAt:   post.CreatedTime,
			MetadataFetchedAt: now,
			LastCommentCount:  0,
			Status:            "pending",
			NextSyncAt:        now,
			CreatedAt:         now,
			UpdatedAt:         now,
		}
		_, insertErr := tx.NewInsert().Model(row).Exec(ctx)
		return insertErr
	}
	if err != nil {
		return err
	}

	update := tx.NewUpdate().Model((*models.ExternalPostEngagementSyncState)(nil)).
		Set("metadata_fetched_at = ?", now).
		Set("updated_at = ?", now).
		Where("id = ?", existing.ID)
	if excerpt != "" {
		update = update.Set("post_excerpt = ?", excerpt)
	}
	if postURL != "" {
		update = update.Set("post_url = ?", postURL)
	}
	if !post.CreatedTime.IsZero() {
		update = update.Set("post_published_at = ?", post.CreatedTime)
	}
	// Never update last_comment_count here; it only advances after
	// syncExternalPostComments succeeds.
	if post.CommentCount != existing.LastCommentCount {
		update = update.Set("next_sync_at = ?", now)
	}
	_, err = update.Exec(ctx)
	return err
}

func (s *Service) syncDirectExternalReplyFeed(
	ctx context.Context,
	authority activityAuthority,
	setting models.AccountExternalCommentSetting,
	genToken string,
	adapter platform.ExternalReplyActivityAdapter,
	ownIDs map[string]struct{},
) error {
	token, err := s.engagementToken(ctx, authority.Account)
	if err != nil {
		return s.recordExternalDiscoveryFailure(ctx, authority, setting, genToken, &platform.HTTPError{StatusCode: http.StatusUnauthorized})
	}

	seenCursors := make(map[string]bool)
	for range maxExternalReplyFeedPagesPerRun {
		done, err := s.runDirectExternalReplyFeedPage(ctx, authority, setting, genToken, adapter, token, ownIDs, seenCursors)
		if err != nil || done {
			return err
		}
	}
	return nil
}

func (s *Service) runDirectExternalReplyFeedPage(
	ctx context.Context,
	authority activityAuthority,
	setting models.AccountExternalCommentSetting,
	genToken string,
	adapter platform.ExternalReplyActivityAdapter,
	token string,
	ownIDs map[string]struct{},
	seenCursors map[string]bool,
) (bool, error) {
	account := authority.Account
	var state models.EngagementAccountSyncState
	err := s.db.NewSelect().Model(&state).
		Where("social_account_id = ? AND feed = ?", account.ID, platform.AccountActivityFeedExternalComments).
		Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return true, nil
	}
	if err != nil {
		return true, err
	}
	if state.Generation != genToken {
		return true, nil
	}

	now := s.now()
	if state.CycleStartedAt.IsZero() {
		state.CycleStartedAt = now
		state.PendingWatermark = now
	}
	since := state.Watermark
	if since.IsZero() {
		since = now.AddDate(0, 0, -30)
	}
	cutoff := since.Add(-time.Minute)

	page, err := adapter.ListAccountActivity(ctx, token, account.AccountID, platform.AccountActivityRequest{
		Feed:   platform.AccountActivityFeedExternalComments,
		Cursor: state.Cursor,
		Since:  cutoff,
	})
	if err != nil {
		return true, s.recordExternalDiscoveryFailure(ctx, authority, setting, genToken, err)
	}
	seenCursors[state.Cursor] = true
	if page.NextCursor != "" && seenCursors[page.NextCursor] {
		return true, s.recordExternalDiscoveryFailure(ctx, authority, setting, genToken, errExternalDiscoveryCursorLoop)
	}

	filtered, reachedWatermark := filterExternalReplyFeedItems(account, page.Items, cutoff, ownIDs)
	nextCursor := page.NextCursor
	if reachedWatermark {
		nextCursor = ""
	}
	if err := s.commitExternalReplyFeedPage(ctx, authority, setting, genToken, state, filtered, nextCursor); err != nil {
		if errors.Is(err, errActivityChanged) {
			return true, nil
		}
		return true, err
	}
	return nextCursor == "", nil
}

func filterExternalReplyFeedItems(
	account models.SocialAccount,
	items []platform.AccountActivityItem,
	cutoff time.Time,
	ownIDs map[string]struct{},
) ([]platform.AccountActivityItem, bool) {
	reachedWatermark := false
	filtered := make([]platform.AccountActivityItem, 0, len(items))
	for _, item := range items {
		if !item.ObservedAt.IsZero() && item.ObservedAt.Before(cutoff) {
			reachedWatermark = true
			continue
		}
		postID := textutil.FirstNonEmpty(strings.TrimSpace(item.ConversationID), strings.TrimSpace(item.Subject.RemoteID))
		if ownpostidentity.MatchesPublished(account.Platform, postID, nil, ownIDs) {
			continue
		}
		filtered = append(filtered, item)
	}
	return filtered, reachedWatermark
}

func (s *Service) persistExternalReplyFeedItemTx(
	txCtx context.Context,
	tx bun.Tx,
	account models.SocialAccount,
	currentSetting models.AccountExternalCommentSetting,
	remote platform.AccountActivityItem,
	writeNow time.Time,
) error {
	normalized, err := normalizeEngagementBatch(txCtx, tx, account, []platform.Comment{remote.Comment})
	if err != nil || len(normalized) == 0 {
		return err
	}
	comment := normalized[0]
	postID := textutil.FirstNonEmpty(strings.TrimSpace(comment.ConversationID), strings.TrimSpace(remote.Subject.RemoteID))
	comment.ConversationID = postID

	subject := remote.Subject
	subject.Kind = "comment"
	subject.RemoteID = textutil.FirstNonEmpty(subject.RemoteID, postID)
	subject.URL = safeExternalURL(subject.URL)
	subjectRaw, err := json.Marshal(subject)
	if err != nil {
		return err
	}

	backfilled := remote.ObservedAt.IsZero() || remote.ObservedAt.Before(currentSetting.EnabledAt)
	item, isNew, err := s.persistEngagementCommentWithOptions(txCtx, tx, models.Rendition{}, account, comment, string(subjectRaw), backfilled, writeNow)
	if err != nil {
		return err
	}
	return s.notifyExternalCommentIfLiveTx(txCtx, tx, account, item, backfilled, isNew, false)
}

func (s *Service) commitExternalReplyFeedPage(
	ctx context.Context,
	authority activityAuthority,
	setting models.AccountExternalCommentSetting,
	genToken string,
	state models.EngagementAccountSyncState,
	filtered []platform.AccountActivityItem,
	nextCursor string,
) error {
	account := authority.Account
	return s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		currentAuthority, currentSetting, err := s.verifyExternalCommentTxFence(txCtx, tx, authority, setting.Generation)
		if err != nil {
			return err
		}
		currentState, err := loadFencedExternalDiscoveryStateTx(txCtx, tx, account.ID, genToken, currentAuthority)
		if err != nil {
			return err
		}
		if currentState.Cursor != state.Cursor {
			return errActivityChanged
		}

		writeNow := s.now()
		for _, remote := range filtered {
			if err := s.persistExternalReplyFeedItemTx(txCtx, tx, currentAuthority.Account, currentSetting, remote, writeNow); err != nil {
				return err
			}
		}

		status, nextSync := "pending", writeNow
		watermark, cycle, pending := state.Watermark, state.CycleStartedAt, state.PendingWatermark
		lastSuccess := state.LastSuccessAt
		if nextCursor == "" {
			status = "ok"
			nextSync = writeNow.Add(externalDiscoveryCadence)
			lastSuccess = writeNow
			watermark, cycle, pending = pending, time.Time{}, time.Time{}
		}
		_, err = tx.NewUpdate().Model((*models.EngagementAccountSyncState)(nil)).
			Set("cursor = ?", nextCursor).
			Set("watermark = ?", nullableActivityTime(watermark)).
			Set("cycle_started_at = ?", nullableActivityTime(cycle)).
			Set("pending_watermark = ?", nullableActivityTime(pending)).
			Set("status = ?", status).
			Set("error_code = ''").
			Set("error_message = ''").
			Set("last_attempted_at = ?", writeNow).
			Set("last_success_at = ?", nullableActivityTime(lastSuccess)).
			Set("next_sync_at = ?", nextSync).
			Set("updated_at = ?", writeNow).
			Where("social_account_id = ? AND feed = ? AND generation = ?", account.ID, platform.AccountActivityFeedExternalComments, genToken).
			Exec(txCtx)
		return err
	})
}

func (s *Service) syncDirectNativePostDiscovery(
	ctx context.Context,
	authority activityAuthority,
	setting models.AccountExternalCommentSetting,
	genToken string,
	reader platform.NativePostReader,
	ownIDs map[string]struct{},
) error {
	account := authority.Account
	token, err := s.engagementToken(ctx, account)
	if err != nil {
		return s.recordExternalDiscoveryFailure(ctx, authority, setting, genToken, &platform.HTTPError{StatusCode: http.StatusUnauthorized})
	}

	now := s.now()
	pageSize := 20
	maxPosts := maxDirectExternalDiscoveryPosts
	if account.Platform == "youtube" {
		pageSize = 5
		maxPosts = maxYouTubeExternalDiscoveryPosts
	}

	page, err := reader.ListNativePosts(ctx, token, platform.NativePostRequest{
		AccountID:      account.AccountID,
		AccountHandle:  account.AccountUsername,
		InstanceURL:    account.InstanceURL,
		PublishedAfter: now.AddDate(0, 0, -30),
		PageSize:       pageSize,
	})
	if err != nil {
		return s.recordExternalDiscoveryFailure(ctx, authority, setting, genToken, err)
	}

	candidates, err := s.filterNativeDiscoveryCandidates(ctx, account, page.Items, ownIDs, maxPosts, now)
	if err != nil {
		return err
	}
	return s.commitNativePostDiscovery(ctx, authority, setting, genToken, candidates)
}

func (s *Service) filterNativeDiscoveryCandidates(
	ctx context.Context,
	account models.SocialAccount,
	items []platform.NativePostItem,
	ownIDs map[string]struct{},
	maxPosts int,
	now time.Time,
) ([]platform.NativePostItem, error) {
	candidates := make([]platform.NativePostItem, 0, len(items))
	candidateTimes := make([]time.Time, 0, len(items))
	hasZeroTime := false
	for _, item := range items {
		postID := strings.TrimSpace(item.ProviderPostID)
		if postID == "" || ownpostidentity.MatchesPublished(account.Platform, postID, item.IdentityAliases, ownIDs) {
			continue
		}
		item.ProviderPostID = postID
		candidates = append(candidates, item)
		if !item.PublishedAt.IsZero() {
			candidateTimes = append(candidateTimes, item.PublishedAt)
		} else {
			hasZeroTime = true
		}
	}

	if len(candidates) > 0 {
		var err error
		candidates, err = s.excludeOverlappingNativeCandidates(ctx, account, candidates, candidateTimes, hasZeroTime, now)
		if err != nil {
			return nil, err
		}
	}

	slices.SortStableFunc(candidates, func(a, b platform.NativePostItem) int {
		if a.PublishedAt.After(b.PublishedAt) {
			return -1
		}
		if a.PublishedAt.Before(b.PublishedAt) {
			return 1
		}
		return strings.Compare(a.ProviderPostID, b.ProviderPostID)
	})
	if len(candidates) > maxPosts {
		candidates = candidates[:maxPosts]
	}
	return candidates, nil
}

func (s *Service) excludeOverlappingNativeCandidates(
	ctx context.Context,
	account models.SocialAccount,
	candidates []platform.NativePostItem,
	candidateTimes []time.Time,
	hasZeroTime bool,
	now time.Time,
) ([]platform.NativePostItem, error) {
	anyOverlap, err := ownpostidentity.HasAnyUnresolvedOverlap(ctx, s.db, account, candidateTimes, now)
	if err != nil {
		return nil, err
	}
	activeUnresolved := false
	if hasZeroTime {
		activeUnresolved, err = ownpostidentity.HasActiveUnresolvedPublish(ctx, s.db, account, now)
		if err != nil {
			return nil, err
		}
	}
	if !anyOverlap && !activeUnresolved {
		return candidates, nil
	}
	filtered := make([]platform.NativePostItem, 0, len(candidates))
	for _, item := range candidates {
		overlap := activeUnresolved
		if !item.PublishedAt.IsZero() {
			overlap = false
			if anyOverlap {
				overlap, err = ownpostidentity.HasUnresolvedOverlap(ctx, s.db, account, item.PublishedAt, now)
				if err != nil {
					return nil, err
				}
			}
		}
		if !overlap {
			filtered = append(filtered, item)
		}
	}
	return filtered, nil
}

func (s *Service) commitNativePostDiscovery(
	ctx context.Context,
	authority activityAuthority,
	setting models.AccountExternalCommentSetting,
	genToken string,
	candidates []platform.NativePostItem,
) error {
	account := authority.Account
	err := s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		currentAuthority, _, err := s.verifyExternalCommentTxFence(txCtx, tx, authority, setting.Generation)
		if err != nil {
			return err
		}
		if _, err := loadFencedExternalDiscoveryStateTx(txCtx, tx, account.ID, genToken, currentAuthority); err != nil {
			return err
		}
		writeNow := s.now()
		for _, item := range candidates {
			if err := upsertNativeDiscoveredPostTx(txCtx, tx, currentAuthority.Account, item, writeNow); err != nil {
				return err
			}
		}
		_, err = tx.NewUpdate().Model((*models.EngagementAccountSyncState)(nil)).
			Set("cursor = ''").
			Set("watermark = NULL").
			Set("cycle_started_at = NULL").
			Set("pending_watermark = NULL").
			Set("status = 'ok'").
			Set("error_code = ''").
			Set("error_message = ''").
			Set("last_attempted_at = ?", writeNow).
			Set("last_success_at = ?", writeNow).
			Set("next_sync_at = ?", writeNow.Add(externalDiscoveryCadence)).
			Set("updated_at = ?", writeNow).
			Where("social_account_id = ? AND feed = ? AND generation = ?", account.ID, platform.AccountActivityFeedExternalComments, genToken).
			Exec(txCtx)
		return err
	})
	if errors.Is(err, errActivityChanged) {
		return nil
	}
	return err
}

func upsertNativeDiscoveredPostTx(
	ctx context.Context,
	tx bun.Tx,
	account models.SocialAccount,
	item platform.NativePostItem,
	now time.Time,
) error {
	excerpt := boundedText(textutil.FirstNonEmpty(item.Text, item.Title), 280)
	postURL := safeExternalURL(item.ExternalURL)

	var existing models.ExternalPostEngagementSyncState
	err := tx.NewSelect().Model(&existing).
		Where("social_account_id = ? AND external_post_id = ?", account.ID, item.ProviderPostID).
		Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		row := &models.ExternalPostEngagementSyncState{
			ID:                uuid.NewString(),
			WorkspaceID:       account.WorkspaceID,
			SocialAccountID:   account.ID,
			Platform:          account.Platform,
			ExternalPostID:    item.ProviderPostID,
			PostExcerpt:       excerpt,
			PostURL:           postURL,
			PostPublishedAt:   item.PublishedAt,
			MetadataFetchedAt: now,
			Status:            "pending",
			NextSyncAt:        now,
			CreatedAt:         now,
			UpdatedAt:         now,
		}
		_, insertErr := tx.NewInsert().Model(row).Exec(ctx)
		return insertErr
	}
	if err != nil {
		return err
	}
	update := tx.NewUpdate().Model((*models.ExternalPostEngagementSyncState)(nil)).
		Set("metadata_fetched_at = ?", now).
		Set("updated_at = ?", now).
		Where("id = ?", existing.ID)
	if excerpt != "" {
		update = update.Set("post_excerpt = ?", excerpt)
	}
	if postURL != "" {
		update = update.Set("post_url = ?", postURL)
	}
	if !item.PublishedAt.IsZero() {
		update = update.Set("post_published_at = ?", item.PublishedAt)
	}
	_, err = update.Exec(ctx)
	return err
}

func (s *Service) recordExternalDiscoveryDeferred(
	ctx context.Context,
	authority activityAuthority,
	setting models.AccountExternalCommentSetting,
	genToken, status, code, message string,
	nextSyncAt time.Time,
) error {
	err := s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockWorkspace(txCtx, tx, authority.Account.WorkspaceID); err != nil {
			return err
		}
		if err := providerwrite.RequireCurrentJobExecution(txCtx, tx, ""); err != nil {
			return errActivityChanged
		}
		currentAuthority, err := s.loadActivityAuthority(txCtx, tx, authority.Account.ID)
		if err != nil {
			return errActivityChanged
		}
		if !authorityMatches(currentAuthority, authority) {
			return errActivityChanged
		}
		currentSetting, effective, err := s.isExternalCommentsEffective(txCtx, tx, currentAuthority.Account)
		if err != nil {
			return err
		}
		if !effective || currentSetting.Generation != setting.Generation {
			return errActivityChanged
		}
		now := s.now()
		_, err = tx.NewUpdate().Model((*models.EngagementAccountSyncState)(nil)).
			Set("status = ?", status).
			Set("error_code = ?", code).
			Set("error_message = ?", message).
			Set("next_sync_at = ?", nextSyncAt).
			Set("updated_at = ?", now).
			Where("social_account_id = ? AND feed = ? AND generation = ?", authority.Account.ID, platform.AccountActivityFeedExternalComments, genToken).
			Exec(txCtx)
		return err
	})
	if errors.Is(err, errActivityChanged) || errors.Is(err, errActivityInactive) {
		return nil
	}
	return err
}

func (s *Service) recordExternalDiscoveryFailure(
	ctx context.Context,
	authority activityAuthority,
	setting models.AccountExternalCommentSetting,
	genToken string,
	failure error,
) error {
	status, code, message, cadence := classifyExternalDiscoveryError(failure)
	err := s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockWorkspace(txCtx, tx, authority.Account.WorkspaceID); err != nil {
			return err
		}
		if err := providerwrite.RequireCurrentJobExecution(txCtx, tx, ""); err != nil {
			return errActivityChanged
		}
		currentAuthority, err := s.loadActivityAuthority(txCtx, tx, authority.Account.ID)
		if err != nil {
			return errActivityChanged
		}
		if !authorityMatches(currentAuthority, authority) {
			return errActivityChanged
		}
		currentSetting, effective, err := s.isExternalCommentsEffective(txCtx, tx, currentAuthority.Account)
		if err != nil {
			return err
		}
		if !effective || currentSetting.Generation != setting.Generation {
			return errActivityChanged
		}
		var currentState models.EngagementAccountSyncState
		if err := tx.NewSelect().Model(&currentState).
			Where("social_account_id = ? AND feed = ?", authority.Account.ID, platform.AccountActivityFeedExternalComments).
			Scan(txCtx); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return errActivityChanged
			}
			return err
		}
		if currentState.Generation != genToken {
			return errActivityChanged
		}
		now := s.now()
		update := tx.NewUpdate().Model((*models.EngagementAccountSyncState)(nil)).
			Set("status = ?", status).
			Set("error_code = ?", code).
			Set("error_message = ?", message).
			Set("last_attempted_at = ?", now).
			Set("next_sync_at = ?", now.Add(cadence)).
			Set("updated_at = ?", now).
			Where("social_account_id = ? AND feed = ? AND generation = ?", authority.Account.ID, platform.AccountActivityFeedExternalComments, genToken)
		if shouldResetExternalDiscoveryCursor(failure, currentState.Cursor != "") {
			update = update.
				Set("cursor = ''").
				Set("cycle_started_at = NULL").
				Set("pending_watermark = NULL")
		}
		_, err = update.Exec(txCtx)
		return err
	})
	if errors.Is(err, errActivityChanged) || errors.Is(err, errActivityInactive) {
		return nil
	}
	return err
}

func classifyExternalDiscoveryError(failure error) (status, code, message string, cadence time.Duration) {
	var nativeErr *platform.NativePostError
	if errors.As(failure, &nativeErr) {
		retry := nativeErr.RetryAfter
		switch nativeErr.Status {
		case platform.NativePostPermissionRequired:
			return "permission_required", textutil.FirstNonEmpty(nativeErr.Code, "authentication"), "Reconnect this account and grant access to external post comments.", 24 * time.Hour
		case platform.NativePostRateLimited, platform.NativePostCostLimited:
			if retry <= 0 {
				retry = time.Hour
			}
			return "rate_limited", textutil.FirstNonEmpty(nativeErr.Code, "provider_rate_limit"), "External post comment discovery is rate limited. Try again later.", retry
		default:
			if retry <= 0 {
				retry = 15 * time.Minute
			}
			return "failed", textutil.FirstNonEmpty(nativeErr.Code, "provider_unavailable"), "Could not discover external posts for comments. Try refreshing again.", retry
		}
	}
	return classifyEngagementReadError(failure)
}

func (s *Service) loadExternalPostSyncContext(
	ctx context.Context,
	externalStateID string,
	expectedGeneration int64,
) (models.ExternalPostEngagementSyncState, activityAuthority, models.AccountExternalCommentSetting, bool, error) {
	if strings.TrimSpace(externalStateID) == "" {
		return models.ExternalPostEngagementSyncState{}, activityAuthority{}, models.AccountExternalCommentSetting{}, false, nil
	}
	if err := providerwrite.RequireCurrentJobExecution(ctx, s.db, ""); err != nil {
		return models.ExternalPostEngagementSyncState{}, activityAuthority{}, models.AccountExternalCommentSetting{}, false, nil
	}

	var state models.ExternalPostEngagementSyncState
	if err := s.db.NewSelect().Model(&state).Where("id = ?", externalStateID).Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return models.ExternalPostEngagementSyncState{}, activityAuthority{}, models.AccountExternalCommentSetting{}, false, nil
		}
		return models.ExternalPostEngagementSyncState{}, activityAuthority{}, models.AccountExternalCommentSetting{}, false, err
	}

	authority, err := s.loadActivityAuthority(ctx, s.db, state.SocialAccountID)
	if errors.Is(err, errActivityInactive) {
		return models.ExternalPostEngagementSyncState{}, activityAuthority{}, models.AccountExternalCommentSetting{}, false, nil
	}
	if err != nil {
		return models.ExternalPostEngagementSyncState{}, activityAuthority{}, models.AccountExternalCommentSetting{}, false, err
	}

	setting, effective, err := s.isExternalCommentsEffective(ctx, s.db, authority.Account)
	if err != nil {
		return models.ExternalPostEngagementSyncState{}, activityAuthority{}, models.AccountExternalCommentSetting{}, false, err
	}
	if !effective || (expectedGeneration > 0 && setting.Generation != expectedGeneration) {
		return models.ExternalPostEngagementSyncState{}, activityAuthority{}, models.AccountExternalCommentSetting{}, false, nil
	}
	return state, authority, setting, true, nil
}

func (s *Service) prepareExternalPostCommentRead(
	ctx context.Context,
	state models.ExternalPostEngagementSyncState,
	authority activityAuthority,
	setting models.AccountExternalCommentSetting,
) (platform.EngagementAdapter, string, context.Context, bool, error) {
	account := authority.Account
	commenter := s.adapter(ctx, account)
	if commenter == nil || !commenter.EngagementSupport().Enabled {
		return nil, "", ctx, false, nil
	}
	support := commenter.EngagementSupport()
	if account.PublishingConnectionID == "" {
		if missing := platform.MissingAnalyticsScopes(account.GrantedScopes, support.RequiredScopes); len(missing) > 0 {
			return nil, "", ctx, false, s.recordExternalPostError(ctx, state.ID, authority, setting.Generation, "permission_required", "missing_scope", "Reconnect this account and grant engagement access.", 24*time.Hour)
		}
	}
	token, err := s.engagementToken(ctx, account)
	if err != nil {
		return nil, "", ctx, false, s.recordExternalPostError(ctx, state.ID, authority, setting.Generation, "permission_required", "authentication", "Reconnect this account to resume engagement collection.", 24*time.Hour)
	}

	listCtx := ctx
	if account.PublishingConnectionID != "" {
		allowed, budgetErr := s.reserveZernioCommentRead(ctx, account)
		if budgetErr != nil {
			return nil, "", ctx, false, budgetErr
		}
		if !allowed {
			return nil, "", ctx, false, s.recordExternalPostDeferred(ctx, state.ID, authority, setting.Generation, "budget_exhausted", "hourly_read_budget", zernioBudgetExhaustedMessage, zernioNextHour(s.now()))
		}
		listCtx = zernio.WithCommentPageBudget(ctx, func() (bool, error) {
			return s.reserveZernioCommentRead(ctx, account)
		})
	}
	return commenter, token, listCtx, true, nil
}

func (s *Service) persistExternalPostCommentsTx(
	txCtx context.Context,
	tx bun.Tx,
	latestAccount models.SocialAccount,
	latestSetting models.AccountExternalCommentSetting,
	currentState models.ExternalPostEngagementSyncState,
	comments []platform.Comment,
	now time.Time,
) error {
	normalized, err := normalizeEngagementBatch(txCtx, tx, latestAccount, comments)
	if err != nil {
		return err
	}

	subject := inboxactivity.EngagementSubject{
		Kind:     "comment",
		RemoteID: currentState.ExternalPostID,
		URL:      safeExternalURL(currentState.PostURL),
	}
	subjectRaw, err := json.Marshal(subject)
	if err != nil {
		return err
	}

	for _, comment := range normalized {
		comment.ConversationID = textutil.FirstNonEmpty(strings.TrimSpace(comment.ConversationID), currentState.ExternalPostID)
		commentTime := platform.ProviderTime(comment.CreatedAt)
		backfilled := commentTime.IsZero() || commentTime.Before(latestSetting.EnabledAt)
		item, isNew, err := s.persistEngagementCommentWithOptions(txCtx, tx, models.Rendition{}, latestAccount, comment, string(subjectRaw), backfilled, now)
		if err != nil {
			return err
		}
		if err := s.notifyExternalCommentIfLiveTx(txCtx, tx, latestAccount, item, backfilled, isNew, false); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) commitExternalPostComments(
	ctx context.Context,
	stateID string,
	authority activityAuthority,
	setting models.AccountExternalCommentSetting,
	expectedGeneration int64,
	comments []platform.Comment,
) error {
	err := s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		currentAuthority, latestSetting, err := s.verifyExternalCommentTxFence(txCtx, tx, authority, setting.Generation)
		if err != nil {
			return err
		}
		if expectedGeneration > 0 && latestSetting.Generation != expectedGeneration {
			return errActivityChanged
		}
		latestAccount := currentAuthority.Account

		var currentState models.ExternalPostEngagementSyncState
		if err := tx.NewSelect().Model(&currentState).Where("id = ?", stateID).Scan(txCtx); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return errActivityChanged
			}
			return err
		}

		now := s.now()
		if err := s.persistExternalPostCommentsTx(txCtx, tx, latestAccount, latestSetting, currentState, comments, now); err != nil {
			return err
		}

		publishedAt := firstNonZeroTime(currentState.PostPublishedAt, currentState.CreatedAt)
		cadence := externalPostCadence(latestAccount, publishedAt, now, len(comments) == 0)
		emptyStreak := 0
		if len(comments) == 0 {
			emptyStreak = currentState.EmptyStreak + 1
		}
		_, err = tx.NewUpdate().Model((*models.ExternalPostEngagementSyncState)(nil)).
			Set("status = 'ok'").
			Set("last_comment_count = ?", len(comments)).
			Set("last_attempted_at = ?", now).
			Set("last_success_at = ?", now).
			Set("next_sync_at = ?", now.Add(cadence)).
			Set("empty_streak = ?", emptyStreak).
			Set("error_code = ''").
			Set("error_message = ''").
			Set("updated_at = ?", now).
			Where("id = ?", currentState.ID).
			Exec(txCtx)
		return err
	})
	if errors.Is(err, errActivityChanged) || errors.Is(err, errActivityInactive) {
		return nil
	}
	return err
}

func (s *Service) syncExternalPostComments(ctx context.Context, externalStateID string, expectedGeneration int64) error {
	state, authority, setting, ok, err := s.loadExternalPostSyncContext(ctx, externalStateID, expectedGeneration)
	if err != nil || !ok {
		return err
	}
	account := authority.Account

	ownIDs, err := ownpostidentity.LoadPublishedIDs(ctx, s.db, account)
	if err != nil {
		return err
	}
	if ownpostidentity.MatchesPublished(account.Platform, state.ExternalPostID, nil, ownIDs) {
		return s.deleteReconciledExternalPostState(ctx, state.ID, state.ExternalPostID, authority, setting.Generation)
	}

	commenter, token, listCtx, ready, err := s.prepareExternalPostCommentRead(ctx, state, authority, setting)
	if err != nil || !ready {
		return err
	}

	comments, err := commenter.ListComments(listCtx, token, account.AccountID, state.ExternalPostID)
	if err != nil && (!errors.Is(err, platform.ErrCommentThreadTruncated) || len(comments) == 0) {
		status, code, message, cadence := classifyEngagementReadError(err)
		return s.recordExternalPostError(ctx, state.ID, authority, setting.Generation, status, code, message, cadence)
	}

	return s.commitExternalPostComments(ctx, state.ID, authority, setting, expectedGeneration, comments)
}

func (s *Service) deleteReconciledExternalPostState(
	ctx context.Context,
	stateID, externalPostID string,
	authority activityAuthority,
	generation int64,
) error {
	err := s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockWorkspace(txCtx, tx, authority.Account.WorkspaceID); err != nil {
			return err
		}
		if err := providerwrite.RequireCurrentJobExecution(txCtx, tx, ""); err != nil {
			return errActivityChanged
		}
		currentAuthority, err := s.loadActivityAuthority(txCtx, tx, authority.Account.ID)
		if err != nil {
			return errActivityChanged
		}
		if !authorityMatches(currentAuthority, authority) {
			return errActivityChanged
		}
		latestSetting, effective, err := s.isExternalCommentsEffective(txCtx, tx, currentAuthority.Account)
		if err != nil {
			return err
		}
		if !effective || latestSetting.Generation != generation {
			return errActivityChanged
		}
		ownIDs, err := ownpostidentity.LoadPublishedIDs(txCtx, tx, currentAuthority.Account)
		if err != nil {
			return err
		}
		if !ownpostidentity.MatchesPublished(currentAuthority.Account.Platform, externalPostID, nil, ownIDs) {
			return nil
		}
		_, err = tx.NewDelete().Model((*models.ExternalPostEngagementSyncState)(nil)).Where("id = ?", stateID).Exec(txCtx)
		return err
	})
	if errors.Is(err, errActivityChanged) || errors.Is(err, errActivityInactive) {
		return nil
	}
	return err
}

func (s *Service) recordExternalPostDeferred(
	ctx context.Context,
	stateID string,
	authority activityAuthority,
	generation int64,
	status, code, message string,
	nextSyncAt time.Time,
) error {
	err := s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockWorkspace(txCtx, tx, authority.Account.WorkspaceID); err != nil {
			return err
		}
		if err := providerwrite.RequireCurrentJobExecution(txCtx, tx, ""); err != nil {
			return errActivityChanged
		}
		currentAuthority, err := s.loadActivityAuthority(txCtx, tx, authority.Account.ID)
		if err != nil {
			return errActivityChanged
		}
		if !authorityMatches(currentAuthority, authority) {
			return errActivityChanged
		}
		latestSetting, effective, err := s.isExternalCommentsEffective(txCtx, tx, currentAuthority.Account)
		if err != nil {
			return err
		}
		if !effective || latestSetting.Generation != generation {
			return errActivityChanged
		}
		now := s.now()
		_, err = tx.NewUpdate().Model((*models.ExternalPostEngagementSyncState)(nil)).
			Set("status = ?", status).
			Set("error_code = ?", code).
			Set("error_message = ?", message).
			Set("next_sync_at = ?", nextSyncAt).
			Set("updated_at = ?", now).
			Where("id = ?", stateID).
			Exec(txCtx)
		return err
	})
	if errors.Is(err, errActivityChanged) || errors.Is(err, errActivityInactive) {
		return nil
	}
	return err
}

func (s *Service) recordExternalPostError(
	ctx context.Context,
	stateID string,
	authority activityAuthority,
	generation int64,
	status, code, message string,
	cadence time.Duration,
) error {
	err := s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockWorkspace(txCtx, tx, authority.Account.WorkspaceID); err != nil {
			return err
		}
		if err := providerwrite.RequireCurrentJobExecution(txCtx, tx, ""); err != nil {
			return errActivityChanged
		}
		currentAuthority, err := s.loadActivityAuthority(txCtx, tx, authority.Account.ID)
		if err != nil {
			return errActivityChanged
		}
		if !authorityMatches(currentAuthority, authority) {
			return errActivityChanged
		}
		latestSetting, effective, err := s.isExternalCommentsEffective(txCtx, tx, currentAuthority.Account)
		if err != nil {
			return err
		}
		if !effective || latestSetting.Generation != generation {
			return errActivityChanged
		}
		now := s.now()
		_, err = tx.NewUpdate().Model((*models.ExternalPostEngagementSyncState)(nil)).
			Set("status = ?", status).
			Set("error_code = ?", code).
			Set("error_message = ?", message).
			Set("last_attempted_at = ?", now).
			Set("next_sync_at = ?", now.Add(cadence)).
			Set("updated_at = ?", now).
			Where("id = ?", stateID).
			Exec(txCtx)
		return err
	})
	if errors.Is(err, errActivityChanged) || errors.Is(err, errActivityInactive) {
		return nil
	}
	return err
}

func externalPostCadence(account models.SocialAccount, publishedAt, now time.Time, empty bool) time.Duration {
	if account.PublishingConnectionID == "" && account.Platform == "youtube" {
		age := now.Sub(publishedAt)
		switch {
		case publishedAt.IsZero() || age >= 30*24*time.Hour:
			return 24 * time.Hour
		case age < 24*time.Hour:
			return time.Hour
		case age < 7*24*time.Hour:
			return 4 * time.Hour
		default:
			return 12 * time.Hour
		}
	}
	return engagementCadence(account, publishedAt, now, empty)
}

// ApplyZernioWebhookEvent ingests a verified Zernio v2 comment webhook payload
// for accountID, routing OpenPost-authored posts directly to their rendition
// and opting-in external posts into external comment persistence while
// deferring while an OpenPost publish is actively unresolved.
func (s *Service) ApplyZernioWebhookEvent(ctx context.Context, accountID string, rawPayload []byte) error {
	event, isComment, err := zernio.ParseWebhookCommentEvent(rawPayload)
	if err != nil {
		return err
	}
	if !isComment || event.Test || event.IsLive || event.IsDarkPostAd {
		return nil
	}

	authority, err := s.loadActivityAuthority(ctx, s.db, accountID)
	if errors.Is(err, errActivityInactive) {
		return nil
	}
	if err != nil {
		return err
	}
	account := authority.Account
	if account.PublishingConnectionID == "" {
		return nil
	}
	if event.Platform != "" && event.Platform != account.Platform {
		return nil
	}

	comment := maskZernioWebhookCapabilities(event.Comment, s.ConnectionFeatures.For(account))

	rendition, isOwnPost, err := s.matchZernioWebhookRenditionWithDB(ctx, s.db, account, event.PostID)
	if err != nil {
		return err
	}
	if rendition.ID != "" {
		return s.applyZernioRenditionWebhook(ctx, account, rendition, event.PostID, comment, event.Truncated)
	}
	if isOwnPost {
		return nil
	}
	return s.applyZernioExternalWebhook(ctx, account, event, comment)
}

func (s *Service) applyZernioExternalWebhook(
	ctx context.Context,
	account models.SocialAccount,
	event zernio.WebhookCommentEvent,
	comment platform.Comment,
) error {
	unresolved, err := ownpostidentity.HasActiveUnresolvedPublish(ctx, s.db, account, s.now())
	if err != nil {
		return err
	}
	if unresolved {
		return errExternalPublishPending
	}

	_, effective, err := s.isExternalCommentsEffective(ctx, s.db, account)
	if err != nil || !effective {
		return err
	}

	return s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockWorkspace(txCtx, tx, account.WorkspaceID); err != nil {
			return err
		}
		return s.applyZernioExternalWebhookInTx(txCtx, tx, account, event, comment)
	})
}

func (s *Service) applyZernioExternalWebhookInTx(
	txCtx context.Context,
	tx bun.Tx,
	account models.SocialAccount,
	event zernio.WebhookCommentEvent,
	comment platform.Comment,
) error {
	currentAuthority, err := s.loadActivityAuthority(txCtx, tx, account.ID)
	if errors.Is(err, errActivityInactive) {
		return nil
	}
	if err != nil {
		return err
	}
	latestAccount := currentAuthority.Account
	if latestAccount.PublishingConnectionID == "" {
		return nil
	}
	if event.Platform != "" && event.Platform != latestAccount.Platform {
		return nil
	}

	txRendition, txOwnPost, err := s.matchZernioWebhookRenditionWithDB(txCtx, tx, latestAccount, event.PostID)
	if err != nil {
		return err
	}
	if txRendition.ID != "" {
		return s.applyZernioRenditionWebhookTx(txCtx, tx, latestAccount, txRendition, event.PostID, comment, event.Truncated)
	}
	if txOwnPost {
		return nil
	}

	txUnresolved, err := ownpostidentity.HasActiveUnresolvedPublish(txCtx, tx, latestAccount, s.now())
	if err != nil {
		return err
	}
	if txUnresolved {
		return errExternalPublishPending
	}

	latestSetting, latestEffective, err := s.isExternalCommentsEffective(txCtx, tx, latestAccount)
	if err != nil || !latestEffective {
		return err
	}
	return s.persistZernioExternalWebhookTx(txCtx, tx, latestAccount, latestSetting, event, comment)
}

func (s *Service) enqueueTruncatedZernioExternalSyncTx(
	txCtx context.Context,
	tx bun.Tx,
	account models.SocialAccount,
	setting models.AccountExternalCommentSetting,
	postID, excerpt string, safeURL weblink.Link,
	now time.Time,
) error {
	stateID, err := upsertZernioWebhookPostMetadataTx(txCtx, tx, account, postID, excerpt, safeURL, true, now)
	if err != nil {
		return err
	}
	payload, _ := json.Marshal(externalPostSyncJob{
		ID:         stateID,
		Generation: setting.Generation,
	})
	_, _, err = jobregistry.Enqueue(txCtx, tx, jobregistry.Spec{
		Type:     JobTypeEngagementExternalSync,
		Payload:  string(payload),
		RunAt:    now,
		Identity: jobregistry.Identity{ScopeID: account.WorkspaceID},
		Coalesce: true,
	})
	return err
}

func (s *Service) persistZernioExternalWebhookTx(
	txCtx context.Context,
	tx bun.Tx,
	latestAccount models.SocialAccount,
	latestSetting models.AccountExternalCommentSetting,
	event zernio.WebhookCommentEvent,
	comment platform.Comment,
) error {
	normalized, err := normalizeEngagementBatch(txCtx, tx, latestAccount, []platform.Comment{comment})
	if err != nil || len(normalized) == 0 {
		return err
	}
	c := normalized[0]
	c.ConversationID = textutil.FirstNonEmpty(strings.TrimSpace(c.ConversationID), event.PostID)

	safeURL := safeExternalURL(event.PostURL)
	now := s.now()
	excerpt := boundedText(event.PostExcerpt, 280)

	if event.Truncated && !c.Deleted {
		return s.enqueueTruncatedZernioExternalSyncTx(txCtx, tx, latestAccount, latestSetting, event.PostID, excerpt, safeURL, now)
	}

	subject := inboxactivity.EngagementSubject{
		Kind:     "comment",
		RemoteID: event.PostID,
		URL:      safeURL,
	}
	subjectRaw, err := json.Marshal(subject)
	if err != nil {
		return err
	}

	commentTime := platform.ProviderTime(c.CreatedAt)
	backfilled := commentTime.IsZero() || commentTime.Before(latestSetting.EnabledAt)
	item, isNew, err := s.persistEngagementCommentWithOptions(txCtx, tx, models.Rendition{}, latestAccount, c, string(subjectRaw), backfilled, now)
	if err != nil {
		return err
	}

	if !c.Deleted && (excerpt != "" || safeURL != "") {
		if _, err := upsertZernioWebhookPostMetadataTx(txCtx, tx, latestAccount, event.PostID, excerpt, safeURL, false, now); err != nil {
			return err
		}
	}

	return s.notifyExternalCommentIfLiveTx(txCtx, tx, latestAccount, item, backfilled, isNew, c.Deleted)
}

func maskZernioWebhookCapabilities(comment platform.Comment, features platform.ConnectionFeatures) platform.Comment {
	if features == nil {
		return comment
	}
	sup := features.EngagementSupport()
	if !sup.Enabled {
		return comment
	}
	comment.CanReply = comment.CanReply && sup.CanReply
	comment.CanDelete = comment.CanDelete && sup.CanDelete
	comment.CanHide = comment.CanHide && sup.CanHide
	comment.CanLike = comment.CanLike && sup.CanLike
	comment.CanUnlike = comment.CanUnlike && sup.CanLike
	return comment
}

func (s *Service) matchZernioWebhookRenditionWithDB(ctx context.Context, db bun.IDB, account models.SocialAccount, postID string) (models.Rendition, bool, error) {
	postID = strings.TrimSpace(postID)
	if postID == "" {
		return models.Rendition{}, false, nil
	}
	var rendition models.Rendition
	err := db.NewSelect().Model(&rendition).
		Where("social_account_id = ? AND status = ? AND external_id = ?", account.ID, models.RenditionStatusPublished, postID).
		Order("updated_at DESC").
		Limit(1).
		Scan(ctx)
	if err == nil {
		return rendition, true, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return models.Rendition{}, false, err
	}

	ownIDs, err := ownpostidentity.LoadPublishedIDs(ctx, db, account)
	if err != nil {
		return models.Rendition{}, false, err
	}
	if !ownpostidentity.MatchesPublished(account.Platform, postID, nil, ownIDs) {
		return models.Rendition{}, false, nil
	}

	// Post is known to be authored by OpenPost; resolve its rendition via
	// segments, normalized external_id, or provider deliveries.
	if found, ok, err := s.findPublishedRenditionByCandidatesWithDB(ctx, db, account, []string{postID}); err != nil {
		return models.Rendition{}, true, err
	} else if ok {
		return found, true, nil
	}
	return models.Rendition{}, true, nil
}

func escapeSQLLikePattern(value string) string {
	replacer := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return "%" + replacer.Replace(value) + "%"
}

func addSQLLikeConditions(q *bun.SelectQuery, columns, patterns []string) *bun.SelectQuery {
	return q.WhereGroup(" AND ", func(sq *bun.SelectQuery) *bun.SelectQuery {
		for _, col := range columns {
			for _, pat := range patterns {
				sq = sq.WhereOr(col+` LIKE ? ESCAPE '\'`, pat)
			}
		}
		return sq
	})
}

func matchesPublishedRef(platformName, externalID, externalURL string, seen map[string]struct{}) bool {
	trimmedID := strings.TrimSpace(externalID)
	if trimmedID != "" {
		if ownpostidentity.MatchesPublished(platformName, trimmedID, nil, seen) {
			return true
		}
		if platformName == "instagram" && strings.Contains(trimmedID, ",") {
			for _, part := range strings.Split(trimmedID, ",") {
				if ownpostidentity.MatchesPublished(platformName, part, nil, seen) {
					return true
				}
			}
		}
	}
	if platformName == "tiktok" {
		if trimmedURL := strings.TrimSpace(externalURL); trimmedURL != "" {
			if ownpostidentity.MatchesPublished("tiktok", trimmedURL, nil, seen) {
				return true
			}
		}
	}
	return false
}

func (s *Service) findPublishedRenditionByCandidates(ctx context.Context, account models.SocialAccount, candidates []string) (models.Rendition, bool, error) {
	return s.findPublishedRenditionByCandidatesWithDB(ctx, s.db, account, candidates)
}

func normalizePublishedCandidates(platformName string, candidates []string) ([]string, map[string]struct{}) {
	clean := make([]string, 0, len(candidates)*2)
	seen := make(map[string]struct{}, len(candidates)*2)
	add := func(value string) {
		if value == "" {
			return
		}
		if _, ok := seen[value]; !ok {
			seen[value] = struct{}{}
			clean = append(clean, value)
		}
	}
	for _, raw := range candidates {
		trimmed := strings.TrimSpace(raw)
		add(trimmed)
		if trimmed != "" {
			add(platform.NativePostPublishedIdentity(platformName, trimmed))
		}
	}
	return clean, seen
}

func findPublishedRenditionExactWithDB(ctx context.Context, db bun.IDB, accountID string, clean []string) (models.Rendition, bool, error) {
	var rendition models.Rendition
	err := db.NewSelect().Model(&rendition).
		Where("social_account_id = ? AND status = ? AND external_id IN (?)", accountID, models.RenditionStatusPublished, bun.List(clean)).
		Order("updated_at DESC").
		Limit(1).
		Scan(ctx)
	if err == nil {
		return rendition, true, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return models.Rendition{}, false, err
	}

	err = db.NewSelect().Model(&rendition).
		Join("JOIN rendition_segments AS rs ON rs.rendition_id = rendition.id").
		Where("rendition.social_account_id = ? AND rendition.status = ? AND rs.external_id IN (?)", accountID, models.RenditionStatusPublished, bun.List(clean)).
		Order("rendition.updated_at DESC").
		Limit(1).
		Scan(ctx)
	if err == nil {
		return rendition, true, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return models.Rendition{}, false, err
	}

	err = db.NewSelect().Model(&rendition).
		Join("JOIN provider_deliveries AS pd ON pd.rendition_id = rendition.id").
		Where("pd.social_account_id = ? AND rendition.status = ? AND pd.external_id IN (?)", accountID, models.RenditionStatusPublished, bun.List(clean)).
		Order("rendition.updated_at DESC").
		Limit(1).
		Scan(ctx)
	if err == nil {
		return rendition, true, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return models.Rendition{}, false, err
	}
	return models.Rendition{}, false, nil
}

func applyPublishedRefLikeFilters(q *bun.SelectQuery, idCol, urlCol string, isTikTok bool, patterns []string) *bun.SelectQuery {
	if isTikTok {
		coalescedID := "COALESCE(" + idCol + ", '')"
		coalescedURL := "COALESCE(" + urlCol + ", '')"
		q = q.Where("(" + coalescedID + " <> '' OR " + coalescedURL + " <> '')")
		return addSQLLikeConditions(q, []string{coalescedID, coalescedURL}, patterns)
	}
	q = q.Where(idCol + " <> ''")
	return addSQLLikeConditions(q, []string{idCol}, patterns)
}

func findPublishedRenditionByRefQueryWithDB(
	ctx context.Context,
	db bun.IDB,
	account models.SocialAccount,
	query *bun.SelectQuery,
	seen map[string]struct{},
) (models.Rendition, bool, error) {
	type refRow struct {
		RenditionID string `bun:"rendition_id"`
		ExternalID  string `bun:"external_id"`
		ExternalURL string `bun:"external_url"`
	}
	var refs []refRow
	if err := query.Order("r.updated_at DESC").Scan(ctx, &refs); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return models.Rendition{}, false, err
	}
	var rendition models.Rendition
	for _, ref := range refs {
		if !matchesPublishedRef(account.Platform, ref.ExternalID, ref.ExternalURL, seen) {
			continue
		}
		err := db.NewSelect().Model(&rendition).Where("id = ?", ref.RenditionID).Scan(ctx)
		if err == nil {
			return rendition, true, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return models.Rendition{}, false, err
		}
	}
	return models.Rendition{}, false, nil
}

func findPublishedRenditionFallbackWithDB(
	ctx context.Context,
	db bun.IDB,
	account models.SocialAccount,
	clean []string,
	seen map[string]struct{},
) (models.Rendition, bool, error) {
	// Normalized SQL-narrowed fallback across renditions, rendition_segments,
	// and provider_deliveries for composite receipts (e.g. Bluesky JSON,
	// Instagram comma-separated IDs, and TikTok share URLs).
	patterns := make([]string, 0, len(clean))
	for _, c := range clean {
		patterns = append(patterns, escapeSQLLikePattern(c))
	}
	isTikTok := account.Platform == "tiktok"

	var matchedRenditions []models.Rendition
	rendQuery := applyPublishedRefLikeFilters(
		db.NewSelect().Model(&matchedRenditions).Where("social_account_id = ? AND status = ?", account.ID, models.RenditionStatusPublished),
		"external_id", "external_url", isTikTok, patterns,
	)
	if err := rendQuery.Order("updated_at DESC").Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return models.Rendition{}, false, err
	}
	for _, row := range matchedRenditions {
		if matchesPublishedRef(account.Platform, row.ExternalID, string(row.ExternalURL), seen) {
			return row, true, nil
		}
	}

	segQuery := applyPublishedRefLikeFilters(
		db.NewSelect().
			TableExpr("rendition_segments AS rs").
			ColumnExpr("rs.rendition_id, COALESCE(rs.external_id, '') AS external_id, COALESCE(rs.external_url, '') AS external_url").
			Join("JOIN renditions AS r ON r.id = rs.rendition_id").
			Where("r.social_account_id = ? AND r.status = ?", account.ID, models.RenditionStatusPublished),
		"rs.external_id", "rs.external_url", isTikTok, patterns,
	)
	if rendition, ok, err := findPublishedRenditionByRefQueryWithDB(ctx, db, account, segQuery, seen); err != nil || ok {
		return rendition, ok, err
	}

	delQuery := db.NewSelect().
		TableExpr("provider_deliveries AS pd").
		ColumnExpr("pd.rendition_id, COALESCE(pd.external_id, '') AS external_id, COALESCE(pd.external_url, '') AS external_url").
		Join("JOIN renditions AS r ON r.id = pd.rendition_id").
		Where("pd.social_account_id = ? AND r.social_account_id = ? AND r.status = ?", account.ID, account.ID, models.RenditionStatusPublished)
	if account.WorkspaceID != "" {
		delQuery = delQuery.Where("pd.workspace_id = ?", account.WorkspaceID)
	}
	delQuery = applyPublishedRefLikeFilters(delQuery, "pd.external_id", "pd.external_url", isTikTok, patterns)
	return findPublishedRenditionByRefQueryWithDB(ctx, db, account, delQuery, seen)
}

func (s *Service) findPublishedRenditionByCandidatesWithDB(ctx context.Context, db bun.IDB, account models.SocialAccount, candidates []string) (models.Rendition, bool, error) {
	clean, seen := normalizePublishedCandidates(account.Platform, candidates)
	if len(clean) == 0 {
		return models.Rendition{}, false, nil
	}
	if rendition, ok, err := findPublishedRenditionExactWithDB(ctx, db, account.ID, clean); err != nil || ok {
		return rendition, ok, err
	}
	return findPublishedRenditionFallbackWithDB(ctx, db, account, clean, seen)
}

func (s *Service) applyZernioRenditionWebhook(
	ctx context.Context,
	account models.SocialAccount,
	rendition models.Rendition,
	postID string,
	comment platform.Comment,
	truncated bool,
) error {
	return s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockWorkspace(txCtx, tx, account.WorkspaceID); err != nil {
			return err
		}
		currentAuthority, err := s.loadActivityAuthority(txCtx, tx, account.ID)
		if errors.Is(err, errActivityInactive) {
			return nil
		}
		if err != nil {
			return err
		}
		if currentAuthority.Account.PublishingConnectionID == "" {
			return nil
		}
		return s.applyZernioRenditionWebhookTx(txCtx, tx, currentAuthority.Account, rendition, postID, comment, truncated)
	})
}

func (s *Service) applyZernioRenditionWebhookTx(
	ctx context.Context,
	tx bun.Tx,
	account models.SocialAccount,
	rendition models.Rendition,
	postID string,
	comment platform.Comment,
	truncated bool,
) error {
	normalized, err := normalizeEngagementBatch(ctx, tx, account, []platform.Comment{comment})
	if err != nil {
		return err
	}
	if len(normalized) == 0 {
		return nil
	}
	c := normalized[0]
	c.ConversationID = textutil.FirstNonEmpty(strings.TrimSpace(c.ConversationID), postID)

	if truncated && !c.Deleted {
		payload, _ := json.Marshal(subjectJob{ID: rendition.ID})
		_, _, err := jobregistry.Enqueue(ctx, tx, jobregistry.Spec{
			Type:     JobTypeEngagementSync,
			Payload:  string(payload),
			RunAt:    s.now(),
			Identity: jobregistry.Identity{ScopeID: account.WorkspaceID},
			Coalesce: true,
		})
		return err
	}

	var publication models.Publication
	_ = tx.NewSelect().Model(&publication).Where("id = ?", rendition.PublicationID).Scan(ctx)

	item, isNew, err := s.persistEngagementCommentWithOptions(ctx, tx, rendition, account, c, "", false, s.now())
	if err != nil {
		return err
	}
	if isNew && !c.Deleted && item.ID != "" {
		return s.notifyNewEngagement(ctx, tx, publication, rendition, account, item)
	}
	return nil
}

func upsertZernioWebhookPostMetadataTx(
	ctx context.Context,
	tx bun.Tx,
	account models.SocialAccount,
	postID, excerpt string,
	postURL weblink.Link,
	truncated bool,
	now time.Time,
) (string, error) {
	var existing models.ExternalPostEngagementSyncState
	err := tx.NewSelect().Model(&existing).
		Where("social_account_id = ? AND external_post_id = ?", account.ID, postID).
		Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		status := "ok"
		nextSync := now.Add(10 * time.Minute)
		storedExcerpt := excerpt
		if truncated {
			status = "pending"
			nextSync = now
			storedExcerpt = ""
		}
		row := &models.ExternalPostEngagementSyncState{
			ID:                uuid.NewString(),
			WorkspaceID:       account.WorkspaceID,
			SocialAccountID:   account.ID,
			Platform:          account.Platform,
			ExternalPostID:    postID,
			PostExcerpt:       storedExcerpt,
			PostURL:           postURL,
			MetadataFetchedAt: now,
			Status:            status,
			NextSyncAt:        nextSync,
			CreatedAt:         now,
			UpdatedAt:         now,
		}
		if _, insertErr := tx.NewInsert().Model(row).Exec(ctx); insertErr != nil {
			return "", insertErr
		}
		return row.ID, nil
	}
	if err != nil {
		return "", err
	}
	update := tx.NewUpdate().Model((*models.ExternalPostEngagementSyncState)(nil)).
		Set("metadata_fetched_at = ?", now).
		Set("updated_at = ?", now).
		Where("id = ?", existing.ID)
	if !truncated && excerpt != "" {
		update = update.Set("post_excerpt = ?", excerpt)
	}
	if postURL != "" {
		update = update.Set("post_url = ?", postURL)
	}
	if truncated {
		update = update.Set("next_sync_at = ?", now)
	}
	if _, err := update.Exec(ctx); err != nil {
		return "", err
	}
	return existing.ID, nil
}
