package analytics

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/contentfreshness"
	"github.com/openpost/backend/internal/services/dataretention"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/services/usage"
	"github.com/openpost/backend/internal/weblink"
	"github.com/uptrace/bun"
)

const (
	JobTypeSweep         = jobregistry.TypeAnalyticsSweep
	JobTypeExternalSync  = jobregistry.TypeAnalyticsExternal
	JobTypeAccountSync   = jobregistry.TypeAnalyticsAccount
	JobTypeRenditionSync = jobregistry.TypeAnalyticsRendition

	subjectAccount   = "account"
	subjectRendition = "rendition"

	sweepInterval  = 15 * time.Minute
	accountCadence = 24 * time.Hour
)

type TokenSource interface {
	GetValidAccessToken(ctx context.Context, accountID string) (string, error)
}

type FeatureGate interface {
	IsEffectiveEnabled(ctx context.Context, accountID, feature string) (bool, error)
}

type analyticsReadiness interface {
	DecideAccountOperation(context.Context, models.SocialAccount, providerreadiness.Operation, providerreadiness.ExecutionIntent) providerreadiness.Decision
}

type Service struct {
	freshness          *contentfreshness.Service
	ConnectionFeatures platform.FeatureResolver
	db                 *bun.DB
	tokenSource        TokenSource
	providersMu        sync.RWMutex
	providers          map[string]platform.Adapter
	sources            map[string]platform.AnalyticsAdapter
	now                func() time.Time
	featureGate        FeatureGate
	readiness          analyticsReadiness
	usage              *usage.Service
	cursorSigningKey   []byte
}

func NewService(db *bun.DB, tokenSource TokenSource) *Service {
	cursorSigningKey := make([]byte, 32)
	if _, err := rand.Read(cursorSigningKey); err != nil {
		fallback := sha256.Sum256([]byte(uuid.NewString()))
		cursorSigningKey = fallback[:]
	}
	return &Service{
		db:               db,
		tokenSource:      tokenSource,
		providers:        make(map[string]platform.Adapter),
		sources:          make(map[string]platform.AnalyticsAdapter),
		now:              func() time.Time { return time.Now().UTC() },
		cursorSigningKey: cursorSigningKey,
	}
}

func (s *Service) SetFreshness(service *contentfreshness.Service) { s.freshness = service }

func (s *Service) SetUsage(service *usage.Service) { s.usage = service }

func (s *Service) SetCursorSigningKey(secret string) {
	if s == nil || strings.TrimSpace(secret) == "" {
		return
	}
	digest := sha256.Sum256([]byte("openpost:analytics-cursor:" + secret))
	s.cursorSigningKey = append([]byte(nil), digest[:]...)
}

func (s *Service) SetProvider(name string, adapter platform.Adapter) {
	s.providersMu.Lock()
	defer s.providersMu.Unlock()
	s.providers[name] = adapter
}

// SetExternalSource registers the analytics adapter for a platform that has
// no OAuth provider adapter. Telegram is bot-based, so its connection service
// serves account analytics (member counts) through this side channel. There
// is no generic external-source registry: operator-configured sources are gone.
func (s *Service) SetExternalSource(platformName string, adapter platform.AnalyticsAdapter) {
	s.providersMu.Lock()
	defer s.providersMu.Unlock()
	s.sources[strings.ToLower(strings.TrimSpace(platformName))] = adapter
}

func (s *Service) SetFeatureGate(g FeatureGate) {
	s.featureGate = g
}

func (s *Service) SetProviderReadiness(readiness *providerreadiness.Service) {
	if readiness == nil {
		s.readiness = nil
		return
	}
	s.readiness = readiness
}

func (s *Service) isProviderOperationEnabled(ctx context.Context, account models.SocialAccount) bool {
	if !providerreadiness.AccountOperationApplies(account, providerreadiness.OperationAnalytics) {
		return true
	}
	if s.readiness == nil {
		return false
	}
	decision := s.readiness.DecideAccountOperation(ctx, account, providerreadiness.OperationAnalytics, providerreadiness.ExecutionIntentProduction)
	return decision.AnalyticsReady
}

func (s *Service) isAnalyticsEnabled(ctx context.Context, accountID string) bool {
	if s.featureGate == nil {
		return false
	}
	enabled, err := s.featureGate.IsEffectiveEnabled(ctx, accountID, "analytics")
	if err != nil {
		return false
	}
	return enabled
}

func (s *Service) ScheduleSweep(ctx context.Context, runAt time.Time) error {
	payload, err := json.Marshal(struct {
		ScheduledFor string `json:"scheduled_for"`
	}{ScheduledFor: runAt.UTC().Truncate(time.Minute).Format(time.RFC3339)})
	if err != nil {
		return fmt.Errorf("encode analytics sweep: %w", err)
	}
	_, err = s.enqueue(ctx, "", JobTypeSweep, string(payload), runAt)
	return err
}

func (s *Service) HandleJob(ctx context.Context, jobType, payload string) error {
	switch jobType {
	case JobTypeSweep:
		return s.handleSweep(ctx)
	case JobTypeAccountSync, JobTypeExternalSync:
		var input struct {
			OnConnect bool   `json:"on_connect"`
			AccountID string `json:"account_id"`
		}
		if err := json.Unmarshal([]byte(payload), &input); err != nil || strings.TrimSpace(input.AccountID) == "" {
			return fmt.Errorf("decode analytics account job")
		}
		if jobType == JobTypeExternalSync {
			if input.OnConnect {
				if err := s.startExternalOnConnect(ctx, input.AccountID); err != nil {
					return err
				}
			}
			return s.syncExternal(ctx, input.AccountID)
		}
		return s.syncAccount(ctx, input.AccountID)
	case JobTypeRenditionSync:
		var input struct {
			RenditionID string `json:"rendition_id"`
		}
		if err := json.Unmarshal([]byte(payload), &input); err != nil || strings.TrimSpace(input.RenditionID) == "" {
			return fmt.Errorf("decode analytics rendition job")
		}
		return s.syncRendition(ctx, input.RenditionID)
	default:
		return fmt.Errorf("unsupported analytics job type %q", jobType)
	}
}

func (s *Service) RefreshWorkspace(ctx context.Context, workspaceID string) (int, error) {
	return s.enqueueWorkspace(ctx, workspaceID, true)
}

func (s *Service) handleSweep(ctx context.Context) error {
	if err := s.ScheduleSweep(ctx, s.now().Add(sweepInterval)); err != nil {
		return err
	}
	if err := dataretention.PurgeYouTube(ctx, s.db, s.now(), "", ""); err != nil {
		return err
	}
	var workspaces []string
	if err := s.db.NewSelect().
		Model((*models.SocialAccount)(nil)).
		ColumnExpr("DISTINCT workspace_id").
		Where("is_active = ?", true).
		Scan(ctx, &workspaces); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("list analytics workspaces: %w", err)
	}
	var sweepErr error
	for _, workspaceID := range workspaces {
		if _, err := s.enqueueWorkspace(ctx, workspaceID, false); err != nil {
			sweepErr = errors.Join(sweepErr, err)
		}
	}
	return sweepErr
}

func (s *Service) enqueueWorkspace(ctx context.Context, workspaceID string, force bool) (int, error) {
	now := s.now()
	accounts, err := s.listAnalyticsAccounts(ctx, workspaceID)
	if err != nil {
		return 0, err
	}
	accountByID := make(map[string]models.SocialAccount, len(accounts))
	for _, account := range accounts {
		accountByID[account.ID] = account
	}

	queued, accountErr := s.enqueueAccountJobs(ctx, accounts, force, now)
	renditions, err := s.listAnalyticsRenditions(ctx, workspaceID, force, now)
	if err != nil {
		return queued, errors.Join(accountErr, err)
	}
	renditionJobs, renditionErr := s.enqueueRenditionJobs(ctx, renditions, accountByID, force, now)
	externalJobs, externalErr := s.enqueueExternal(ctx, workspaceID, now, force)
	return queued + renditionJobs + externalJobs, errors.Join(accountErr, renditionErr, externalErr)
}

func (s *Service) listAnalyticsAccounts(ctx context.Context, workspaceID string) ([]models.SocialAccount, error) {
	var accounts []models.SocialAccount
	if err := s.db.NewSelect().
		Model(&accounts).
		Where("workspace_id = ? AND is_active = ?", workspaceID, true).
		Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("list analytics accounts: %w", err)
	}
	return accounts, nil
}

func (s *Service) enqueueAccountJobs(ctx context.Context, accounts []models.SocialAccount, force bool, now time.Time) (int, error) {
	queued := 0
	var combined error
	for _, account := range accounts {
		inserted, err := s.enqueueAccountJob(ctx, account, force, now)
		if err != nil {
			combined = errors.Join(combined, err)
			continue
		}
		if inserted {
			queued++
		}
	}
	return queued, combined
}

func (s *Service) enqueueAccountJob(ctx context.Context, account models.SocialAccount, force bool, now time.Time) (bool, error) {
	if !s.isAnalyticsEnabled(ctx, account.ID) {
		return false, s.recordUnavailable(ctx, subjectAccount, account.ID, account, platform.AnalyticsStatusPermissionRequired, "feature_disabled", "Analytics is disabled for this account.")
	}
	if !s.isProviderOperationEnabled(ctx, account) {
		return false, s.recordUnavailable(ctx, subjectAccount, account.ID, account, platform.AnalyticsStatusPermissionRequired, "provider_readiness_blocked", "Provider analytics readiness is disabled.")
	}
	adapter := s.analyticsAdapter(account)
	if adapter == nil {
		return false, s.recordUnavailable(ctx, subjectAccount, account.ID, account, platform.AnalyticsStatusUnsupported, "analytics_not_supported", "This provider does not expose account analytics in OpenPost.")
	}
	support := analyticsSupportForAccount(adapter, account)
	if !support.Account {
		return false, s.recordUnavailable(ctx, subjectAccount, account.ID, account, platform.AnalyticsStatusUnsupported, "account_analytics_not_supported", support.AccountUnavailable)
	}
	if missing := platform.MissingAnalyticsScopes(account.GrantedScopes, support.AccountRequiredScopes); len(missing) > 0 {
		return false, s.recordUnavailable(ctx, subjectAccount, account.ID, account, platform.AnalyticsStatusPermissionRequired, "missing_scope", missingScopeMessage(missing))
	}
	due, err := s.subjectDue(ctx, subjectAccount, account.ID, account, now)
	if err != nil {
		return false, err
	}
	if !force && !due {
		return false, nil
	}
	payload, err := json.Marshal(struct {
		AccountID string `json:"account_id"`
	}{AccountID: account.ID})
	if err != nil {
		return false, fmt.Errorf("encode analytics account job: %w", err)
	}
	return s.enqueue(ctx, account.WorkspaceID, JobTypeAccountSync, string(payload), now)
}

func (s *Service) listAnalyticsRenditions(ctx context.Context, workspaceID string, force bool, now time.Time) ([]models.Rendition, error) {
	var renditions []models.Rendition
	query := s.db.NewSelect().Model(&renditions).
		Join("JOIN publications AS publication ON publication.id = rendition.publication_id").
		Where("publication.workspace_id = ?", workspaceID).
		Where("publication.status = ?", models.PublicationStatusPublished).
		Where("rendition.status = ?", models.RenditionStatusPublished)
	// Background collection keeps its existing bounded cadence. An explicit
	// Workspace refresh can collect older published content through the same
	// permission, provider-readiness, deduplication, and rate-limit gates.
	if !force {
		query = query.Where("COALESCE(publication.actual_run_at, publication.updated_at) >= ?", now.Add(-7*24*time.Hour))
	}
	if err := query.Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("list analytics renditions: %w", err)
	}
	return renditions, nil
}

func (s *Service) enqueueRenditionJobs(
	ctx context.Context,
	renditions []models.Rendition,
	accountByID map[string]models.SocialAccount,
	force bool,
	now time.Time,
) (int, error) {
	queued := 0
	var combined error
	for _, rendition := range renditions {
		account, ok := accountByID[rendition.SocialAccountID]
		if !ok {
			var err error
			account, err = s.resolveRenditionAnalyticsAccount(ctx, rendition.SocialAccountID)
			if err != nil {
				combined = errors.Join(combined, err)
				continue
			}
			if account.ID == "" {
				continue
			}
		}
		inserted, err := s.enqueueRenditionJob(ctx, rendition, account, force, now)
		if err != nil {
			combined = errors.Join(combined, err)
			continue
		}
		if inserted {
			queued++
		}
	}
	return queued, combined
}

func (s *Service) enqueueRenditionJob(
	ctx context.Context,
	rendition models.Rendition,
	account models.SocialAccount,
	force bool,
	now time.Time,
) (bool, error) {
	if telegramChannel(account) {
		return false, nil // Reaction totals arrive through authenticated channel updates.
	}
	if !s.isAnalyticsEnabled(ctx, account.ID) {
		return false, s.recordUnavailable(ctx, subjectRendition, rendition.ID, account, platform.AnalyticsStatusPermissionRequired, "feature_disabled", "Analytics is disabled for this account.")
	}
	if !s.isProviderOperationEnabled(ctx, account) {
		return false, s.recordUnavailable(ctx, subjectRendition, rendition.ID, account, platform.AnalyticsStatusPermissionRequired, "provider_readiness_blocked", "Provider analytics readiness is disabled.")
	}
	adapter := s.analyticsAdapter(account)
	if adapter == nil {
		return false, s.recordUnavailable(ctx, subjectRendition, rendition.ID, account, platform.AnalyticsStatusUnsupported, "analytics_not_supported", "This provider does not expose content analytics in OpenPost.")
	}
	support := analyticsSupportForAccount(adapter, account)
	if !support.Content {
		return false, s.recordUnavailable(ctx, subjectRendition, rendition.ID, account, platform.AnalyticsStatusUnsupported, "content_analytics_not_supported", support.ContentUnavailable)
	}
	if missing := platform.MissingAnalyticsScopes(account.GrantedScopes, support.ContentRequiredScopes); len(missing) > 0 {
		return false, s.recordUnavailable(ctx, subjectRendition, rendition.ID, account, platform.AnalyticsStatusPermissionRequired, "missing_scope", missingScopeMessage(missing))
	}
	if !force {
		due, err := s.subjectDue(ctx, subjectRendition, rendition.ID, account, now)
		if err != nil {
			return false, err
		}
		if !due {
			return false, nil
		}
		publishedAt, err := s.renditionPublishedAt(ctx, rendition.PublicationID)
		if err != nil {
			return false, err
		}
		if providerContentCadence(rendition.Platform, now.Sub(publishedAt)) == 0 {
			return false, nil
		}
	}
	payload, err := json.Marshal(struct {
		RenditionID string `json:"rendition_id"`
	}{RenditionID: rendition.ID})
	if err != nil {
		return false, fmt.Errorf("encode analytics rendition job: %w", err)
	}
	return s.enqueue(ctx, account.WorkspaceID, JobTypeRenditionSync, string(payload), now)
}

func (s *Service) syncAccount(ctx context.Context, accountID string) error {
	var account models.SocialAccount
	if err := s.db.NewSelect().Model(&account).Where("id = ? AND is_active = ?", accountID, true).Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return fmt.Errorf("load analytics account: %w", err)
	}
	if !s.isAnalyticsEnabled(ctx, account.ID) {
		return s.recordUnavailable(ctx, subjectAccount, account.ID, account, platform.AnalyticsStatusPermissionRequired, "feature_disabled", "Analytics is disabled for this account.")
	}
	if !s.isProviderOperationEnabled(ctx, account) {
		return s.recordUnavailable(ctx, subjectAccount, account.ID, account, platform.AnalyticsStatusPermissionRequired, "provider_readiness_blocked", "Provider analytics readiness is disabled.")
	}
	if due, dueErr := s.isDirectXSyncDue(ctx, subjectAccount, account.ID, account); dueErr != nil || !due {
		return dueErr
	}
	adapter := s.analyticsAdapter(account)
	if adapter == nil {
		return s.recordUnavailable(ctx, subjectAccount, account.ID, account, platform.AnalyticsStatusUnsupported, "analytics_not_supported", "")
	}
	support := analyticsSupportForAccount(adapter, account)
	if !support.Account {
		return s.recordUnavailable(ctx, subjectAccount, account.ID, account, platform.AnalyticsStatusUnsupported, "account_analytics_not_supported", support.AccountUnavailable)
	}
	if missing := platform.MissingAnalyticsScopes(account.GrantedScopes, support.AccountRequiredScopes); len(missing) > 0 {
		return s.recordUnavailable(ctx, subjectAccount, account.ID, account, platform.AnalyticsStatusPermissionRequired, "missing_scope", missingScopeMessage(missing))
	}
	token, err := s.analyticsAccessToken(ctx, adapter, account.ID)
	if err != nil {
		return s.recordFailure(ctx, subjectAccount, account.ID, account, adapter, err)
	}
	return s.syncAccountReports(ctx, account, adapter, token)
}

func (s *Service) syncAccountReports(ctx context.Context, account models.SocialAccount, adapter platform.AnalyticsAdapter, token string) error {
	now := s.now()
	request := platform.AccountAnalyticsRequest{
		AccountID:            account.AccountID,
		GrantedScopes:        strings.Fields(account.GrantedScopes),
		CapabilityState:      analyticsCapabilityState(account.CapabilityState),
		ReportingPeriodStart: now.AddDate(0, 0, -30),
		ReportingPeriodEnd:   now,
	}
	settle, costErr := s.reserveAnalyticsReadCost(ctx, account, usage.XOperationUserRead, 1)
	if costErr != nil {
		return s.recordFailure(ctx, subjectAccount, account.ID, account, adapter, costErr)
	}
	values, metadata, err := fetchAccountMeasurements(ctx, adapter, token, request, account.Platform)
	settle(err)
	// LinkedIn's follower and post reports have independent permissions.
	independent := account.Platform == "linkedin" && account.PublishingConnectionID == ""
	if err != nil {
		status, _, _ := classifyAnalyticsError(err)
		if !independent || ctx.Err() != nil || status == platform.AnalyticsStatusRateLimited {
			return s.recordFailure(ctx, subjectAccount, account.ID, account, adapter, err)
		}
	}
	dailyRows, dailyErr := fetchAccountDailyReportRows(ctx, adapter, token, request, now)
	if dailyErr != nil {
		if independent && err == nil && len(values) > 0 {
			if saveErr := s.recordSuccess(ctx, account, nil, values, metadata, accountCadence); saveErr != nil {
				return saveErr
			}
		}
		return s.recordFailure(ctx, subjectAccount, account.ID, account, adapter, dailyErr)
	}
	if err != nil {
		return s.savePartialLinkedInReport(ctx, account, adapter, dailyRows, now, err)
	}
	return s.recordSuccessWithDailyReports(ctx, account, nil, values, metadata, dailyRows, accountCadence)
}

func (s *Service) savePartialLinkedInReport(ctx context.Context, account models.SocialAccount, adapter platform.AnalyticsAdapter, dailyRows []platform.AccountDailyReportRow, now time.Time, cause error) error {
	// A member with no follower reading still needs tomorrow's post report.
	if status, _, _ := classifyAnalyticsError(cause); status == platform.AnalyticsStatusNotFound && len(dailyRows) > 0 {
		return s.recordSuccessWithDailyReports(ctx, account, nil, nil, nil, dailyRows, accountCadence)
	}
	records, saveErr := prepareAccountDailyReportRows(account, dailyRows, now)
	if saveErr != nil {
		return saveErr
	}
	if saveErr := upsertAccountDailyReports(ctx, s.db, records); saveErr != nil {
		return saveErr
	}
	return s.recordFailure(ctx, subjectAccount, account.ID, account, adapter, cause)
}

func (s *Service) isDirectXSyncDue(ctx context.Context, subjectType, subjectID string, account models.SocialAccount) (bool, error) {
	if account.Platform != "x" || account.PublishingConnectionID != "" {
		return true, nil
	}
	return s.subjectDue(ctx, subjectType, subjectID, account, s.now())
}

func fetchAccountDailyReportRows(
	ctx context.Context,
	adapter platform.AnalyticsAdapter,
	token string,
	request platform.AccountAnalyticsRequest,
	now time.Time,
) ([]platform.AccountDailyReportRow, error) {
	dailyAdapter, ok := adapter.(platform.AccountDailyAnalyticsAdapter)
	if !ok {
		return nil, nil
	}
	dailyRequest := request
	// Use 366 days so UTC syncs cover the full 365-day window across negative-offset timezones.
	dailyRequest.ReportingPeriodStart = now.AddDate(0, 0, -366)
	dailyRequest.ReportingPeriodEnd = now
	dailyRows, err := dailyAdapter.FetchAccountDailyAnalytics(ctx, token, dailyRequest)
	if err != nil {
		status, _, _ := classifyAnalyticsError(err)
		if status != platform.AnalyticsStatusUnsupported && status != platform.AnalyticsStatusNotFound {
			return nil, err
		}
		return nil, nil
	}
	return dailyRows, nil
}

//nolint:gocyclo // Sync keeps feature, readiness, scope, identity, and provider failure gates before one read.
func (s *Service) syncRendition(ctx context.Context, renditionID string) error {
	var rendition models.Rendition
	if err := s.db.NewSelect().Model(&rendition).Where("id = ? AND status = ?", renditionID, models.RenditionStatusPublished).Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return fmt.Errorf("load analytics rendition: %w", err)
	}
	account, err := s.resolveRenditionAnalyticsAccount(ctx, rendition.SocialAccountID)
	if err != nil {
		return err
	}
	if account.ID == "" {
		return nil
	}
	if telegramChannel(account) {
		return nil
	}
	if !s.isAnalyticsEnabled(ctx, account.ID) {
		return s.recordUnavailable(ctx, subjectRendition, rendition.ID, account, platform.AnalyticsStatusPermissionRequired, "feature_disabled", "Analytics is disabled for this account.")
	}
	if !s.isProviderOperationEnabled(ctx, account) {
		return s.recordUnavailable(ctx, subjectRendition, rendition.ID, account, platform.AnalyticsStatusPermissionRequired, "provider_readiness_blocked", "Provider analytics readiness is disabled.")
	}
	if account.Platform == "x" && account.PublishingConnectionID == "" {
		due, dueErr := s.subjectDue(ctx, subjectRendition, rendition.ID, account, s.now())
		if dueErr != nil {
			return dueErr
		}
		if !due {
			return nil
		}
	}
	adapter := s.analyticsAdapter(account)
	if adapter == nil {
		return s.recordUnavailable(ctx, subjectRendition, rendition.ID, account, platform.AnalyticsStatusUnsupported, "analytics_not_supported", "")
	}
	support := analyticsSupportForAccount(adapter, account)
	if !support.Content {
		return s.recordUnavailable(ctx, subjectRendition, rendition.ID, account, platform.AnalyticsStatusUnsupported, "content_analytics_not_supported", support.ContentUnavailable)
	}
	if missing := platform.MissingAnalyticsScopes(account.GrantedScopes, support.ContentRequiredScopes); len(missing) > 0 {
		return s.recordUnavailable(ctx, subjectRendition, rendition.ID, account, platform.AnalyticsStatusPermissionRequired, "missing_scope", missingScopeMessage(missing))
	}
	externalIDs, err := s.renditionExternalIDs(ctx, rendition)
	if err != nil {
		return err
	}
	if len(externalIDs) == 0 {
		return s.recordUnavailable(ctx, subjectRendition, rendition.ID, account, platform.AnalyticsStatusNotFound, "missing_external_id", "The published provider ID is missing.")
	}
	publishedAt, err := s.renditionPublishedAt(ctx, rendition.PublicationID)
	if err != nil {
		return err
	}
	token, err := s.analyticsAccessToken(ctx, adapter, account.ID)
	if err != nil {
		return s.recordFailure(ctx, subjectRendition, rendition.ID, account, adapter, err)
	}
	s.resolveAndStoreContentURL(ctx, adapter, token, account, &rendition)
	providerReferences, err := s.analyticsProviderReferences(ctx, adapter, rendition, account, externalIDs)
	if err != nil {
		return err
	}
	now := s.now()
	reportingStart := publishedAt
	if !reportingStart.Before(now) {
		reportingStart = now.AddDate(0, 0, -1)
	}
	request := platform.ContentAnalyticsRequest{
		PublishedByOpenPost:  true,
		CapabilityState:      analyticsCapabilityState(account.CapabilityState),
		AccountID:            account.AccountID,
		ExternalIDs:          externalIDs,
		ProviderReferences:   providerReferences,
		Profile:              rendition.Profile,
		OutputProfile:        rendition.OutputProfile,
		PublishedAt:          publishedAt,
		ReportingPeriodStart: reportingStart,
		ReportingPeriodEnd:   now,
		GrantedScopes:        strings.Fields(account.GrantedScopes),
		OwnReplyCount:        max(0, len(externalIDs)-1),
	}
	settle, costErr := s.reserveAnalyticsReadCost(ctx, account, usage.XOperationPostRead, int64(len(externalIDs)))
	if costErr != nil {
		return s.recordFailure(ctx, subjectRendition, rendition.ID, account, adapter, costErr)
	}
	values, metadata, err := fetchContentMeasurements(ctx, adapter, token, request, account.Platform)
	settle(err)
	if err != nil {
		return s.recordFailure(ctx, subjectRendition, rendition.ID, account, adapter, err)
	}
	return s.recordSuccess(ctx, account, &rendition, values, metadata, providerContentCadence(account.Platform, s.now().Sub(publishedAt)))
}

func (s *Service) resolveAndStoreContentURL(
	ctx context.Context,
	adapter platform.AnalyticsAdapter,
	accessToken string,
	account models.SocialAccount,
	rendition *models.Rendition,
) {
	if platform.IsSafeContentURL(rendition.ExternalURL) {
		return
	}
	resolved := weblink.Clean(platform.DeterministicContentURL(
		account.Platform,
		account.AccountID,
		account.AccountUsername,
		account.InstanceURL,
		rendition.ExternalID,
		rendition.OutputProfile,
	))
	if resolved == "" {
		resolver, ok := adapter.(platform.ContentURLResolver)
		if !ok {
			return
		}
		address, err := resolver.ResolveContentURL(
			ctx,
			accessToken,
			account.AccountID,
			rendition.ExternalID,
		)
		if err != nil {
			return
		}
		resolved = weblink.Clean(address)
	}
	if !platform.IsSafeContentURL(resolved) {
		return
	}
	if _, err := s.db.NewUpdate().
		Model((*models.Rendition)(nil)).
		Set("external_url = ?", resolved).
		Where("id = ?", rendition.ID).
		Exec(ctx); err == nil {
		rendition.ExternalURL = resolved
	}
}

func (s *Service) recordSuccess(
	ctx context.Context,
	account models.SocialAccount,
	rendition *models.Rendition,
	values platform.AnalyticsValues,
	metadata map[string]platform.AnalyticsMetricMetadata,
	baseCadence time.Duration,
) error {
	return s.recordSuccessWithDailyReports(ctx, account, rendition, values, metadata, nil, baseCadence)
}

func (s *Service) recordSuccessWithDailyReports(
	ctx context.Context,
	account models.SocialAccount,
	rendition *models.Rendition,
	values platform.AnalyticsValues,
	metadata map[string]platform.AnalyticsMetricMetadata,
	dailyRows []platform.AccountDailyReportRow,
	baseCadence time.Duration,
) error {
	subjectType, subjectID := subjectAccount, account.ID
	if rendition != nil {
		subjectType, subjectID = subjectRendition, rendition.ID
	}
	if values == nil {
		values = platform.AnalyticsValues{}
	}
	metricsJSON, err := json.Marshal(values)
	if err != nil {
		return fmt.Errorf("encode analytics values: %w", err)
	}
	metadataJSON, err := encodeMetricMetadata(metadata)
	if err != nil {
		return err
	}
	now := s.now()
	var dailyRecords []models.AnalyticsAccountDailyReport
	if subjectType == subjectAccount && len(dailyRows) > 0 {
		dailyRecords, err = prepareAccountDailyReportRows(account, dailyRows, now)
		if err != nil {
			return err
		}
	}
	state, err := s.loadState(ctx, subjectType, subjectID)
	if err != nil {
		return fmt.Errorf("load analytics sync state: %w", err)
	}
	streak, nextSyncAt := nextAnalyticsSyncSchedule(state, string(metricsJSON), metadataJSON, baseCadence, now)
	// Follower counts may stay flat while new daily post data arrives.
	if account.Platform == "linkedin" && len(dailyRecords) > 0 {
		streak, nextSyncAt = 0, now.Add(baseCadence)
	}

	return s.db.RunInTx(ctx, &sql.TxOptions{}, func(ctx context.Context, tx bun.Tx) error {
		captureKey := subjectType + ":" + subjectID + ":" + now.Truncate(time.Minute).Format(time.RFC3339)
		if subjectType == subjectAccount {
			if err := storeAccountAnalyticsSnapshot(ctx, tx, account, string(metricsJSON), metadataJSON, captureKey, now, dailyRecords); err != nil {
				return err
			}
		} else {
			if err := storeRenditionAnalyticsSnapshot(ctx, tx, account, rendition, string(metricsJSON), metadataJSON, captureKey, now); err != nil {
				return err
			}
		}
		return upsertState(ctx, tx, &models.AnalyticsSyncState{
			ID:                 stateID(subjectType, subjectID),
			WorkspaceID:        account.WorkspaceID,
			SubjectType:        subjectType,
			SubjectID:          subjectID,
			SocialAccountID:    account.ID,
			Platform:           account.Platform,
			Status:             string(platform.AnalyticsStatusOK),
			MetricsJSON:        string(metricsJSON),
			MetricMetadataJSON: metadataJSON,
			LastAttemptedAt:    now,
			LastSuccessAt:      now,
			NextSyncAt:         nextSyncAt,
			UnchangedStreak:    streak,
			CreatedAt:          now,
			UpdatedAt:          now,
		})
	})
}

func nextAnalyticsSyncSchedule(
	state *models.AnalyticsSyncState,
	metricsJSON, metadataJSON string,
	baseCadence time.Duration,
	now time.Time,
) (int, time.Time) {
	unchanged := state != nil && database.SameJSON(state.MetricsJSON, metricsJSON) && database.SameJSON(state.MetricMetadataJSON, metadataJSON)
	streak := 0
	if unchanged {
		streak = state.UnchangedStreak + 1
	}
	multiplier := 1 << min(streak, 3)
	if baseCadence <= 0 {
		return streak, time.Time{}
	}
	return streak, now.Add(baseCadence * time.Duration(multiplier))
}

func storeAccountAnalyticsSnapshot(
	ctx context.Context,
	tx bun.Tx,
	account models.SocialAccount,
	metricsJSON, metadataJSON, captureKey string,
	now time.Time,
	dailyRecords []models.AnalyticsAccountDailyReport,
) error {
	snapshot := &models.AnalyticsAccountSnapshot{
		ID:                 uuid.NewString(),
		WorkspaceID:        account.WorkspaceID,
		SocialAccountID:    account.ID,
		Platform:           account.Platform,
		MetricsJSON:        metricsJSON,
		MetricMetadataJSON: metadataJSON,
		CapturedAt:         now,
		CaptureKey:         captureKey,
	}
	if _, err := tx.NewInsert().Model(snapshot).On("CONFLICT DO NOTHING").Exec(ctx); err != nil {
		return fmt.Errorf("store account analytics snapshot: %w", err)
	}
	return upsertAccountDailyReports(ctx, tx, dailyRecords)
}

func storeRenditionAnalyticsSnapshot(
	ctx context.Context,
	tx bun.Tx,
	account models.SocialAccount,
	rendition *models.Rendition,
	metricsJSON, metadataJSON, captureKey string,
	now time.Time,
) error {
	if !rendition.RemoteUnavailableAt.IsZero() {
		if _, err := tx.NewUpdate().Model(rendition).WherePK().
			Where("external_id = ? AND remote_unavailable_at = ?", rendition.ExternalID, rendition.RemoteUnavailableAt).
			Set("remote_unavailable_at = NULL").Exec(ctx); err != nil {
			return fmt.Errorf("restore remote post availability: %w", err)
		}
	}
	snapshot := &models.AnalyticsRenditionSnapshot{
		ID:                 uuid.NewString(),
		WorkspaceID:        account.WorkspaceID,
		PublicationID:      rendition.PublicationID,
		RenditionID:        rendition.ID,
		SocialAccountID:    account.ID,
		Platform:           account.Platform,
		MetricsJSON:        metricsJSON,
		MetricMetadataJSON: metadataJSON,
		CapturedAt:         now,
		CaptureKey:         captureKey,
	}
	if _, err := tx.NewInsert().Model(snapshot).On("CONFLICT DO NOTHING").Exec(ctx); err != nil {
		return fmt.Errorf("store rendition analytics snapshot: %w", err)
	}
	return nil
}

func (s *Service) recordUnavailable(ctx context.Context, subjectType, subjectID string, account models.SocialAccount, status platform.AnalyticsStatus, code, message string) error {
	now := s.now()
	message = strings.TrimSpace(message)
	state, err := s.loadState(ctx, subjectType, subjectID)
	if err != nil {
		return fmt.Errorf("load unavailable analytics sync state: %w", err)
	}
	if state != nil && state.Status == string(status) && state.ErrorCode == code && state.ErrorMessage == message {
		return nil
	}
	next := time.Time{}
	if status == platform.AnalyticsStatusPermissionRequired {
		next = now.Add(accountCadence)
	}
	metricsJSON := "{}"
	metadataJSON := "{}"
	lastSuccessAt := time.Time{}
	unchangedStreak := 0
	if state != nil {
		metricsJSON = state.MetricsJSON
		metadataJSON = state.MetricMetadataJSON
		lastSuccessAt = state.LastSuccessAt
		unchangedStreak = state.UnchangedStreak
	}
	return upsertState(ctx, s.db, &models.AnalyticsSyncState{
		ID:                 stateID(subjectType, subjectID),
		WorkspaceID:        account.WorkspaceID,
		SubjectType:        subjectType,
		SubjectID:          subjectID,
		SocialAccountID:    account.ID,
		Platform:           account.Platform,
		Status:             string(status),
		ErrorCode:          code,
		ErrorMessage:       message,
		MetricsJSON:        metricsJSON,
		MetricMetadataJSON: metadataJSON,
		LastAttemptedAt:    now,
		LastSuccessAt:      lastSuccessAt,
		NextSyncAt:         next,
		UnchangedStreak:    unchangedStreak,
		CreatedAt:          now,
		UpdatedAt:          now,
	})
}

func (s *Service) recordFailure(ctx context.Context, subjectType, subjectID string, account models.SocialAccount, adapter platform.AnalyticsAdapter, cause error) error {
	status, code, retryAfter := classifyAnalyticsError(cause)
	if status == platform.AnalyticsStatusFailed {
		// Provider errors carry status, code and trace only, never response bodies or tokens.
		log.Printf("analytics %s sync for %s account %s failed: %v", subjectType, account.Platform, account.ID, cause)
	}
	now := s.now()
	next := now.Add(time.Hour)
	switch status {
	case platform.AnalyticsStatusRateLimited:
		next = now.Add(max(sweepInterval, retryAfter))
	case platform.AnalyticsStatusPermissionRequired:
		next = now.Add(accountCadence)
	case platform.AnalyticsStatusUnsupported, platform.AnalyticsStatusNotFound:
		next = time.Time{}
	}
	state, err := s.loadState(ctx, subjectType, subjectID)
	if err != nil {
		return fmt.Errorf("load failed analytics sync state: %w", err)
	}
	metricsJSON := "{}"
	metadataJSON := "{}"
	lastSuccessAt := time.Time{}
	unchangedStreak := 0
	if state != nil {
		metricsJSON = state.MetricsJSON
		metadataJSON = state.MetricMetadataJSON
		lastSuccessAt = state.LastSuccessAt
		unchangedStreak = state.UnchangedStreak
	}
	failed := &models.AnalyticsSyncState{
		ID:                 stateID(subjectType, subjectID),
		WorkspaceID:        account.WorkspaceID,
		SubjectType:        subjectType,
		SubjectID:          subjectID,
		SocialAccountID:    account.ID,
		Platform:           account.Platform,
		Status:             string(status),
		ErrorCode:          code,
		ErrorMessage:       safeAnalyticsMessageForAdapter(adapter, status, code),
		MetricsJSON:        metricsJSON,
		MetricMetadataJSON: metadataJSON,
		LastAttemptedAt:    now,
		LastSuccessAt:      lastSuccessAt,
		NextSyncAt:         next,
		UnchangedStreak:    unchangedStreak,
		CreatedAt:          now,
		UpdatedAt:          now,
	}
	// A generic analytics failure says nothing about the remote post. Even
	// an explicit removal of a reply must not hide the root post's link.
	var evidence *platform.AnalyticsError
	if subjectType != subjectRendition || status != platform.AnalyticsStatusNotFound ||
		!errors.As(cause, &evidence) || evidence.UnavailableExternalID == "" {
		return upsertState(ctx, s.db, failed)
	}
	return s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if _, err := tx.NewUpdate().Model((*models.Rendition)(nil)).
			Where("id = ? AND external_id = ? AND status = ?", subjectID, evidence.UnavailableExternalID, models.RenditionStatusPublished).
			Where("remote_unavailable_at IS NULL").
			Set("remote_unavailable_at = ?", now).Exec(ctx); err != nil {
			return fmt.Errorf("record remote post unavailability: %w", err)
		}
		return upsertState(ctx, tx, failed)
	})
}

func upsertState(ctx context.Context, db bun.IDB, state *models.AnalyticsSyncState) error {
	_, err := db.NewInsert().
		Model(state).
		On("CONFLICT (id) DO UPDATE").
		Set("workspace_id = EXCLUDED.workspace_id").
		Set("subject_type = EXCLUDED.subject_type").
		Set("subject_id = EXCLUDED.subject_id").
		Set("social_account_id = EXCLUDED.social_account_id").
		Set("platform = EXCLUDED.platform").
		Set("status = EXCLUDED.status").
		Set("error_code = EXCLUDED.error_code").
		Set("error_message = EXCLUDED.error_message").
		Set("metrics_json = EXCLUDED.metrics_json").
		Set("metric_metadata_json = EXCLUDED.metric_metadata_json").
		Set("last_attempted_at = EXCLUDED.last_attempted_at").
		Set("last_success_at = EXCLUDED.last_success_at").
		Set("next_sync_at = EXCLUDED.next_sync_at").
		Set("unchanged_streak = EXCLUDED.unchanged_streak").
		Set("updated_at = EXCLUDED.updated_at").
		Exec(ctx)
	if err != nil {
		return fmt.Errorf("store analytics sync state: %w", err)
	}
	return nil
}

func (s *Service) subjectDue(ctx context.Context, subjectType, subjectID string, account models.SocialAccount, now time.Time) (bool, error) {
	state, err := s.loadState(ctx, subjectType, subjectID)
	if err != nil {
		return false, fmt.Errorf("load analytics due state: %w", err)
	}
	if state == nil {
		return true, nil
	}
	if localAnalyticsGateCleared(state) {
		return true, nil
	}
	if state.Status == string(platform.AnalyticsStatusPermissionRequired) ||
		state.Status == string(platform.AnalyticsStatusUnsupported) {
		reconnected, err := s.reconnectedSince(ctx, account, state.LastAttemptedAt)
		if err != nil {
			return false, err
		}
		if reconnected {
			return true, nil
		}
		// A provider that reported no support gives no time to come back, and
		// may add it later: ask again at the account's ordinary pace.
		if state.NextSyncAt.IsZero() {
			return !state.LastAttemptedAt.Add(accountCadence).After(now), nil
		}
	}
	if state.NextSyncAt.IsZero() {
		return false, nil
	}
	return !state.NextSyncAt.After(now), nil
}

// Local gates run before subjectDue. Reaching subjectDue while one of these
// codes is stored means the gate now passes, so the subject should sync now
// rather than wait for the previous backoff.
func localAnalyticsGateCleared(state *models.AnalyticsSyncState) bool {
	switch state.Status {
	case string(platform.AnalyticsStatusPermissionRequired):
		return state.ErrorCode == "feature_disabled" ||
			state.ErrorCode == "provider_readiness_blocked" ||
			state.ErrorCode == "missing_scope"
	case string(platform.AnalyticsStatusUnsupported):
		return state.ErrorCode == "analytics_not_supported" ||
			state.ErrorCode == "account_analytics_not_supported" ||
			state.ErrorCode == "content_analytics_not_supported"
	default:
		return false
	}
}

func (s *Service) reconnectedSince(ctx context.Context, account models.SocialAccount, since time.Time) (bool, error) {
	if account.OAuthGrantID == "" || since.IsZero() {
		return false, nil
	}
	var grant models.OAuthGrant
	err := s.db.NewSelect().Model(&grant).
		Column("consented_at", "revoked_at").
		Where("id = ? AND workspace_id = ?", account.OAuthGrantID, account.WorkspaceID).
		Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("load analytics oauth grant: %w", err)
	}
	if !grant.RevokedAt.IsZero() {
		return false, nil
	}
	return grant.ConsentedAt.After(since), nil
}

func (s *Service) loadState(ctx context.Context, subjectType, subjectID string) (*models.AnalyticsSyncState, error) {
	var state models.AnalyticsSyncState
	err := s.db.NewSelect().Model(&state).Where("id = ?", stateID(subjectType, subjectID)).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return &state, err
}

func (s *Service) enqueue(ctx context.Context, workspaceID, jobType, payload string, runAt time.Time) (bool, error) {
	var inserted bool
	err := s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		if workspaceID != "" {
			if err := organizationguard.LockWorkspace(txCtx, tx, workspaceID); err != nil {
				return err
			}
		}
		var err error
		_, inserted, err = jobregistry.Enqueue(txCtx, tx, jobregistry.Spec{Type: jobType, Payload: payload, RunAt: runAt, Coalesce: true})
		return err
	})
	if err != nil {
		return false, fmt.Errorf("enqueue %s: %w", jobType, err)
	}
	return inserted, nil
}

func (s *Service) analyticsAdapter(account models.SocialAccount) platform.AnalyticsAdapter {
	if account.PublishingConnectionID != "" {
		return s.ConnectionFeatures.For(account)
	}
	s.providersMu.RLock()
	if adapter := s.sources[strings.ToLower(strings.TrimSpace(account.Platform))]; adapter != nil {
		s.providersMu.RUnlock()
		return adapter
	}
	s.providersMu.RUnlock()

	key := platform.AccountProviderKey(account.Platform, account.InstanceURL, account.CapabilityState)
	s.providersMu.RLock()
	adapter := s.providers[key]
	s.providersMu.RUnlock()
	if adapter == nil {
		return nil
	}
	analyticsAdapter, _ := adapter.(platform.AnalyticsAdapter)
	return analyticsAdapter
}

func analyticsSupportForAccount(adapter platform.AnalyticsAdapter, account models.SocialAccount) platform.AnalyticsSupport {
	if resolver, ok := adapter.(platform.AccountAnalyticsSupportResolver); ok {
		return resolver.AnalyticsSupportForAccount(platform.AnalyticsAccountContext{
			AccountID:       account.AccountID,
			GrantedScopes:   account.GrantedScopes,
			CapabilityState: analyticsCapabilityState(account.CapabilityState),
		})
	}
	return adapter.AnalyticsSupport()
}

func analyticsCapabilityState(raw string) map[string]string {
	state := map[string]string{}
	if json.Unmarshal([]byte(raw), &state) != nil {
		return map[string]string{}
	}
	return state
}

// resolveRenditionAnalyticsAccount preserves analytics continuity for
// historical renditions created before an OAuth reconnect. Current reconnects
// reuse the provider identity, but older installations may contain an inactive
// row and a newer active row for the same remote account.
func (s *Service) resolveRenditionAnalyticsAccount(ctx context.Context, accountID string) (models.SocialAccount, error) {
	var original models.SocialAccount
	if err := s.db.NewSelect().Model(&original).Where("id = ?", accountID).Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return models.SocialAccount{}, nil
		}
		return models.SocialAccount{}, fmt.Errorf("load rendition analytics account: %w", err)
	}
	if original.IsActive {
		return original, nil
	}
	if original.PublishingConnectionID != "" {
		return models.SocialAccount{}, nil
	}

	query := s.db.NewSelect().
		Model((*models.SocialAccount)(nil)).
		Where("workspace_id = ?", original.WorkspaceID).
		Where("platform = ?", original.Platform).
		Where("account_id = ?", original.AccountID).Where("publishing_connection_id IS NULL").
		Where("is_active = ?", true).
		Order("created_at DESC").
		Limit(1)
	if platform.IsInstanceScopedProvider(original.Platform) {
		query = query.Where("instance_url = ?", original.InstanceURL)
	}
	var replacement models.SocialAccount
	if err := query.Scan(ctx, &replacement); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return models.SocialAccount{}, nil
		}
		return models.SocialAccount{}, fmt.Errorf("load replacement analytics account: %w", err)
	}
	return replacement, nil
}

func (s *Service) accessToken(ctx context.Context, accountID string) (string, error) {
	if s.tokenSource == nil {
		return "", fmt.Errorf("analytics token service is unavailable")
	}
	return s.tokenSource.GetValidAccessToken(ctx, accountID)
}

func (s *Service) analyticsAccessToken(ctx context.Context, adapter platform.AnalyticsAdapter, accountID string) (string, error) {
	if !analyticsAdapterUsesProviderToken(adapter) {
		return "", nil
	}
	return s.accessToken(ctx, accountID)
}

func (s *Service) analyticsProviderReferences(
	ctx context.Context,
	adapter platform.AnalyticsAdapter,
	rendition models.Rendition,
	account models.SocialAccount,
	externalIDs []string,
) ([]string, error) {
	consumer, ok := adapter.(platform.ProviderReferenceAnalyticsAdapter)
	if !ok || !consumer.RequiresProviderReferences() {
		return nil, nil
	}
	return s.renditionProviderReferences(ctx, rendition, account, externalIDs)
}

func (s *Service) renditionProviderReferences(
	ctx context.Context,
	rendition models.Rendition,
	account models.SocialAccount,
	externalIDs []string,
) ([]string, error) {
	if len(externalIDs) == 0 {
		return nil, nil
	}
	const maxReceiptRows = 100
	var attempts []models.ProviderWriteAttempt
	if err := s.db.NewSelect().
		Model(&attempts).
		Column("external_id", "provider_reference").
		Where("rendition_id = ?", rendition.ID).
		Where("social_account_id = ?", account.ID).
		Where("provider = ?", account.Platform).
		Where("status = ?", providerwrite.StatusAccepted).
		Where("submission_state = ?", platform.PublishSubmissionAccepted).
		Where("external_id IN (?)", bun.List(externalIDs)).
		Where("provider_reference <> ''").
		Order("updated_at DESC").
		Limit(maxReceiptRows).
		Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("load analytics provider receipts: %w", err)
	}
	persisted := make(map[string]struct{}, len(externalIDs))
	for _, externalID := range externalIDs {
		persisted[externalID] = struct{}{}
	}
	seenIDs := make(map[string]struct{}, len(attempts))
	references := make([]string, 0, len(attempts))
	for _, attempt := range attempts {
		if _, ok := persisted[attempt.ExternalID]; !ok {
			continue
		}
		if _, duplicate := seenIDs[attempt.ExternalID]; duplicate {
			continue
		}
		seenIDs[attempt.ExternalID] = struct{}{}
		references = append(references, attempt.ProviderReference)
	}
	return references, nil
}

func (s *Service) renditionExternalIDs(ctx context.Context, rendition models.Rendition) ([]string, error) {
	ids := []string{rendition.ExternalID}
	var segments []models.RenditionSegment
	if err := s.db.NewSelect().
		Model(&segments).
		Where("rendition_id = ? AND status = ?", rendition.ID, models.RenditionStatusPublished).
		Order("position ASC").
		Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("list rendition analytics segments: %w", err)
	}
	for _, segment := range segments {
		ids = append(ids, segment.ExternalID)
	}
	seen := make(map[string]struct{}, len(ids))
	result := make([]string, 0, len(ids))
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if id == "" {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		result = append(result, id)
	}
	return result, nil
}

func (s *Service) renditionPublishedAt(ctx context.Context, publicationID string) (time.Time, error) {
	var publication models.Publication
	if err := s.db.NewSelect().Model(&publication).Column("actual_run_at", "updated_at").Where("id = ?", publicationID).Scan(ctx); err != nil {
		return time.Time{}, fmt.Errorf("load analytics publication time: %w", err)
	}
	if !publication.ActualRunAt.IsZero() {
		return publication.ActualRunAt, nil
	}
	return publication.UpdatedAt, nil
}

func stateID(subjectType, subjectID string) string {
	return subjectType + ":" + subjectID
}

func contentCadence(age time.Duration) time.Duration {
	switch {
	case age < 0:
		return time.Hour
	case age < 6*time.Hour:
		return time.Hour
	case age < 24*time.Hour:
		return 3 * time.Hour
	case age < 72*time.Hour:
		return 12 * time.Hour
	case age < 7*24*time.Hour:
		return 24 * time.Hour
	default:
		return 0
	}
}

func classifyAnalyticsError(err error) (platform.AnalyticsStatus, string, time.Duration) {
	var analyticsErr *platform.AnalyticsError
	if errors.As(err, &analyticsErr) {
		return analyticsErr.Status, analyticsErr.Code, analyticsErr.RetryAfter
	}
	var httpErr *platform.HTTPError
	if errors.As(err, &httpErr) {
		switch httpErr.StatusCode {
		case http.StatusUnauthorized, http.StatusForbidden:
			return platform.AnalyticsStatusPermissionRequired, httpErr.Code, httpErr.RetryAfter
		case http.StatusNotFound, http.StatusGone:
			return platform.AnalyticsStatusNotFound, httpErr.Code, httpErr.RetryAfter
		case http.StatusTooManyRequests:
			return platform.AnalyticsStatusRateLimited, httpErr.Code, httpErr.RetryAfter
		}
		code := httpErr.Code
		if code == "" {
			// Keep failures diagnosable when the provider names no error code.
			code = fmt.Sprintf("http_%d", httpErr.StatusCode)
		}
		return platform.AnalyticsStatusFailed, code, httpErr.RetryAfter
	}
	return platform.AnalyticsStatusFailed, "provider_request_failed", 0
}

func safeAnalyticsMessage(status platform.AnalyticsStatus) string {
	switch status {
	case platform.AnalyticsStatusPermissionRequired:
		return "Reconnect this account to grant analytics access."
	case platform.AnalyticsStatusRateLimited:
		return "The provider rate limit delayed analytics collection."
	case platform.AnalyticsStatusNotFound:
		return "The provider did not return these analytics."
	case platform.AnalyticsStatusUnsupported:
		return "Analytics are not available for this account."
	case platform.AnalyticsStatusPending:
		return "The provider has not reported these metrics yet."
	default:
		return "Analytics collection failed and will be retried."
	}
}

func safeAnalyticsMessageForAdapter(adapter platform.AnalyticsAdapter, status platform.AnalyticsStatus, code string) string {
	if messageSource, ok := adapter.(interface {
		AnalyticsFailureMessage(platform.AnalyticsStatus, string) string
	}); ok {
		if message := strings.TrimSpace(messageSource.AnalyticsFailureMessage(status, code)); message != "" {
			return message
		}
	}
	return safeAnalyticsMessage(status)
}

func analyticsAdapterUsesProviderToken(adapter platform.AnalyticsAdapter) bool {
	if adapter == nil {
		return true
	}
	if tokenPolicy, ok := adapter.(interface{ UsesProviderToken() bool }); ok {
		return tokenPolicy.UsesProviderToken()
	}
	return true
}

func missingScopeMessage(scopes []string) string {
	return "Reconnect this account to grant: " + strings.Join(scopes, ", ") + "."
}

func providerContentCadence(provider string, age time.Duration) time.Duration {
	cadence := contentCadence(age)
	if provider == "x" && cadence > 0 {
		return accountCadence
	}
	return cadence
}
