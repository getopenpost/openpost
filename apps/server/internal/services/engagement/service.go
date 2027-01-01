package engagement

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/inboxactivity"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/zernio"
	"github.com/openpost/backend/internal/services/dataretention"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/openpost/backend/internal/services/lifecycle"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/textsearch"
	"github.com/openpost/backend/internal/textutil"
	"github.com/openpost/backend/internal/weblink"
	"github.com/uptrace/bun"
)

const (
	JobTypeSweep                  = jobregistry.TypeEngagementSweep
	JobTypeEngagementSync         = jobregistry.TypeEngagementSync
	JobTypeEngagementExternalSync = jobregistry.TypeEngagementExternalSync
	JobTypeEngagementAct          = jobregistry.TypeEngagementAction
)

const (
	sweepInterval           = 5 * time.Minute
	defaultXDailyReadBudget = 12
	xCommentPageSize        = 100
	xMaxCommentPagesPerSync = 1
)

var (
	ErrEngagementOff = errors.New("comments and replies are off for this account. Turn them on in the account's settings")
	ErrAccessDenied  = errors.New("workspace access denied")
	ErrNotFound      = errors.New("engagement item not found")
)

type Actor = workspaceaccess.ActorFacts

type TokenSource interface {
	GetValidAccessToken(ctx context.Context, accountID string) (string, error)
}

type FeatureGate interface {
	IsEffectiveEnabled(ctx context.Context, accountID, feature string) (bool, error)
}

type Service struct {
	triage               commentTriage
	ConnectionFeatures   platform.FeatureResolver
	automationRunStopper func(context.Context, bun.Tx, string, []string) error
	db                   *bun.DB
	tokenSource          TokenSource
	notifications        *notifications.Service
	Adapters             *platform.Registry
	now                  func() time.Time
	featureGate          FeatureGate
	xDailyReadBudget     int
}

func NewService(db *bun.DB, tokenSource TokenSource, notificationService *notifications.Service) *Service {
	return &Service{
		db:               db,
		tokenSource:      tokenSource,
		notifications:    notificationService,
		now:              func() time.Time { return time.Now().UTC() },
		xDailyReadBudget: defaultXDailyReadBudget,
	}
}

func (s *Service) SetFeatureGate(g FeatureGate) {
	s.featureGate = g
}

// SetXDailyReadBudget applies the deployment-owned per-account UTC-day policy.
func (s *Service) SetXDailyReadBudget(limit int) {
	if limit >= 0 {
		s.xDailyReadBudget = limit
	}
}

func (s *Service) isEngagementEnabled(ctx context.Context, accountID string) bool {
	if s.featureGate == nil {
		return false
	}
	enabled, err := s.featureGate.IsEffectiveEnabled(ctx, accountID, "engagement")
	if err != nil {
		return false
	}
	return enabled
}

func (s *Service) authorize(ctx context.Context, workspaceID string, actor Actor, level workspaceaccess.Level) error {
	decision, err := workspaceaccess.NewAuthorizer(s.db).Authorize(ctx, workspaceID, actor, level)
	if err != nil {
		return fmt.Errorf("authorize engagement workspace: %w", err)
	}
	if !decision.Allowed {
		return ErrAccessDenied
	}
	return nil
}

func (s *Service) ScheduleSweep(ctx context.Context, runAt time.Time) error {
	payload, _ := json.Marshal(map[string]string{"scheduled_for": runAt.UTC().Truncate(time.Minute).Format(time.RFC3339)})
	_, err := s.enqueue(ctx, "", JobTypeSweep, string(payload), runAt)
	return err
}

func (s *Service) HandleJob(ctx context.Context, jobType, payload string) error {
	switch jobType {
	case jobregistry.TypeEngagementCommentTriage:
		return s.assessComment(ctx, payload)
	case JobTypeSweep:
		return s.handleSweep(ctx)
	case JobTypeEngagementSync:
		var input subjectJob
		if err := json.Unmarshal([]byte(payload), &input); err != nil {
			return fmt.Errorf("decode engagement sync: %w", err)
		}
		return s.syncEngagement(ctx, input.ID)
	case JobTypeEngagementExternalSync:
		var input externalPostSyncJob
		if err := json.Unmarshal([]byte(payload), &input); err != nil {
			return fmt.Errorf("decode external engagement sync: %w", err)
		}
		return s.syncExternalPostComments(ctx, input.ID, input.Generation)
	case jobregistry.TypeEngagementAccountSync:
		var input accountActivityJob
		if err := json.Unmarshal([]byte(payload), &input); err != nil {
			return fmt.Errorf("decode account engagement sync: %w", err)
		}
		return s.syncAccountActivity(ctx, input)
	case JobTypeEngagementAct, jobregistry.TypeEngagementReviewAction:
		var input engagementActionJob
		if err := json.Unmarshal([]byte(payload), &input); err != nil {
			return fmt.Errorf("decode engagement action: %w", err)
		}
		return s.performEngagementAction(ctx, input)
	default:
		return fmt.Errorf("unsupported engagement job type %q", jobType)
	}
}

type subjectJob struct {
	ID string `json:"id"`
}

type engagementActionJob struct {
	Authority         workspaceaccess.StoredAuthority `json:"authority"`
	AutomationID      string                          `json:"automation_id,omitempty"`
	ReviewJobID       string                          `json:"review_job_id,omitempty"`
	ClientOperationID string                          `json:"client_operation_id,omitempty"`
	ItemID            string                          `json:"item_id,omitempty"`
	JobID             string                          `json:"job_id,omitempty"`
	WorkspaceID       string                          `json:"workspace_id,omitempty"`
	PublicationID     string                          `json:"publication_id,omitempty"`
	RenditionID       string                          `json:"rendition_id,omitempty"`
	SocialAccountID   string                          `json:"social_account_id,omitempty"`
	ProviderCommentID string                          `json:"provider_comment_id,omitempty"`
	Action            string                          `json:"action"`
	Message           string                          `json:"message,omitempty"`
	UserID            string                          `json:"user_id"`
}

func (input engagementActionJob) authorize(ctx context.Context, db bun.IDB, workspaceID, accountID string, level workspaceaccess.Level) error {
	allowed, err := externalapps.AuthorizeAccountJob(ctx, db, input.Authority, input.UserID, workspaceID, accountID, level)
	if err != nil {
		return err
	}
	if !allowed {
		return ErrAccessDenied
	}
	return nil
}

type ProviderCommentActionInput struct {
	Actor             Actor
	WorkspaceID       string
	PublicationID     string
	RenditionID       string
	SocialAccountID   string
	ProviderCommentID string
	Action            string
	Message           string
}

func (s *Service) handleSweep(ctx context.Context) error {
	if _, err := s.db.NewDelete().
		Model((*models.EngagementSyncState)(nil)).
		Where("NOT EXISTS (SELECT 1 FROM renditions AS rendition WHERE rendition.id = engagement_sync_state.rendition_id)").
		Exec(ctx); err != nil {
		return fmt.Errorf("cleaning engagement sync state: %w", err)
	}
	if _, err := s.db.NewDelete().
		Model((*models.ZernioCommentReadBudget)(nil)).
		Where("window_start < ?", s.now().UTC().Add(-48*time.Hour)).
		Exec(ctx); err != nil {
		return fmt.Errorf("cleaning zernio comment read budgets: %w", err)
	}
	var workspaces []string
	if err := s.db.NewSelect().
		Model((*models.SocialAccount)(nil)).
		ColumnExpr("DISTINCT workspace_id").
		Where("is_active = ?", true).
		Scan(ctx, &workspaces); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	var combined error
	for _, workspaceID := range workspaces {
		// Nobody asked for the sweep: it is the workspace's own work.
		if _, err := s.refreshWorkspace(ctx, workspaceaccess.RecordAuthor("", workspaceID).WorkActor(), workspaceID, false); err != nil {
			combined = errors.Join(combined, err)
		}
	}
	if err := s.ScheduleSweep(ctx, s.now().Add(sweepInterval)); err != nil {
		combined = errors.Join(combined, err)
	}
	return combined
}

// requireAccount reports an account the actor was not given as missing.
func requireAccount(ctx context.Context, db bun.IDB, actor Actor, workspaceID, accountID string) error {
	err := externalapps.RequireAccounts(ctx, db, actor, workspaceID, []string{accountID})
	if errors.Is(err, externalapps.ErrAccountNotGranted) {
		return ErrNotFound
	}
	return err
}

func (s *Service) RefreshWorkspace(ctx context.Context, actor Actor, workspaceID string, force bool) (int, error) {
	if err := s.authorize(ctx, workspaceID, actor, workspaceaccess.LevelEdit); err != nil {
		return 0, err
	}
	return s.refreshWorkspace(ctx, actor, workspaceID, force)
}

// ActiveRefreshJobIDs returns the durable collection receipts a manual refresh
// can wait on. Admission coalesces callers onto the same account/post job.
func (s *Service) ActiveRefreshJobIDs(ctx context.Context, actor Actor, workspaceID string) ([]string, error) {
	if err := s.authorize(ctx, workspaceID, actor, workspaceaccess.LevelEdit); err != nil {
		return nil, err
	}
	ids := []string{}
	err := s.db.NewSelect().Model((*models.Job)(nil)).Column("id").
		Where("scope_id=? AND type IN (?,?,?) AND status IN ('pending','processing')", workspaceID, JobTypeEngagementSync, jobregistry.TypeEngagementAccountSync, JobTypeEngagementExternalSync).
		Where("?", externalapps.SeesJob(actor, "job")).
		Order("created_at", "id").Scan(ctx, &ids)
	return ids, err
}

// collectedPosts keeps the posts whose comments OpenPost still reads. A Story
// is gone from the network a day after it goes live. The query must join the
// post's publication and rendition under those names.
func collectedPosts(now time.Time) func(*bun.SelectQuery) *bun.SelectQuery {
	return func(q *bun.SelectQuery) *bun.SelectQuery {
		return q.Where("COALESCE(publication.actual_run_at, publication.updated_at) >= CASE WHEN rendition.profile = ? THEN ?::timestamptz ELSE ?::timestamptz END",
			models.ContentProfileStory, now.Add(-24*time.Hour), now.Add(-90*24*time.Hour))
	}
}

// collectionCandidate is one live post and what its last collection stored.
type collectionCandidate struct {
	RenditionID     string    `bun:"rendition_id"`
	SocialAccountID string    `bun:"social_account_id"`
	Status          string    `bun:"status"`
	ErrorCode       string    `bun:"error_code"`
	NextSyncAt      time.Time `bun:"next_sync_at"`
}

// collectionAccount is the account that reads a post, with the posts it is
// not allowed to read right now.
type collectionAccount struct {
	models.SocialAccount
	enabled  bool
	disabled []string
	unscoped []string
}

//nolint:gocyclo // Scheduling keeps capability, scope, cadence, backoff, budget, and fairness gates in one pass.
func (s *Service) refreshWorkspace(ctx context.Context, actor Actor, workspaceID string, force bool) (int, error) {
	now := s.now()
	queued := 0
	var posts []collectionCandidate
	err := s.db.NewSelect().TableExpr("renditions AS rendition").
		ColumnExpr("rendition.id AS rendition_id, rendition.social_account_id").
		ColumnExpr("COALESCE(engagement_state.status, '') AS status, COALESCE(engagement_state.error_code, '') AS error_code, engagement_state.next_sync_at").
		Join("JOIN publications AS publication ON publication.id = rendition.publication_id").
		Join("LEFT JOIN engagement_sync_states AS engagement_state ON engagement_state.rendition_id = rendition.id").
		Where("publication.workspace_id = ?", workspaceID).
		Where("?", externalapps.SeesAccount(actor, "rendition.social_account_id")).
		Where("rendition.status = ? AND rendition.external_id != ''", models.RenditionStatusPublished).
		Apply(collectedPosts(now)).
		OrderExpr("CASE WHEN engagement_state.last_attempted_at IS NULL THEN 0 ELSE 1 END ASC").
		Order("engagement_state.last_attempted_at ASC", "rendition.id ASC").
		Scan(ctx, &posts)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return 0, err
	}
	// A workspace has thousands of posts on a handful of accounts, so an
	// account is read once and its refusals are stored together.
	accounts := make(map[string]*collectionAccount)
	var combined error
	for _, post := range posts {
		account, known := accounts[post.SocialAccountID]
		if !known {
			resolved, err := s.resolveRenditionAccount(ctx, post.SocialAccountID)
			if err != nil {
				combined = errors.Join(combined, err)
				accounts[post.SocialAccountID] = &collectionAccount{}
				continue
			}
			account = &collectionAccount{SocialAccount: resolved, enabled: resolved.ID != "" && s.isEngagementEnabled(ctx, resolved.ID)}
			accounts[post.SocialAccountID] = account
		}
		if account.ID == "" {
			continue
		}
		if !account.enabled {
			if post.Status != "disabled" {
				account.disabled = append(account.disabled, post.RenditionID)
			}
			continue
		}
		engagement := s.adapter(ctx, account.SocialAccount)
		if engagement == nil || !engagement.EngagementSupport().Enabled {
			continue
		}
		support := engagement.EngagementSupport()
		if missing := platform.MissingAnalyticsScopes(account.GrantedScopes, support.RequiredScopes); len(missing) > 0 {
			if post.ErrorCode != "missing_scope" || !post.NextSyncAt.After(now) {
				account.unscoped = append(account.unscoped, post.RenditionID)
			}
			continue
		}
		if !force && post.NextSyncAt.After(now) {
			continue
		}
		if account.PublishingConnectionID != "" && post.Status == "budget_exhausted" && post.NextSyncAt.After(now) {
			continue
		}
		if account.Platform == "x" && account.PublishingConnectionID == "" {
			if force && xProviderBackoffActive(post.Status, post.ErrorCode, post.NextSyncAt, now) {
				continue
			}
			available, next, budgetErr := s.xReadAvailable(ctx, account.SocialAccount, now)
			if budgetErr != nil {
				combined = errors.Join(combined, budgetErr)
				continue
			}
			if !available {
				_ = s.recordXDeferredState(ctx, post.RenditionID, account.SocialAccount, "daily_read_budget", "X engagement collection reached this account's daily read budget.", next)
				continue
			}
		}
		payload, _ := json.Marshal(subjectJob{ID: post.RenditionID})
		runAt := now
		if account.Platform == "x" && account.PublishingConnectionID == "" {
			runAt = runAt.Add(time.Duration(queued) * time.Millisecond)
		}
		inserted, enqueueErr := s.enqueue(ctx, workspaceID, JobTypeEngagementSync, string(payload), runAt)
		if enqueueErr != nil {
			combined = errors.Join(combined, enqueueErr)
			continue
		}
		if inserted {
			queued++
		}
	}
	for _, account := range accounts {
		if account.ID == "" {
			continue
		}
		_ = s.recordStates(ctx, account.disabled, account.SocialAccount, "disabled", "feature_disabled", "Engagement is disabled for this account.", false, 0, 0)
		_ = s.recordStates(ctx, account.unscoped, account.SocialAccount, "permission_required", "missing_scope", "Reconnect this account and grant engagement access.", false, 24*time.Hour, 0)
	}
	accountQueued, err := s.refreshAccountActivity(ctx, actor, workspaceID, force)
	externalQueued, externalErr := s.refreshExternalComments(ctx, actor, workspaceID, force)
	return queued + accountQueued + externalQueued, errors.Join(combined, err, externalErr)
}

//nolint:gocyclo // One sync preserves the shared provider gates while selecting the optional X incremental seam.
func (s *Service) syncEngagement(ctx context.Context, renditionID string) error {
	var rendition models.Rendition
	if err := s.db.NewSelect().Model(&rendition).Where("id = ?", renditionID).Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return err
	}
	account, err := s.resolveRenditionAccount(ctx, rendition.SocialAccountID)
	if err != nil {
		return err
	}
	if account.ID == "" {
		return nil
	}
	if !s.isEngagementEnabled(ctx, account.ID) {
		return s.recordState(ctx, rendition.ID, account, "disabled", "feature_disabled", "Engagement is disabled for this account.", false, 0, 0)
	}
	commenter := s.adapter(ctx, account)
	if commenter == nil || !commenter.EngagementSupport().Enabled {
		return s.recordState(ctx, rendition.ID, account, "unsupported", "unsupported", "Engagement collection is not supported for this provider.", true, 0, 0)
	}
	support := commenter.EngagementSupport()
	if missing := platform.MissingAnalyticsScopes(account.GrantedScopes, support.RequiredScopes); len(missing) > 0 {
		return s.recordState(ctx, rendition.ID, account, "permission_required", "missing_scope", "Reconnect this account and grant engagement access.", false, 24*time.Hour, 0)
	}
	token, err := s.engagementToken(ctx, account)
	if err != nil {
		return s.recordState(ctx, rendition.ID, account, "permission_required", "authentication", "Reconnect this account to resume engagement collection.", true, 24*time.Hour, 0)
	}
	s.resolveAndStoreContentURL(ctx, commenter, token, account, &rendition)
	commentPostID := rendition.ExternalID
	if account.Platform == "tiktok" {
		resolvedPostID, awaitingVideoID := platform.ResolveTikTokCommentPostID(rendition.ExternalID, string(rendition.ExternalURL))
		if awaitingVideoID {
			publishedAt := firstNonZeroTime(rendition.UpdatedAt, rendition.CreatedAt)
			cadence := 6 * time.Hour
			if !publishedAt.IsZero() && s.now().Sub(publishedAt) >= 24*time.Hour {
				cadence = 24 * time.Hour
			}
			return s.recordState(ctx, rendition.ID, account, "pending", "awaiting_provider_id", "Waiting for TikTok to assign a video ID before collecting replies.", false, cadence, 0)
		}
		commentPostID = resolvedPostID
	}
	if account.Platform == "x" && account.PublishingConnectionID == "" {
		if incremental, ok := commenter.(platform.IncrementalCommentAdapter); ok {
			return s.syncXEngagement(ctx, incremental, token, rendition, account)
		}
		allowed, next, budgetErr := s.reserveXReadAttempt(ctx, account, s.now())
		if budgetErr != nil {
			return budgetErr
		}
		if !allowed {
			return s.recordXDeferredState(ctx, rendition.ID, account, "daily_read_budget", "X engagement collection reached this account's daily read budget.", next)
		}
	}
	listCtx := ctx
	if account.PublishingConnectionID != "" {
		allowed, budgetErr := s.reserveZernioCommentRead(ctx, account)
		if budgetErr != nil {
			return budgetErr
		}
		if !allowed {
			return s.recordXDeferredState(ctx, rendition.ID, account, "hourly_read_budget", zernioBudgetExhaustedMessage, zernioNextHour(s.now()))
		}
		listCtx = zernio.WithCommentPageBudget(ctx, func() (bool, error) {
			return s.reserveZernioCommentRead(ctx, account)
		})
	}
	comments, err := commenter.ListComments(listCtx, token, account.AccountID, commentPostID)
	if err != nil && (!errors.Is(err, platform.ErrCommentThreadTruncated) || len(comments) == 0) {
		return s.recordReadFailure(ctx, rendition.ID, account, err, readFailureOptions{backfillComplete: true})
	}
	now := s.now()
	var publication models.Publication
	_ = s.db.NewSelect().Model(&publication).Where("id = ?", rendition.PublicationID).Scan(ctx)
	if err := s.persistEngagementComments(ctx, rendition, account, publication, comments, now); err != nil {
		return err
	}
	publishedAt := publication.ActualRunAt
	if publishedAt.IsZero() {
		publishedAt = firstNonZeroTime(publication.UpdatedAt, publication.CreatedAt)
	}
	cadence := engagementCadence(account, publishedAt, now, len(comments) == 0)
	if account.Platform == "x" && account.PublishingConnectionID == "" {
		cadence = xEngagementCadence(publishedAt, now, len(comments) == 0)
	}
	return s.recordState(ctx, rendition.ID, account, "ok", "", "", true, cadence, boolToInt(len(comments) == 0))
}

type xCommentCursor struct {
	SinceID       string `json:"since_id,omitempty"`
	NextToken     string `json:"next_token,omitempty"`
	PendingHighID string `json:"pending_high_id,omitempty"`
}

func (s *Service) syncXEngagement(
	ctx context.Context,
	incremental platform.IncrementalCommentAdapter,
	token string,
	rendition models.Rendition,
	account models.SocialAccount,
) error {
	var publication models.Publication
	_ = s.db.NewSelect().Model(&publication).Where("id = ?", rendition.PublicationID).Scan(ctx)
	state := s.loadState(ctx, rendition.ID)
	cursor := decodeXCommentCursor(state)
	totalComments := 0

	for pageNumber := 0; pageNumber < xMaxCommentPagesPerSync; pageNumber++ {
		now := s.now()
		allowed, next, budgetErr := s.reserveXReadAttempt(ctx, account, now)
		if budgetErr != nil {
			return budgetErr
		}
		if !allowed {
			return s.recordXDeferredState(ctx, rendition.ID, account, "daily_read_budget", "X engagement collection reached this account's daily read budget.", next)
		}
		page, err := incremental.ListCommentPage(ctx, token, account.AccountID, rendition.ExternalID, platform.IncrementalCommentRequest{
			SinceID: cursor.SinceID, NextToken: cursor.NextToken, Limit: xCommentPageSize,
		})
		if err != nil {
			return s.recordReadFailure(ctx, rendition.ID, account, err, readFailureOptions{backfillComplete: cursor.NextToken == ""})
		}
		totalComments += len(page.Comments)
		cursor.PendingHighID = maxProviderID(cursor.PendingHighID, page.HighestID)
		for _, comment := range page.Comments {
			cursor.PendingHighID = maxProviderID(cursor.PendingHighID, comment.ID)
		}
		cursor.NextToken = boundedText(page.NextToken, 2048)
		complete := cursor.NextToken == ""
		if complete {
			cursor.SinceID = maxProviderID(cursor.SinceID, cursor.PendingHighID)
			cursor.PendingHighID = ""
		}
		publishedAt := publication.ActualRunAt
		if publishedAt.IsZero() {
			publishedAt = firstNonZeroTime(publication.UpdatedAt, publication.CreatedAt)
		}
		cadence := time.Duration(0)
		status := "syncing"
		if complete || pageNumber == xMaxCommentPagesPerSync-1 {
			cadence = xEngagementCadence(publishedAt, now, totalComments == 0)
			status = "ok"
		}
		if err := s.persistXCommentPage(ctx, rendition, account, publication, page.Comments, cursor, status, cadence, complete, totalComments == 0, now); err != nil {
			return err
		}
		if complete {
			return nil
		}
	}
	return nil
}

func decodeXCommentCursor(state *models.EngagementSyncState) xCommentCursor {
	if state == nil || strings.TrimSpace(state.Cursor) == "" {
		return xCommentCursor{}
	}
	var cursor xCommentCursor
	if json.Unmarshal([]byte(state.Cursor), &cursor) != nil {
		cursor.SinceID = boundedText(state.Cursor, 512)
	}
	cursor.SinceID = boundedText(cursor.SinceID, 512)
	cursor.NextToken = boundedText(cursor.NextToken, 2048)
	cursor.PendingHighID = boundedText(cursor.PendingHighID, 512)
	return cursor
}

func encodeXCommentCursor(cursor xCommentCursor) string {
	encoded, _ := json.Marshal(cursor)
	return string(encoded)
}

func maxProviderID(left, right string) string {
	left = strings.TrimSpace(left)
	right = strings.TrimSpace(right)
	if left == "" {
		return right
	}
	if right == "" {
		return left
	}
	if len(left) != len(right) {
		if len(right) > len(left) {
			return right
		}
		return left
	}
	if right > left {
		return right
	}
	return left
}

func (s *Service) persistXCommentPage(
	ctx context.Context,
	rendition models.Rendition,
	account models.SocialAccount,
	publication models.Publication,
	comments []platform.Comment,
	cursor xCommentCursor,
	status string,
	cadence time.Duration,
	complete, empty bool,
	now time.Time,
) error {
	return s.db.RunInTx(ctx, &sql.TxOptions{}, func(ctx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockWorkspace(ctx, tx, account.WorkspaceID); err != nil {
			return err
		}
		normalized, err := normalizeEngagementBatch(ctx, tx, account, comments)
		if err != nil {
			return err
		}
		for _, comment := range normalized {
			item, isNew, err := s.persistEngagementComment(ctx, tx, rendition, account, comment, now)
			if err != nil {
				return err
			}
			if isNew {
				if err := s.notifyNewEngagement(ctx, tx, publication, rendition, account, item); err != nil {
					return err
				}
			}
		}
		var old models.EngagementSyncState
		oldErr := tx.NewSelect().Model(&old).Where("id = ?", syncStateID(rendition.ID)).Scan(ctx)
		if oldErr != nil && !errors.Is(oldErr, sql.ErrNoRows) {
			return oldErr
		}
		next := time.Time{}
		if cadence > 0 {
			next = now.Add(cadence)
		}
		state := &models.EngagementSyncState{
			ID: syncStateID(rendition.ID), WorkspaceID: account.WorkspaceID, RenditionID: rendition.ID,
			SocialAccountID: account.ID, Platform: account.Platform, Status: status,
			Cursor: encodeXCommentCursor(cursor), BackfillComplete: complete,
			LastAttemptedAt: now, LastSuccessAt: old.LastSuccessAt, NextSyncAt: next,
			EmptyStreak: boolToInt(empty), CreatedAt: firstNonZeroTime(old.CreatedAt, now), UpdatedAt: now,
		}
		if status == "ok" {
			state.LastSuccessAt = now
		}
		_, err = tx.NewInsert().Model(state).
			On("CONFLICT (id) DO UPDATE").
			Set("status = EXCLUDED.status").
			Set("error_code = EXCLUDED.error_code").
			Set("error_message = EXCLUDED.error_message").
			Set("cursor = EXCLUDED.cursor").
			Set("backfill_complete = EXCLUDED.backfill_complete").
			Set("last_attempted_at = EXCLUDED.last_attempted_at").
			Set("last_success_at = EXCLUDED.last_success_at").
			Set("next_sync_at = EXCLUDED.next_sync_at").
			Set("empty_streak = EXCLUDED.empty_streak").
			Set("updated_at = EXCLUDED.updated_at").
			Exec(ctx)
		return err
	})
}

func (s *Service) persistEngagementComments(
	ctx context.Context,
	rendition models.Rendition,
	account models.SocialAccount,
	publication models.Publication,
	comments []platform.Comment,
	now time.Time,
) error {
	err := s.db.RunInTx(ctx, &sql.TxOptions{}, func(ctx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockWorkspace(ctx, tx, account.WorkspaceID); err != nil {
			return err
		}
		normalized, err := normalizeEngagementBatch(ctx, tx, account, comments)
		if err != nil {
			return err
		}
		for _, comment := range normalized {
			item, isNew, err := s.persistEngagementComment(ctx, tx, rendition, account, comment, now)
			if err != nil {
				return err
			}
			if !isNew {
				continue
			}
			if err := s.notifyNewEngagement(ctx, tx, publication, rendition, account, item); err != nil {
				return err
			}
		}
		return nil
	})
	return err
}

// normalizeEngagementBatch deduplicates comments sharing a provider identity
// within one sync so an own-comment occurrence cannot delete a row that a
// sparser duplicate immediately re-inserts as unread, and resolves ownership
// from accepted OpenPost reply receipts and unique account handles.
func normalizeEngagementBatch(
	ctx context.Context,
	tx bun.Tx,
	account models.SocialAccount,
	comments []platform.Comment,
) ([]platform.Comment, error) {
	merged := platform.MergeDuplicateComments(comments, func(id string) string {
		return textutil.FirstNonEmpty(inboxactivity.NativeIdentity(account.Platform, id), id)
	})
	ownReplies, err := loadOwnReplyIDs(ctx, tx, account, merged)
	if err != nil {
		return nil, err
	}
	for index := range merged {
		if isOwnEngagementComment(account, merged[index], ownReplies) {
			merged[index].IsOurs = true
		}
	}
	return merged, nil
}

func loadOwnReplyIDs(ctx context.Context, tx bun.Tx, account models.SocialAccount, comments []platform.Comment) (map[string]bool, error) {
	if len(comments) == 0 || account.ID == "" || account.WorkspaceID == "" {
		return nil, nil
	}
	candidates := make([]string, 0, len(comments)*2)
	seen := make(map[string]bool, len(comments)*2)
	for _, comment := range comments {
		if comment.IsOurs {
			continue
		}
		id := strings.TrimSpace(comment.ID)
		if id == "" {
			continue
		}
		if !seen[id] {
			seen[id] = true
			candidates = append(candidates, id)
		}
		if nativeID := inboxactivity.NativeIdentity(account.Platform, id); nativeID != "" && !seen[nativeID] {
			seen[nativeID] = true
			candidates = append(candidates, nativeID)
		}
	}
	if len(candidates) == 0 {
		return nil, nil
	}
	var externalIDs []string
	err := tx.NewSelect().
		Model((*models.ProviderWriteAttempt)(nil)).
		Column("external_id").
		Where("workspace_id = ? AND social_account_id = ? AND operation IN ('engagement_reply', 'comment_reply') AND status = 'accepted' AND external_id IN (?)",
			account.WorkspaceID, account.ID, bun.List(candidates)).
		Scan(ctx, &externalIDs)
	if err != nil {
		return nil, err
	}
	own := make(map[string]bool, len(externalIDs)*2)
	for _, extID := range externalIDs {
		extID = strings.TrimSpace(extID)
		if extID == "" {
			continue
		}
		own[extID] = true
		if nativeID := inboxactivity.NativeIdentity(account.Platform, extID); nativeID != "" {
			own[nativeID] = true
		}
	}
	return own, nil
}

func isOwnEngagementComment(account models.SocialAccount, comment platform.Comment, ownReplies map[string]bool) bool {
	if comment.IsOurs {
		return true
	}
	if id := strings.TrimSpace(comment.ID); id != "" && len(ownReplies) > 0 {
		if ownReplies[id] || ownReplies[inboxactivity.NativeIdentity(account.Platform, id)] {
			return true
		}
	}
	if account.AccountID != "" && strings.TrimSpace(comment.AuthorID) == strings.TrimSpace(account.AccountID) {
		return true
	}
	return matchesUniqueAccountHandle(account, comment)
}

func matchesUniqueAccountHandle(account models.SocialAccount, comment platform.Comment) bool {
	switch account.Platform {
	case "instagram", "threads", "x", "bluesky", "tiktok", "telegram", "devnull":
	default:
		return false
	}
	ownHandle := normalizeAccountHandle(account.AccountUsername)
	if ownHandle == "" {
		return false
	}
	for _, candidate := range []string{comment.AuthorHandle, comment.AuthorName} {
		if normalizeAccountHandle(candidate) == ownHandle {
			return true
		}
	}
	return false
}

func normalizeAccountHandle(value string) string {
	return strings.ToLower(strings.TrimPrefix(strings.TrimSpace(value), "@"))
}

func reconcileOwnEngagementComment(
	ctx context.Context,
	tx bun.Tx,
	account models.SocialAccount,
	comment platform.Comment,
	now time.Time,
) error {
	if comment.ParentID != "" {
		if _, err := tx.NewUpdate().Model((*models.EngagementItem)(nil)).Set("automation_stopped_at = ?, replied_at = ?", now, now).Set("reply_text = COALESCE(NULLIF(?, ''), reply_text)", ownAnswer(account.Platform, comment.Text)).Where("social_account_id = ? AND remote_id = ?", account.ID, comment.ParentID).Where("NOT EXISTS (SELECT 1 FROM engagement_automation_replies a WHERE a.item_id = engagement_item.id AND a.state IN ('sending','acknowledging','sent') AND a.body = ?)", strings.TrimSpace(comment.Text)).Exec(ctx); err != nil {
			return err
		}
	}
	nativeID := inboxactivity.NativeIdentity(account.Platform, comment.ID)
	var deleted []models.EngagementItem
	if err := tx.NewDelete().Model((*models.EngagementItem)(nil)).
		Where("social_account_id = ? AND (remote_id = ? OR (native_remote_id <> '' AND native_remote_id = ?))", account.ID, comment.ID, nativeID).
		Returning("id, workspace_id").
		Scan(ctx, &deleted); err != nil {
		return err
	}
	for _, removed := range deleted {
		removed.DeletedAt = now
		if err := appendEngagementChange(ctx, tx, removed); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) persistEngagementComment(
	ctx context.Context,
	tx bun.Tx,
	rendition models.Rendition,
	account models.SocialAccount,
	comment platform.Comment,
	now time.Time,
) (models.EngagementItem, bool, error) {
	return s.persistEngagementCommentWithOptions(ctx, tx, rendition, account, comment, "", false, now)
}

func recordAutomationOptOutTx(ctx context.Context, tx bun.Tx, accountID string, comment platform.Comment, now time.Time) error {
	if comment.AuthorID == "" {
		return nil
	}
	text := strings.TrimSpace(comment.Text)
	if !strings.EqualFold(text, "stop") && !strings.EqualFold(text, "unsubscribe") && !strings.EqualFold(text, "stop replying") {
		return nil
	}
	_, err := tx.NewRaw("INSERT INTO engagement_automation_optouts(social_account_id,author_remote_id,created_at) VALUES(?,?,?) ON CONFLICT DO NOTHING", accountID, comment.AuthorID, now).Exec(ctx)
	return err
}

func shouldSuppressBackfillTriage(backfilled, exists bool, existingKind string) bool {
	return backfilled && (!exists || existingKind != "comment")
}

func (s *Service) persistEngagementCommentWithOptions(
	ctx context.Context,
	tx bun.Tx,
	rendition models.Rendition,
	account models.SocialAccount,
	comment platform.Comment,
	subjectJSON string,
	backfilled bool,
	now time.Time,
) (models.EngagementItem, bool, error) {
	if strings.TrimSpace(comment.ID) == "" {
		return models.EngagementItem{}, false, nil
	}
	if comment.IsOurs {
		return models.EngagementItem{}, false, reconcileOwnEngagementComment(ctx, tx, account, comment, now)
	}
	if err := recordAutomationOptOutTx(ctx, tx, account.ID, comment, now); err != nil {
		return models.EngagementItem{}, false, err
	}
	existing, existingErr := findEngagementIdentity(ctx, tx, account, comment.ID)
	exists := existingErr == nil
	if existingErr != nil && !errors.Is(existingErr, sql.ErrNoRows) {
		return models.EngagementItem{}, false, existingErr
	}
	if comment.Deleted && !exists {
		return models.EngagementItem{}, false, nil
	}
	item := engagementItemFromComment(rendition, account, existing, comment, now)
	if item.Kind == "" || item.Kind == "mention" {
		item.Kind = "comment"
	}
	if subjectJSON != "" {
		item.SubjectJSON = mergeEngagementSubjectJSON(existing.SubjectJSON, subjectJSON)
	}
	suppressTriage := shouldSuppressBackfillTriage(backfilled, exists, existing.Kind)
	inserted, err := s.saveEngagementItemWithOptions(ctx, tx, &item, backfilled && !exists, suppressTriage, now)
	return item, inserted && !backfilled, err
}

func mergeEngagementSubjectJSON(existingJSON, incomingJSON string) string {
	incomingTrimmed := strings.TrimSpace(incomingJSON)
	existingTrimmed := strings.TrimSpace(existingJSON)
	if incomingTrimmed == "" || incomingTrimmed == "{}" {
		return textutil.FirstNonEmpty(existingTrimmed, "{}")
	}
	if existingTrimmed == "" || existingTrimmed == "{}" {
		return incomingJSON
	}
	var existingSubject, incomingSubject inboxactivity.EngagementSubject
	if json.Unmarshal([]byte(existingTrimmed), &existingSubject) != nil {
		return incomingJSON
	}
	if json.Unmarshal([]byte(incomingTrimmed), &incomingSubject) != nil {
		return existingJSON
	}
	if incomingSubject.Kind == "" {
		incomingSubject.Kind = existingSubject.Kind
	}
	if incomingSubject.RemoteID == "" {
		incomingSubject.RemoteID = existingSubject.RemoteID
	}
	if incomingSubject.URL == "" {
		incomingSubject.URL = existingSubject.URL
	}
	if incomingSubject.Visibility == "" {
		incomingSubject.Visibility = existingSubject.Visibility
	}
	if incomingSubject.Root == nil {
		incomingSubject.Root = existingSubject.Root
	}
	if incomingSubject.Parent == nil {
		incomingSubject.Parent = existingSubject.Parent
	}
	if incomingSubject.Review == nil {
		incomingSubject.Review = existingSubject.Review
	}
	merged, err := json.Marshal(incomingSubject)
	if err != nil {
		return existingJSON
	}
	return string(merged)
}

func engagementItemFromComment(
	rendition models.Rendition,
	account models.SocialAccount,
	existing models.EngagementItem,
	comment platform.Comment,
	now time.Time,
) models.EngagementItem {
	attachments, safeAttachments := sanitizeCommentAttachments(comment.Attachments)
	body := boundedText(comment.Text, 10000)
	if comment.Deleted {
		body = ""
		attachments = "[]"
		safeAttachments = nil
		comment.AuthorID = ""
		comment.AuthorName = ""
		comment.AuthorHandle = ""
		comment.AuthorAvatarURL = ""
		comment.CanReply = false
		comment.CanHide = false
		comment.CanDelete = false
		comment.CanLike = false
		comment.CanUnlike = false
	}
	itemID := existing.ID
	if itemID == "" {
		itemID = uuid.NewString()
	}
	liked := comment.Liked
	canLike := comment.CanLike
	canUnlike := comment.CanUnlike
	if !comment.LikeStateKnown {
		if existing.ID != "" {
			liked = existing.Liked
		}
		canLike = comment.CanLike && !liked
		canUnlike = comment.CanUnlike && liked
	}
	return models.EngagementItem{
		ID:                  itemID,
		WorkspaceID:         account.WorkspaceID,
		RenditionID:         textutil.FirstNonEmpty(rendition.ID, existing.RenditionID),
		Kind:                textutil.FirstNonEmpty(existing.Kind, "comment"),
		SubjectJSON:         textutil.FirstNonEmpty(existing.SubjectJSON, "{}"),
		AutomationStoppedAt: existing.AutomationStoppedAt, RepliedAt: existing.RepliedAt,
		ReviewReplyCheckAt:   existing.ReviewReplyCheckAt,
		ReviewReplyWrittenAt: existing.ReviewReplyWrittenAt,
		SocialAccountID:      account.ID,
		Platform:             account.Platform,
		RemoteID:             textutil.FirstNonEmpty(existing.RemoteID, boundedText(comment.ID, 1000)),
		NativeRemoteID:       inboxactivity.NativeIdentity(account.Platform, comment.ID),
		ParentRemoteID:       textutil.FirstNonEmpty(boundedText(comment.ParentID, 1000), existing.ParentRemoteID),
		ConversationRemoteID: textutil.FirstNonEmpty(boundedText(comment.ConversationID, 512), existing.ConversationRemoteID),
		AuthorRemoteID:       boundedText(comment.AuthorID, 512),
		AuthorName:           boundedText(comment.AuthorName, 200),
		AuthorHandle:         boundedText(comment.AuthorHandle, 200),
		AuthorAvatarURL:      string(safeExternalURL(comment.AuthorAvatarURL)),
		Body:                 body,
		AttachmentsJSON:      attachments,
		IsOurs:               comment.IsOurs,
		CanReply:             comment.CanReply,
		CanHide:              comment.CanHide,
		CanDelete:            comment.CanDelete,
		CanLike:              canLike,
		CanUnlike:            canUnlike,
		Liked:                liked,
		Hidden:               comment.Hidden,
		ReadAt:               existing.ReadAt,
		ArchivedAt:           existing.ArchivedAt,
		EditedAt:             engagementEditedAt(existing, comment, attachments, now),
		DeletedAt:            engagementDeletedAt(existing, comment, now),
		RemoteCreatedAt:      firstNonZeroTime(platform.ProviderTime(comment.CreatedAt), existing.RemoteCreatedAt),
		LastSeenAt:           now,
		CreatedAt:            firstNonZeroTime(existing.CreatedAt, now),
		UpdatedAt:            now,
		Attachments:          safeAttachments,
	}
}

func engagementEditedAt(existing models.EngagementItem, comment platform.Comment, attachments string, now time.Time) time.Time {
	remoteUpdatedAt := platform.ProviderTime(comment.UpdatedAt)
	if !remoteUpdatedAt.IsZero() && remoteUpdatedAt.After(platform.ProviderTime(comment.CreatedAt)) {
		return remoteUpdatedAt
	}
	if existing.ID != "" &&
		(existing.Body != boundedText(comment.Text, 10000) || !database.SameJSON(existing.AttachmentsJSON, attachments)) {
		return now
	}
	return existing.EditedAt
}

func engagementDeletedAt(existing models.EngagementItem, comment platform.Comment, now time.Time) time.Time {
	if comment.Deleted && existing.DeletedAt.IsZero() {
		return now
	}
	return existing.DeletedAt
}

func (s *Service) notifyNewEngagement(
	ctx context.Context,
	db bun.IDB,
	publication models.Publication,
	rendition models.Rendition,
	account models.SocialAccount,
	item models.EngagementItem,
) error {
	if s.notifications == nil || publication.CreatedByID == "" {
		return nil
	}
	outcome, err := notifications.NewEngagementReceivedOutcome(notifications.EngagementReceivedFacts{
		RecipientUserID: publication.CreatedByID, WorkspaceID: account.WorkspaceID,
		EngagementID: item.ID, EventID: engagementNotificationEventID(account, item),
		PublicationID: publication.ID, RenditionID: rendition.ID,
		Provider: account.Platform, AuthorName: textutil.FirstNonEmpty(item.AuthorName, item.AuthorHandle),
	})
	if err != nil {
		return err
	}
	return s.notifications.RecordWithDB(ctx, db, outcome)
}

func engagementNotificationEventID(account models.SocialAccount, item models.EngagementItem) string {
	identity := textutil.FirstNonEmpty(strings.TrimSpace(item.NativeRemoteID), strings.TrimSpace(item.RemoteID))
	if account.ID != "" && identity != "" {
		return account.ID + ":" + identity
	}
	return item.ID
}

func (s *Service) resolveAndStoreContentURL(
	ctx context.Context,
	commenter platform.CommentAdapter,
	accessToken string,
	account models.SocialAccount,
	rendition *models.Rendition,
) {
	if platform.IsSafeContentURL(rendition.ExternalURL) {
		return
	}
	resolver, ok := commenter.(platform.ContentURLResolver)
	if !ok {
		return
	}
	address, err := resolver.ResolveContentURL(ctx, accessToken, account.AccountID, rendition.ExternalID)
	resolved := weblink.Clean(address)
	if err != nil || !platform.IsSafeContentURL(resolved) {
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

func validateEngagementAction(item models.EngagementItem, action, message string) (string, error) {
	message = strings.TrimSpace(message)
	if item.Kind == "review" {
		return validateReviewAction(item, action, message)
	}
	switch action {
	case "private_reply", "reply":
		return validateCommentReplyAction(item, action, message)
	case "hide":
		if !item.CanHide {
			return "", fmt.Errorf("this can't be hidden from OpenPost. Hide it on the network instead")
		}
	case "delete":
		if !item.CanDelete {
			return "", fmt.Errorf("your account can't delete this")
		}
	case "like":
		if !item.CanLike || item.Liked {
			return "", fmt.Errorf("this can't be liked from OpenPost")
		}
	case "unlike":
		if !item.CanUnlike || !item.Liked {
			return "", fmt.Errorf("this like can't be removed from OpenPost")
		}
	default:
		return "", fmt.Errorf("unsupported engagement action %q", action)
	}
	return message, nil
}

// QueueProviderCommentAction moves the publication comment endpoints onto the
// same durable, one-attempt provider-write path as stored Engagement actions.
// The opaque provider comment ID and reply body stay in the application job
// payload; provider_write_attempts stores only their digest.
//
//nolint:gocyclo // Validation and the fenced ownership query intentionally stay at this transport-independent boundary.
func QueueProviderCommentAction(ctx context.Context, db *bun.DB, gate FeatureGate, input ProviderCommentActionInput) (string, error) {
	input.WorkspaceID = strings.TrimSpace(input.WorkspaceID)
	input.PublicationID = strings.TrimSpace(input.PublicationID)
	input.RenditionID = strings.TrimSpace(input.RenditionID)
	input.SocialAccountID = strings.TrimSpace(input.SocialAccountID)
	input.ProviderCommentID = strings.TrimSpace(input.ProviderCommentID)
	input.Action = strings.ToLower(strings.TrimSpace(input.Action))
	input.Message = strings.TrimSpace(input.Message)
	input.Actor.UserID = strings.TrimSpace(input.Actor.UserID)
	if input.WorkspaceID == "" || input.PublicationID == "" || input.RenditionID == "" ||
		input.SocialAccountID == "" || input.ProviderCommentID == "" || input.Actor.UserID == "" {
		return "", fmt.Errorf("provider comment action ownership is required")
	}
	if gate == nil {
		return "", ErrEngagementOff
	}
	enabled, err := gate.IsEffectiveEnabled(ctx, input.SocialAccountID, "engagement")
	if err != nil || !enabled {
		return "", ErrEngagementOff
	}
	switch input.Action {
	case "reply":
		if input.Message == "" {
			return "", fmt.Errorf("reply message is required")
		}
	case "hide", "delete":
		if input.Message != "" {
			return "", fmt.Errorf("%s comment action cannot include a message", input.Action)
		}
	default:
		return "", fmt.Errorf("unsupported provider comment action %q", input.Action)
	}
	jobID := uuid.NewString()
	if err := db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockWorkspace(txCtx, tx, input.WorkspaceID); err != nil {
			return err
		}
		decision, err := workspaceaccess.NewAuthorizer(tx).Authorize(txCtx, input.WorkspaceID, input.Actor, workspaceaccess.LevelEdit)
		if err != nil {
			return fmt.Errorf("authorize provider comment action: %w", err)
		}
		if !decision.Allowed {
			return ErrAccessDenied
		}
		if err := requireAccount(txCtx, tx, input.Actor, input.WorkspaceID, input.SocialAccountID); err != nil {
			return err
		}
		var ownerCount int
		if err := tx.NewSelect().
			ColumnExpr("COUNT(*)").
			TableExpr("renditions AS rendition").
			Join("JOIN publications AS publication ON publication.id = rendition.publication_id").
			Join("JOIN social_accounts AS account ON account.id = rendition.social_account_id").
			Where("publication.id = ? AND publication.workspace_id = ?", input.PublicationID, input.WorkspaceID).
			Where("rendition.id = ? AND rendition.social_account_id = ?", input.RenditionID, input.SocialAccountID).
			Where("account.workspace_id = publication.workspace_id AND account.is_active = ?", true).
			Scan(txCtx, &ownerCount); err != nil {
			return fmt.Errorf("validate provider comment action owner: %w", err)
		}
		if ownerCount != 1 {
			return fmt.Errorf("provider comment action target does not belong to the publication workspace")
		}
		payload, err := json.Marshal(engagementActionJob{
			JobID: jobID, WorkspaceID: input.WorkspaceID, PublicationID: input.PublicationID,
			RenditionID: input.RenditionID, SocialAccountID: input.SocialAccountID,
			ProviderCommentID: input.ProviderCommentID, Action: input.Action,
			Message: input.Message, UserID: input.Actor.UserID, Authority: input.Actor.WorkSnapshot(input.WorkspaceID, decision, time.Now().UTC()),
		})
		if err != nil {
			return fmt.Errorf("encode provider comment action: %w", err)
		}
		return enqueueProviderCommentJob(txCtx, tx, jobID, string(payload))
	}); err != nil {
		return "", fmt.Errorf("queue provider comment action: %w", err)
	}
	return jobID, nil
}

func enqueueProviderCommentJob(ctx context.Context, db bun.IDB, jobID, payload string) error {
	_, _, err := jobregistry.Enqueue(ctx, db, jobregistry.Spec{Type: JobTypeEngagementAct, Payload: payload, ID: jobID})
	return err
}

func (s *Service) performEngagementAction(ctx context.Context, input engagementActionJob) (resultErr error) {
	if input.ReviewJobID != "" {
		defer func() {
			if resultErr != nil {
				resultErr = s.continueReviewOperation(ctx, input, resultErr)
			}
		}()
	}
	if input.ProviderCommentID != "" || input.RenditionID != "" || input.JobID != "" {
		return s.performProviderCommentAction(ctx, input)
	}
	var item models.EngagementItem
	if err := s.db.NewSelect().Model(&item).Where("id = ?", input.ItemID).Scan(ctx); err != nil {
		return err
	}
	if item.Kind == "review" {
		return s.performReviewAction(ctx, item, input)
	}
	decodeEngagementSubject(&item)
	if !s.isEngagementEnabled(ctx, item.SocialAccountID) {
		return ErrEngagementOff
	}
	var account models.SocialAccount
	if err := s.db.NewSelect().Model(&account).Where("id = ?", item.SocialAccountID).Scan(ctx); err != nil {
		return err
	}
	commenter, ok := s.adapter(ctx, account).(platform.CommentAdapter)
	if !ok {
		return fmt.Errorf("engagement actions are unsupported")
	}
	var authority *activityAuthority
	if requiresActivityAuthority(item, input) {
		current, err := s.loadActivityAuthority(ctx, s.db, account.ID)
		if err != nil {
			return err
		}
		authority = &current
		account = current.Account
	}
	token, err := s.engagementToken(ctx, account)
	if err != nil {
		return err
	}
	err = s.executeEngagementAction(ctx, commenter, token, account, &item, input, authority)
	if err != nil {
		_ = s.notifyReplyFailed(ctx, input.UserID, item, account, input, err)
	}
	return err
}

func (s *Service) notifyReplyFailed(ctx context.Context, userID string, item models.EngagementItem, account models.SocialAccount, input engagementActionJob, writeErr error) error {
	if s.notifications == nil || strings.TrimSpace(userID) == "" {
		return nil
	}
	outcome, err := notifications.NewReplyFailedOutcome(notifications.ReplyFailedFacts{
		RecipientUserID: userID, WorkspaceID: item.WorkspaceID, EngagementID: item.ID,
		AttemptID: textutil.FirstNonEmpty(input.JobID, item.ID+":"+input.Action), Provider: account.Platform,
		Unconfirmed: providerwrite.IsAmbiguous(writeErr),
	})
	if err != nil {
		return err
	}
	return s.notifications.Record(ctx, outcome)
}

func (s *Service) executeEngagementAction(
	ctx context.Context,
	commenter platform.CommentAdapter,
	token string,
	account models.SocialAccount,
	item *models.EngagementItem,
	input engagementActionJob,
	authority *activityAuthority,
) error {
	// Preserve the historical namespace so accepted writes fenced before the
	// module extraction remain idempotent after deployment.
	fingerprint, err := providerwrite.Fingerprint("engagement-action-v1", map[string]string{
		"item_id": item.ID, "remote_id": item.RemoteID, "action": input.Action, "message": input.Message,
	})
	if err != nil {
		return err
	}
	execution, _ := providerwrite.JobExecutionFromContext(ctx)
	operationOwner := execution.ID
	if operationOwner == "" {
		operationOwner = item.ID + ":" + input.Action
	}
	_, err = providerwrite.New(s.db).Execute(ctx, providerwrite.Input{
		OperationID: "engagement:" + operationOwner,
		JobID:       execution.ID, WorkspaceID: item.WorkspaceID,
		SocialAccountID: account.ID, TargetKey: engagementProviderKey(account),
		Provider: account.Platform, Operation: "engagement_" + input.Action,
		PayloadFingerprint: fingerprint,
	}, func(sendCtx context.Context, control *providerwrite.Control) (platform.PublishResult, error) {
		if err := input.authorize(sendCtx, s.db, item.WorkspaceID, account.ID, workspaceaccess.LevelEdit); err != nil {
			return platform.PublishResult{}, err
		}
		if authority != nil {
			current, err := s.loadActivityAuthority(sendCtx, s.db, account.ID)
			if err != nil {
				return platform.PublishResult{}, err
			}
			if current.Account.OAuthGrantID != authority.Account.OAuthGrantID || !current.GrantConsentedAt.Equal(authority.GrantConsentedAt) || !current.FeatureDecidedAt.Equal(authority.FeatureDecidedAt) || current.Account.GrantedScopes != authority.Account.GrantedScopes {
				return platform.PublishResult{}, errActivityChanged
			}
		}
		var currentItem models.EngagementItem
		if err := s.db.NewSelect().Model(&currentItem).Where("id = ?", item.ID).Scan(sendCtx); err != nil {
			return platform.PublishResult{}, err
		}
		if err := s.checkAutomationWrite(sendCtx, s.db, currentItem, input); err != nil {
			return platform.PublishResult{}, err
		}
		if err := s.beginEngagementWrite(control, item, input, account, authority); err != nil {
			return platform.PublishResult{}, err
		}
		return sendEngagementAction(sendCtx, commenter, token, account, item, input)
	}, nil)
	if err != nil {
		return err
	}
	return s.commitEngagementActionReceipt(ctx, item, input.Action, input.Message, input.AutomationID)
}

func sendEngagementAction(
	ctx context.Context,
	commenter platform.CommentAdapter,
	token string,
	account models.SocialAccount,
	item *models.EngagementItem,
	input engagementActionJob,
) (platform.PublishResult, error) {
	switch input.Action {
	case "private_reply", "reply":
		return sendCommentReply(ctx, commenter, token, account, item, input)
	case "hide":
		if err := commenter.HideComment(ctx, token, account.AccountID, item.RemoteID); err != nil {
			return platform.PublishResult{}, err
		}
		return platform.AcceptedPublishResult(item.RemoteID), nil
	case "delete":
		if err := commenter.DeleteComment(ctx, token, account.AccountID, item.RemoteID); err != nil {
			return platform.PublishResult{}, err
		}
		return platform.AcceptedPublishResult(item.RemoteID), nil
	case "like", "unlike":
		reactions, supported := commenter.(platform.CommentReactionAdapter)
		if !supported {
			return platform.PublishResult{}, fmt.Errorf("reactions are unsupported")
		}
		var err error
		if input.Action == "like" {
			err = reactions.LikeComment(ctx, token, account.AccountID, item.RemoteID)
		} else {
			err = reactions.UnlikeComment(ctx, token, account.AccountID, item.RemoteID)
		}
		if err != nil {
			return platform.PublishResult{}, err
		}
		return platform.AcceptedPublishResult(item.RemoteID), nil
	default:
		return platform.PublishResult{}, fmt.Errorf("unsupported engagement action %q", input.Action)
	}
}

func (s *Service) performProviderCommentAction(ctx context.Context, input engagementActionJob) error {
	input, err := normalizeProviderCommentActionJob(input)
	if err != nil {
		return err
	}
	if !s.isEngagementEnabled(ctx, input.SocialAccountID) {
		return ErrEngagementOff
	}
	execution, hasExecution := providerwrite.JobExecutionFromContext(ctx)
	if hasExecution && execution.ID != input.JobID {
		return fmt.Errorf("provider comment action job identity changed")
	}
	account, err := s.loadProviderCommentActionAccount(ctx, input)
	if err != nil {
		return err
	}
	commenter, ok := s.adapter(ctx, account).(platform.CommentAdapter)
	if !ok || commenter == nil {
		return fmt.Errorf("provider comment actions are unsupported")
	}
	token, err := s.engagementToken(ctx, account)
	if err != nil {
		return fmt.Errorf("load provider comment token: %w", err)
	}
	result, writeErr := s.executeProviderCommentWrite(ctx, input, account, commenter, token)
	return s.finishProviderCommentAction(ctx, input, account.Platform, result, writeErr)
}

func normalizeProviderCommentActionJob(input engagementActionJob) (engagementActionJob, error) {
	input.JobID = strings.TrimSpace(input.JobID)
	input.WorkspaceID = strings.TrimSpace(input.WorkspaceID)
	input.PublicationID = strings.TrimSpace(input.PublicationID)
	input.RenditionID = strings.TrimSpace(input.RenditionID)
	input.SocialAccountID = strings.TrimSpace(input.SocialAccountID)
	input.ProviderCommentID = strings.TrimSpace(input.ProviderCommentID)
	input.Action = strings.ToLower(strings.TrimSpace(input.Action))
	input.Message = strings.TrimSpace(input.Message)
	if input.JobID == "" || input.WorkspaceID == "" || input.PublicationID == "" ||
		input.RenditionID == "" || input.SocialAccountID == "" || input.ProviderCommentID == "" {
		return engagementActionJob{}, fmt.Errorf("provider comment action job is incomplete")
	}
	switch input.Action {
	case "reply":
		if input.Message == "" {
			return engagementActionJob{}, fmt.Errorf("provider comment reply message is required")
		}
	case "hide", "delete":
		if input.Message != "" {
			return engagementActionJob{}, fmt.Errorf("provider comment %s action cannot include a message", input.Action)
		}
	default:
		return engagementActionJob{}, fmt.Errorf("unsupported provider comment action %q", input.Action)
	}
	return input, nil
}

func (s *Service) loadProviderCommentActionAccount(ctx context.Context, input engagementActionJob) (models.SocialAccount, error) {
	var rendition models.Rendition
	if err := s.db.NewSelect().Model(&rendition).
		Where("id = ? AND publication_id = ? AND social_account_id = ?", input.RenditionID, input.PublicationID, input.SocialAccountID).
		Scan(ctx); err != nil {
		return models.SocialAccount{}, fmt.Errorf("load provider comment rendition: %w", err)
	}
	var publication models.Publication
	if err := s.db.NewSelect().Model(&publication).
		Where("id = ? AND workspace_id = ?", input.PublicationID, input.WorkspaceID).
		Scan(ctx); err != nil {
		return models.SocialAccount{}, fmt.Errorf("load provider comment publication: %w", err)
	}
	var account models.SocialAccount
	if err := s.db.NewSelect().Model(&account).
		Where("id = ? AND workspace_id = ? AND is_active = ?", input.SocialAccountID, input.WorkspaceID, true).
		Scan(ctx); err != nil {
		return models.SocialAccount{}, fmt.Errorf("load provider comment account: %w", err)
	}
	return account, nil
}

func (s *Service) finishProviderCommentAction(
	ctx context.Context,
	input engagementActionJob,
	provider string,
	result platform.PublishResult,
	writeErr error,
) error {
	if writeErr != nil {
		event, status, message := lifecycle.EventModerationActionFailed, lifecycle.StatusFailed, "comment "+input.Action+" failed"
		if providerwrite.IsAmbiguous(writeErr) {
			// The action may have worked. Calling it failed invites a second one.
			event, status, message = lifecycle.EventProviderProcessing, lifecycle.StatusInfo, "comment "+input.Action+" not confirmed"
		}
		s.recordProviderCommentLifecycle(ctx, input, event, status, message, map[string]any{
			"action": input.Action, "provider_comment_id": input.ProviderCommentID,
			"error_class": providerCommentErrorClass(writeErr),
		})
		if s.notifications != nil && input.UserID != "" {
			outcome, outcomeErr := notifications.NewReplyFailedOutcome(notifications.ReplyFailedFacts{
				RecipientUserID: input.UserID, WorkspaceID: input.WorkspaceID,
				EngagementID: input.ProviderCommentID, AttemptID: input.JobID, Provider: provider,
				Unconfirmed: providerwrite.IsAmbiguous(writeErr),
			})
			if outcomeErr == nil {
				_ = s.notifications.Record(ctx, outcome)
			}
		}
		return writeErr
	}
	message := "comment " + input.Action + " completed"
	switch input.Action {
	case "reply":
		message = "comment reply sent"
	case "hide":
		message = "comment hidden"
	case "delete":
		message = "comment deleted"
	}
	metadata := map[string]any{
		"action": input.Action, "provider_comment_id": input.ProviderCommentID,
	}
	if result.ExternalID != "" {
		metadata["reply_id"] = result.ExternalID
	}
	s.recordProviderCommentLifecycle(ctx, input, lifecycle.EventCommentActionSucceeded, lifecycle.StatusSucceeded, message, metadata)
	return nil
}

func (s *Service) executeProviderCommentWrite(
	ctx context.Context,
	input engagementActionJob,
	account models.SocialAccount,
	commenter platform.CommentAdapter,
	token string,
) (platform.PublishResult, error) {
	fingerprint, err := providerwrite.Fingerprint("provider-comment-action-v1", map[string]string{
		"workspace_id": input.WorkspaceID, "publication_id": input.PublicationID,
		"rendition_id": input.RenditionID, "social_account_id": input.SocialAccountID,
		"provider_comment_id": input.ProviderCommentID, "action": input.Action,
		"message": input.Message,
	})
	if err != nil {
		return platform.PublishResult{}, err
	}
	return providerwrite.New(s.db).Execute(ctx, providerwrite.Input{
		OperationID: "provider-comment:" + input.JobID, JobID: input.JobID,
		WorkspaceID: input.WorkspaceID, SocialAccountID: account.ID,
		TargetKey: engagementProviderKey(account), Provider: account.Platform,
		Operation: "comment_" + input.Action, PayloadFingerprint: fingerprint,
	}, func(sendCtx context.Context, control *providerwrite.Control) (platform.PublishResult, error) {
		if err := input.authorize(sendCtx, s.db, input.WorkspaceID, account.ID, workspaceaccess.LevelEdit); err != nil {
			return platform.PublishResult{}, err
		}
		if beginErr := control.Begin(platform.PublishResult{
			ProviderState: "comment_" + input.Action, RetrySafety: platform.PublishRetryNever,
		}); beginErr != nil {
			return platform.PublishResult{}, beginErr
		}
		switch input.Action {
		case "reply":
			replyID, replyErr := commenter.ReplyToComment(sendCtx, token, account.AccountID, input.ProviderCommentID, input.Message)
			if replyErr != nil {
				return platform.PublishResult{}, replyErr
			}
			return platform.AcceptedPublishResult(replyID), nil
		case "hide":
			if hideErr := commenter.HideComment(sendCtx, token, account.AccountID, input.ProviderCommentID); hideErr != nil {
				return platform.PublishResult{}, hideErr
			}
			return platform.AcceptedPublishResult(""), nil
		case "delete":
			if deleteErr := commenter.DeleteComment(sendCtx, token, account.AccountID, input.ProviderCommentID); deleteErr != nil {
				return platform.PublishResult{}, deleteErr
			}
			return platform.AcceptedPublishResult(""), nil
		default:
			return platform.PublishResult{}, fmt.Errorf("unsupported provider comment action %q", input.Action)
		}
	}, nil)
}

func (s *Service) recordProviderCommentLifecycle(
	ctx context.Context,
	input engagementActionJob,
	eventType, status, message string,
	metadata map[string]any,
) {
	metadata["job_id"] = input.JobID
	_, _ = lifecycle.NewService(s.db).Record(ctx, lifecycle.EventInput{
		WorkspaceID: input.WorkspaceID, PublicationID: input.PublicationID,
		RenditionID: input.RenditionID, Type: eventType, Status: status,
		Message: message, Metadata: metadata,
		IdempotencyKey: "provider-comment:" + input.JobID + ":" + status,
	})
}

func providerCommentErrorClass(err error) string {
	if providerwrite.IsAmbiguous(err) {
		return "ambiguous_provider_write"
	}
	if _, pending := providerwrite.IsPending(err); pending {
		return "provider_processing"
	}
	var providerErr *platform.HTTPError
	if errors.As(err, &providerErr) {
		if providerErr.StatusCode >= 400 && providerErr.StatusCode < 500 {
			return "provider_rejected"
		}
		return "provider_unavailable"
	}
	return "provider_write_failed"
}

type Cursor struct {
	OccurredAt time.Time
	CreatedAt  time.Time
	ID         string
}

type Query struct {
	TriageFilter  string
	Kind          string
	WorkspaceID   string
	Platform      string
	AccountID     string
	PublicationID string
	// Search matches the item text, author name or handle, ignoring case.
	Search     string
	UnreadOnly bool
	// FollowUpOnly keeps items flagged for follow-up; Archived still applies.
	FollowUpOnly bool
	Archived     bool
	Limit        int
	Offset       int
	Cursor       *Cursor
}

type Page struct {
	TriageEnabled bool
	Items         []models.EngagementItem
	Total         int
	NextCursor    *Cursor
}

const engagementOccurredAtSQL = "COALESCE(remote_created_at, created_at)"

func (s *Service) ListEngagement(ctx context.Context, actor Actor, input Query) (Page, error) {
	if err := s.authorize(ctx, input.WorkspaceID, actor, workspaceaccess.LevelRead); err != nil {
		return Page{}, err
	}
	return s.listEngagement(ctx, actor, input)
}

func (s *Service) listEngagement(ctx context.Context, actor Actor, input Query) (Page, error) {
	if err := dataretention.PurgeYouTube(ctx, s.db, s.now(), input.WorkspaceID, ""); err != nil {
		return Page{}, err
	}
	if input.Limit <= 0 || input.Limit > 100 {
		input.Limit = 50
	}
	query := s.db.NewSelect().Model((*models.EngagementItem)(nil)).Where("workspace_id = ?", input.WorkspaceID).Where("(platform <> ? OR last_seen_at > ?)", "youtube", s.now().Add(-dataretention.YouTubeCacheAge))
	query = engagementFilters(query, actor, input)
	count, err := query.Count(ctx)
	if err != nil {
		return Page{}, err
	}
	var items []models.EngagementItem
	query = s.db.NewSelect().Model(&items).Where("workspace_id = ?", input.WorkspaceID).Where("(platform <> ? OR last_seen_at > ?)", "youtube", s.now().Add(-dataretention.YouTubeCacheAge))
	query = engagementFilters(query, actor, input)
	if input.Cursor != nil {
		query = query.Where(
			"("+engagementOccurredAtSQL+" < ? OR ("+engagementOccurredAtSQL+" = ? AND (created_at < ? OR (created_at = ? AND id < ?))))",
			input.Cursor.OccurredAt, input.Cursor.OccurredAt, input.Cursor.CreatedAt, input.Cursor.CreatedAt, input.Cursor.ID,
		)
	}
	query = query.OrderExpr(engagementOccurredAtSQL+" DESC").Order("created_at DESC", "id DESC")
	if input.Cursor == nil {
		query = query.Offset(int64(max(0, input.Offset)))
	}
	err = query.Limit(int64(input.Limit + 1)).Scan(ctx)
	if err != nil {
		return Page{}, err
	}
	hasMore := len(items) > input.Limit
	if hasMore {
		items = items[:input.Limit]
	}
	if err := s.hydrateEngagementProviderURLs(ctx, items); err != nil {
		return Page{}, err
	}
	enabled, err := s.triageEnabled(ctx, input.WorkspaceID)
	if err != nil {
		return Page{}, err
	}
	page := Page{Items: items, Total: int(count), TriageEnabled: enabled}
	if hasMore && len(items) > 0 {
		last := items[len(items)-1]
		occurredAt := last.RemoteCreatedAt
		if occurredAt.IsZero() {
			occurredAt = last.CreatedAt
		}
		page.NextCursor = &Cursor{OccurredAt: occurredAt, CreatedAt: last.CreatedAt, ID: last.ID}
	}
	return page, nil
}

func (s *Service) hydrateEngagementProviderURLs(ctx context.Context, items []models.EngagementItem) error {
	if len(items) == 0 {
		return nil
	}
	if err := s.hydrateTriage(ctx, items); err != nil {
		return err
	}
	hydration, err := s.loadEngagementHydrationContext(ctx, items)
	if err != nil {
		return err
	}
	autoByItem, err := s.loadAutomationSummaries(ctx, items)
	if err != nil {
		return err
	}
	operations, err := s.loadReviewOperations(ctx, items)
	if err != nil {
		return err
	}
	now := s.now()
	for index := range items {
		hydrateEngagementItem(&items[index], hydration, autoByItem, operations, now)
	}
	return nil
}

func hydrateEngagementItem(
	item *models.EngagementItem,
	hydration engagementHydrationContext,
	autoByItem map[string]AutomationReply,
	operations map[string]models.EngagementReviewOperation,
	now time.Time,
) {
	if reply, ok := autoByItem[item.ID]; ok {
		item.AutomationState = reply.State
		item.AutomationRunID = reply.RunID
	}
	if operation, found := operations[item.ID]; found {
		item.ReplyJobID, item.ReplyOperationState = operation.JobID, operation.State
	}
	decodeEngagementSubject(item)
	rendition, renditionOK := hydration.renditions[item.RenditionID]
	account, accountOK := hydration.accounts[item.SocialAccountID]
	if accountOK {
		item.AccountUsername = account.AccountUsername
	}
	if item.Subject != nil {
		item.ProviderPostURL = item.Subject.URL
	}
	if renditionOK && accountOK {
		item.ProviderPostURL = providerPostURL(rendition, account)
		item.AccountUsername = account.AccountUsername
		publication := hydration.publications[rendition.PublicationID]
		item.PublicationID = publication.ID
		item.PublicationTitle = boundedText(publication.Title, 200)
		item.PublicationExcerpt = boundedText(publication.SourceText, 280)
		item.PublicationThumbnailURL = cmp.Or(
			hydration.thumbnails[rendition.ID], hydration.thumbnails[rendition.PublicationID],
		)
	} else if !renditionOK && item.ConversationRemoteID != "" {
		hydrateExternalPostMetadata(item, hydration.externalStates, now)
	}
	if json.Unmarshal([]byte(item.AttachmentsJSON), &item.Attachments) != nil {
		item.Attachments = []models.EngagementAttachment{}
	}
}

func hydrateExternalPostMetadata(
	item *models.EngagementItem,
	externalStates map[externalPostKey]models.ExternalPostEngagementSyncState,
	now time.Time,
) {
	extState, ok := externalStates[externalPostKey{
		workspaceID:     item.WorkspaceID,
		socialAccountID: item.SocialAccountID,
		externalPostID:  item.ConversationRemoteID,
	}]
	if !ok {
		return
	}
	if extState.Platform == "youtube" {
		fetchedAt := firstNonZeroTime(extState.MetadataFetchedAt, extState.CreatedAt)
		if fetchedAt.IsZero() || !fetchedAt.After(now.Add(-dataretention.YouTubeCacheAge)) {
			return
		}
	}
	if item.PublicationExcerpt == "" && extState.PostExcerpt != "" {
		item.PublicationExcerpt = boundedText(extState.PostExcerpt, 280)
	}
	if item.ProviderPostURL == "" {
		item.ProviderPostURL = safeExternalURL(extState.PostURL)
	}
}

type externalPostKey struct {
	workspaceID     string
	socialAccountID string
	externalPostID  string
}

type engagementHydrationContext struct {
	renditions     map[string]models.Rendition
	accounts       map[string]models.SocialAccount
	publications   map[string]models.Publication
	externalStates map[externalPostKey]models.ExternalPostEngagementSyncState
	// thumbnails holds the first picture of a rendition or publication, by its ID.
	thumbnails map[string]string
}

func collectHydrationIDs(items []models.EngagementItem) (renditionIDs, accountIDs, extWorkspaceIDs []string, extKeys []externalPostKey) {
	renditionIDs = make([]string, 0, len(items))
	seenRenditions := make(map[string]struct{}, len(items))
	accountIDs = make([]string, 0, len(items))
	seenAccounts := make(map[string]struct{}, len(items))
	extKeys = make([]externalPostKey, 0, len(items))
	seenExtKeys := make(map[externalPostKey]struct{}, len(items))
	extWorkspaceIDs = make([]string, 0, 1)
	seenExtWorkspaces := make(map[string]struct{}, 1)
	for _, item := range items {
		if item.RenditionID != "" {
			if _, ok := seenRenditions[item.RenditionID]; !ok {
				seenRenditions[item.RenditionID] = struct{}{}
				renditionIDs = append(renditionIDs, item.RenditionID)
			}
		} else if item.WorkspaceID != "" && item.SocialAccountID != "" && item.ConversationRemoteID != "" {
			key := externalPostKey{
				workspaceID:     item.WorkspaceID,
				socialAccountID: item.SocialAccountID,
				externalPostID:  item.ConversationRemoteID,
			}
			if _, ok := seenExtKeys[key]; !ok {
				seenExtKeys[key] = struct{}{}
				extKeys = append(extKeys, key)
			}
			if _, ok := seenExtWorkspaces[item.WorkspaceID]; !ok {
				seenExtWorkspaces[item.WorkspaceID] = struct{}{}
				extWorkspaceIDs = append(extWorkspaceIDs, item.WorkspaceID)
			}
		}
		if item.SocialAccountID != "" {
			if _, ok := seenAccounts[item.SocialAccountID]; !ok {
				seenAccounts[item.SocialAccountID] = struct{}{}
				accountIDs = append(accountIDs, item.SocialAccountID)
			}
		}
	}
	return renditionIDs, accountIDs, extWorkspaceIDs, extKeys
}

func (s *Service) loadExternalPostStatesByKey(
	ctx context.Context,
	workspaceIDs []string,
	extKeys []externalPostKey,
) (map[externalPostKey]models.ExternalPostEngagementSyncState, error) {
	externalStatesByKey := make(map[externalPostKey]models.ExternalPostEngagementSyncState)
	if len(extKeys) == 0 {
		return externalStatesByKey, nil
	}
	var extStates []models.ExternalPostEngagementSyncState
	extQuery := s.db.NewSelect().Model(&extStates).
		Where("workspace_id IN (?)", bun.List(workspaceIDs)).
		WhereGroup(" AND ", func(sq *bun.SelectQuery) *bun.SelectQuery {
			for _, key := range extKeys {
				sq = sq.WhereOr("(workspace_id = ? AND social_account_id = ? AND external_post_id = ?)", key.workspaceID, key.socialAccountID, key.externalPostID)
			}
			return sq
		})
	if err := extQuery.Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("load external engagement post states: %w", err)
	}
	for _, state := range extStates {
		externalStatesByKey[externalPostKey{
			workspaceID:     state.WorkspaceID,
			socialAccountID: state.SocialAccountID,
			externalPostID:  state.ExternalPostID,
		}] = state
	}
	return externalStatesByKey, nil
}

func (s *Service) loadEngagementHydrationContext(
	ctx context.Context,
	items []models.EngagementItem,
) (engagementHydrationContext, error) {
	renditionIDs, accountIDs, extWorkspaceIDs, extKeys := collectHydrationIDs(items)
	var renditions []models.Rendition
	if len(renditionIDs) > 0 {
		if err := s.db.NewSelect().Model(&renditions).Where("id IN (?)", bun.List(renditionIDs)).Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
			return engagementHydrationContext{}, fmt.Errorf("load engagement renditions: %w", err)
		}
	}
	var accounts []models.SocialAccount
	if len(accountIDs) > 0 {
		if err := s.db.NewSelect().Model(&accounts).Where("id IN (?)", bun.List(accountIDs)).Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
			return engagementHydrationContext{}, fmt.Errorf("load engagement accounts: %w", err)
		}
	}
	renditionByID := make(map[string]models.Rendition, len(renditions))
	publicationIDs := make([]string, 0, len(renditions))
	for _, rendition := range renditions {
		renditionByID[rendition.ID] = rendition
		publicationIDs = append(publicationIDs, rendition.PublicationID)
	}
	var publications []models.Publication
	if len(publicationIDs) > 0 {
		if err := s.db.NewSelect().Model(&publications).Where("id IN (?)", bun.List(publicationIDs)).Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
			return engagementHydrationContext{}, fmt.Errorf("load engagement publications: %w", err)
		}
	}
	publicationByID := make(map[string]models.Publication, len(publications))
	for _, publication := range publications {
		publicationByID[publication.ID] = publication
	}
	accountByID := make(map[string]models.SocialAccount, len(accounts))
	for _, account := range accounts {
		accountByID[account.ID] = account
	}
	externalStatesByKey, err := s.loadExternalPostStatesByKey(ctx, extWorkspaceIDs, extKeys)
	if err != nil {
		return engagementHydrationContext{}, err
	}
	thumbnails, err := s.loadPostThumbnails(ctx, renditionIDs, publicationIDs)
	if err != nil {
		return engagementHydrationContext{}, err
	}
	return engagementHydrationContext{
		thumbnails:     thumbnails,
		renditions:     renditionByID,
		accounts:       accountByID,
		publications:   publicationByID,
		externalStates: externalStatesByKey,
	}, nil
}

func providerPostURL(rendition models.Rendition, account models.SocialAccount) weblink.Link {
	if platform.IsSafeContentURL(rendition.ExternalURL) {
		return rendition.ExternalURL
	}
	return weblink.Clean(platform.DeterministicContentURL(
		rendition.Platform,
		account.AccountID,
		account.AccountUsername,
		account.InstanceURL,
		rendition.ExternalID,
		rendition.OutputProfile,
	))
}

// resolveRenditionAccount preserves comment collection for renditions created
// before an OAuth reconnect. Current reconnects reuse the provider identity,
// while older databases can contain an inactive row and a newer active row for
// the same remote account.
func (s *Service) resolveRenditionAccount(ctx context.Context, accountID string) (models.SocialAccount, error) {
	var original models.SocialAccount
	if err := s.db.NewSelect().Model(&original).Where("id = ?", accountID).Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return models.SocialAccount{}, nil
		}
		return models.SocialAccount{}, fmt.Errorf("load rendition account: %w", err)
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
		return models.SocialAccount{}, fmt.Errorf("load replacement rendition account: %w", err)
	}
	return replacement, nil
}

func engagementFilters(query *bun.SelectQuery, actor Actor, input Query) *bun.SelectQuery {
	query = query.Where("is_ours = ?", false).Where("?", externalapps.SeesAccount(actor, "engagement_item.social_account_id"))
	if input.TriageFilter != "" {
		query = filterTriage(query, input.TriageFilter)
	}
	if input.Kind != "" {
		query = query.Where("kind = ?", input.Kind)
	}
	if input.Platform != "" {
		query = query.Where("platform = ?", input.Platform)
	}
	if input.AccountID != "" {
		query = query.Where("social_account_id = ?", input.AccountID)
	}
	if input.PublicationID != "" {
		query = query.Where("rendition_id IN (SELECT id FROM renditions WHERE publication_id = ?)", input.PublicationID)
	}
	if search := strings.TrimSpace(input.Search); search != "" {
		matches, args := textsearch.Person(textsearch.CommentText, search, "author_name", "author_handle")
		query = query.Where(matches, args...)
	}
	if input.UnreadOnly {
		query = query.Where("read_at IS NULL")
	}
	if input.FollowUpOnly {
		query = query.Where("follow_up_at IS NOT NULL")
	}
	if input.Archived {
		query = query.Where("archived_at IS NOT NULL")
	} else {
		query = query.Where("archived_at IS NULL")
	}
	return query
}

func (s *Service) ListEngagementSyncStates(ctx context.Context, actor Actor, workspaceID string) ([]models.EngagementSyncState, error) {
	if err := s.authorize(ctx, workspaceID, actor, workspaceaccess.LevelRead); err != nil {
		return nil, err
	}
	// Nothing retries a disconnected account or a post that is no longer
	// collected, so a problem recorded there earlier can never clear.
	var states []models.EngagementSyncState
	err := s.db.NewSelect().Model(&states).
		Join("JOIN social_accounts AS account ON account.id = engagement_sync_state.social_account_id AND account.is_active").
		Join("JOIN renditions AS rendition ON rendition.id = engagement_sync_state.rendition_id").
		Join("JOIN publications AS publication ON publication.id = rendition.publication_id").
		Where("engagement_sync_state.workspace_id = ?", workspaceID).
		Where("?", externalapps.SeesAccount(actor, "engagement_sync_state.social_account_id")).
		Apply(collectedPosts(s.now())).
		Order("engagement_sync_state.platform ASC", "engagement_sync_state.social_account_id ASC").
		Scan(ctx)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return states, err
	}
	for i := range states {
		states[i].Feed = "comments"
	}
	var feeds []models.EngagementAccountSyncState
	if err := s.db.NewSelect().Model(&feeds).
		Join("JOIN social_accounts AS account ON account.id = engagement_account_sync_state.social_account_id AND account.is_active").
		Where("engagement_account_sync_state.workspace_id=?", workspaceID).
		Where("?", externalapps.SeesAccount(actor, "engagement_account_sync_state.social_account_id")).
		Order("engagement_account_sync_state.platform ASC", "engagement_account_sync_state.social_account_id ASC", "engagement_account_sync_state.feed ASC").Scan(ctx); err != nil {
		return nil, err
	}
	for _, feed := range feeds {
		states = append(states, models.EngagementSyncState{ID: "engagement:account:" + feed.SocialAccountID + ":" + feed.Feed, Feed: feed.Feed, WorkspaceID: feed.WorkspaceID, SocialAccountID: feed.SocialAccountID, Platform: feed.Platform, Status: feed.Status, ErrorCode: feed.ErrorCode, ErrorMessage: feed.ErrorMessage, LastAttemptedAt: feed.LastAttemptedAt, LastSuccessAt: feed.LastSuccessAt, NextSyncAt: feed.NextSyncAt})
	}
	var failingExternalPosts []models.ExternalPostEngagementSyncState
	if err := s.db.NewSelect().Model(&failingExternalPosts).
		Join("JOIN social_accounts AS account ON account.id = external_post_engagement_sync_state.social_account_id AND account.is_active").
		Join("JOIN account_external_comment_settings AS ecs ON ecs.social_account_id = external_post_engagement_sync_state.social_account_id AND ecs.enabled").
		Where("external_post_engagement_sync_state.workspace_id = ?", workspaceID).
		Where("?", externalapps.SeesAccount(actor, "external_post_engagement_sync_state.social_account_id")).
		Where("external_post_engagement_sync_state.status NOT IN ('ok', 'pending', 'disabled', 'unsupported')").
		Order("external_post_engagement_sync_state.platform ASC", "external_post_engagement_sync_state.social_account_id ASC", "external_post_engagement_sync_state.updated_at DESC", "external_post_engagement_sync_state.id ASC").
		Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	if len(failingExternalPosts) > 0 {
		states = mergeFailingExternalPostSyncStates(states, failingExternalPosts)
	}
	return states, nil
}

func mergeFailingExternalPostSyncStates(states []models.EngagementSyncState, failing []models.ExternalPostEngagementSyncState) []models.EngagementSyncState {
	worstByAccount := make(map[string]models.ExternalPostEngagementSyncState)
	accountOrder := make([]string, 0)
	for _, postState := range failing {
		current, exists := worstByAccount[postState.SocialAccountID]
		if !exists {
			worstByAccount[postState.SocialAccountID] = postState
			accountOrder = append(accountOrder, postState.SocialAccountID)
			continue
		}
		if externalSyncFailureRank(postState.Status) > externalSyncFailureRank(current.Status) {
			worstByAccount[postState.SocialAccountID] = postState
		}
	}
	extFeedIdx := make(map[string]int)
	for idx, st := range states {
		if st.Feed == platform.AccountActivityFeedExternalComments {
			extFeedIdx[st.SocialAccountID] = idx
		}
	}
	for _, accountID := range accountOrder {
		worst := worstByAccount[accountID]
		if idx, ok := extFeedIdx[accountID]; ok {
			if externalSyncFailureRank(worst.Status) > externalSyncFailureRank(states[idx].Status) {
				states[idx].Status = worst.Status
				states[idx].ErrorCode = worst.ErrorCode
				states[idx].ErrorMessage = worst.ErrorMessage
				states[idx].LastAttemptedAt = firstNonZeroTime(worst.LastAttemptedAt, states[idx].LastAttemptedAt)
				states[idx].NextSyncAt = worst.NextSyncAt
			}
			continue
		}
		states = append(states, models.EngagementSyncState{
			ID:              "engagement:account:" + worst.SocialAccountID + ":" + platform.AccountActivityFeedExternalComments,
			Feed:            platform.AccountActivityFeedExternalComments,
			WorkspaceID:     worst.WorkspaceID,
			SocialAccountID: worst.SocialAccountID,
			Platform:        worst.Platform,
			Status:          worst.Status,
			ErrorCode:       worst.ErrorCode,
			ErrorMessage:    worst.ErrorMessage,
			LastAttemptedAt: worst.LastAttemptedAt,
			LastSuccessAt:   worst.LastSuccessAt,
			NextSyncAt:      worst.NextSyncAt,
		})
	}
	return states
}

func externalSyncFailureRank(status string) int {
	switch status {
	case "permission_required":
		return 6
	case "budget_exhausted":
		return 5
	case "rate_limited":
		return 4
	case "failed":
		return 3
	case "temporarily_unavailable":
		return 2
	case "not_found":
		return 1
	case "", "ok", "pending", "disabled", "unsupported":
		return 0
	default:
		return 1
	}
}

// StateChange sets the Workspace-shared inbox state of items. Nil fields keep
// their value, so read, archive and follow-up change independently.
type StateChange struct {
	Read     *bool
	Archived *bool
	FollowUp *bool
}

func (s *Service) SetEngagementState(ctx context.Context, actor Actor, workspaceID string, ids []string, change StateChange) error {
	if err := s.authorize(ctx, workspaceID, actor, workspaceaccess.LevelEdit); err != nil {
		return err
	}
	if len(ids) == 0 {
		return nil
	}
	return s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockWorkspace(txCtx, tx, workspaceID); err != nil {
			return err
		}
		decision, err := workspaceaccess.NewAuthorizer(tx).Authorize(txCtx, workspaceID, actor, workspaceaccess.LevelEdit)
		if err != nil {
			return err
		}
		if !decision.Allowed {
			return ErrAccessDenied
		}
		query := tx.NewUpdate().Model((*models.EngagementItem)(nil)).
			Where("workspace_id = ? AND id IN (?)", workspaceID, bun.List(ids)).
			Where("?", externalapps.SeesAccount(actor, "engagement_item.social_account_id"))
		read, archived := change.Read, change.Archived
		if read != nil {
			if *read {
				query = query.Set("read_at = ?", s.now())
			} else {
				query = query.Set("read_at = NULL")
			}
		}
		if archived != nil {
			if *archived {
				query = query.Set("archived_at = ?", s.now())
			} else {
				query = query.Set("archived_at = NULL")
			}
		}
		if change.FollowUp != nil {
			if *change.FollowUp {
				query = query.Set("follow_up_at = COALESCE(follow_up_at, ?)", s.now())
			} else {
				query = query.Set("follow_up_at = NULL")
			}
		}
		var items []models.EngagementItem
		if err = query.Returning("id, deleted_at").Scan(txCtx, &items); err != nil {
			return err
		}
		return recordEngagementStateChanges(txCtx, tx, actor, workspaceID, items, read != nil && *read)
	})
}

func (s *Service) engagementToken(ctx context.Context, account models.SocialAccount) (string, error) {
	if account.PublishingConnectionID != "" {
		return "", nil
	}
	if s.tokenSource == nil {
		return "", errors.New("account token source unavailable")
	}
	return s.tokenSource.GetValidAccessToken(ctx, account.ID)
}

func (s *Service) adapter(ctx context.Context, account models.SocialAccount) platform.EngagementAdapter {
	return s.adapterWithDB(ctx, s.db, account)
}

func (s *Service) adapterWithDB(ctx context.Context, db bun.IDB, account models.SocialAccount) platform.EngagementAdapter {
	if account.PublishingConnectionID != "" {
		return s.ConnectionFeatures.For(account)
	}
	adapter, _ := s.Adapters.ForAccount(ctx, db, account).(platform.EngagementAdapter)
	return adapter
}

func engagementProviderKey(account models.SocialAccount) string {
	if account.PublishingConnectionID != "" {
		return account.PublishingBackend + ":" + account.Platform
	}
	return platform.AccountProviderKey(account.Platform, account.InstanceURL, account.CapabilityState)
}

func xBudgetWindow(now time.Time) (time.Time, time.Time) {
	now = now.UTC()
	start := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	return start, start.Add(24 * time.Hour)
}

func (s *Service) xReadAvailable(ctx context.Context, account models.SocialAccount, now time.Time) (bool, time.Time, error) {
	if s.xDailyReadBudget <= 0 {
		_, next := xBudgetWindow(now)
		return false, next, nil
	}
	var budget models.XEngagementReadBudget
	err := s.db.NewSelect().Model(&budget).Where("social_account_id = ?", account.ID).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return true, time.Time{}, nil
	}
	if err != nil {
		return false, time.Time{}, fmt.Errorf("load X engagement read budget: %w", err)
	}
	start, next := xBudgetWindow(now)
	if budget.BlockedUntil.After(now) {
		return false, budget.BlockedUntil, nil
	}
	if !budget.WindowStart.Equal(start) || budget.AttemptsUsed < s.xDailyReadBudget {
		return true, time.Time{}, nil
	}
	return false, next, nil
}

func (s *Service) reserveXReadAttempt(ctx context.Context, account models.SocialAccount, now time.Time) (bool, time.Time, error) {
	available, next, err := s.xReadAvailable(ctx, account, now)
	if err != nil || !available {
		return available, next, err
	}
	start, nextWindow := xBudgetWindow(now)
	result, err := s.db.ExecContext(ctx, `
INSERT INTO x_engagement_read_budgets (
  social_account_id, workspace_id, window_start, attempts_used,
  blocked_until, block_code, created_at, updated_at
) VALUES (?, ?, ?, 1, NULL, '', ?, ?)
ON CONFLICT (social_account_id) DO UPDATE SET
  workspace_id = excluded.workspace_id,
  window_start = excluded.window_start,
  attempts_used = CASE
    WHEN x_engagement_read_budgets.window_start = excluded.window_start
      THEN x_engagement_read_budgets.attempts_used + 1
    ELSE 1
  END,
  blocked_until = NULL,
  block_code = '',
  updated_at = excluded.updated_at
WHERE (x_engagement_read_budgets.blocked_until IS NULL OR x_engagement_read_budgets.blocked_until <= excluded.updated_at)
  AND (x_engagement_read_budgets.window_start <> excluded.window_start OR x_engagement_read_budgets.attempts_used < ?)
`, account.ID, account.WorkspaceID, start, now, now, s.xDailyReadBudget)
	if err != nil {
		return false, time.Time{}, fmt.Errorf("reserve X engagement read budget: %w", err)
	}
	rows, err := result.RowsAffected()
	if err != nil {
		return false, time.Time{}, fmt.Errorf("read X engagement budget reservation: %w", err)
	}
	if rows == 0 {
		available, next, loadErr := s.xReadAvailable(ctx, account, now)
		if loadErr != nil {
			return false, time.Time{}, loadErr
		}
		if available {
			next = nextWindow
		}
		return false, next, nil
	}
	return true, time.Time{}, nil
}

func (s *Service) blockXReadsForError(ctx context.Context, account models.SocialAccount, err error, fallback time.Duration) error {
	var providerErr *platform.HTTPError
	if !errors.As(err, &providerErr) || (providerErr.StatusCode != 429 && providerErr.StatusCode != 402) {
		return nil
	}
	delay := providerErr.RetryAfter
	if delay <= 0 {
		delay = fallback
	}
	if delay <= 0 {
		delay = time.Hour
	}
	now := s.now()
	blockedUntil := now.Add(delay)
	code := textutil.FirstNonEmpty(providerErr.Code, "rate_limited")
	result, updateErr := s.db.NewUpdate().Model((*models.XEngagementReadBudget)(nil)).
		Set("blocked_until = ?", blockedUntil).
		Set("block_code = ?", code).
		Set("updated_at = ?", now).
		Where("social_account_id = ?", account.ID).
		Where("blocked_until IS NULL OR blocked_until < ?", blockedUntil).
		Exec(ctx)
	if updateErr != nil {
		return fmt.Errorf("store X engagement provider backoff: %w", updateErr)
	}
	rows, rowsErr := result.RowsAffected()
	if rowsErr != nil {
		return fmt.Errorf("read X engagement provider backoff result: %w", rowsErr)
	}
	if rows > 0 {
		return nil
	}
	start, _ := xBudgetWindow(now)
	_, insertErr := s.db.NewInsert().Model(&models.XEngagementReadBudget{
		SocialAccountID: account.ID, WorkspaceID: account.WorkspaceID, WindowStart: start,
		AttemptsUsed: 1, BlockedUntil: blockedUntil, BlockCode: code, CreatedAt: now, UpdatedAt: now,
	}).On("CONFLICT (social_account_id) DO NOTHING").Exec(ctx)
	if insertErr != nil {
		return fmt.Errorf("create X engagement provider backoff: %w", insertErr)
	}
	return nil
}

func xProviderBackoffActive(status, errorCode string, nextSyncAt, now time.Time) bool {
	return nextSyncAt.After(now) && (status == "rate_limited" || errorCode == "credits_depleted")
}

func (s *Service) recordXDeferredState(
	ctx context.Context,
	renditionID string,
	account models.SocialAccount,
	code, message string,
	next time.Time,
) error {
	now := s.now()
	old := s.loadState(ctx, renditionID)
	state := &models.EngagementSyncState{
		ID: syncStateID(renditionID), WorkspaceID: account.WorkspaceID, RenditionID: renditionID,
		SocialAccountID: account.ID, Platform: account.Platform, Status: "budget_exhausted",
		ErrorCode: code, ErrorMessage: message, NextSyncAt: next,
		CreatedAt: now, UpdatedAt: now,
	}
	if old != nil {
		state.Cursor = old.Cursor
		state.BackfillComplete = old.BackfillComplete
		state.LastAttemptedAt = old.LastAttemptedAt
		state.LastSuccessAt = old.LastSuccessAt
		state.EmptyStreak = old.EmptyStreak
		state.CreatedAt = old.CreatedAt
	}
	_, err := s.db.NewInsert().Model(state).
		On("CONFLICT (id) DO UPDATE").
		Set("status = EXCLUDED.status").
		Set("error_code = EXCLUDED.error_code").
		Set("error_message = EXCLUDED.error_message").
		Set("next_sync_at = EXCLUDED.next_sync_at").
		Set("updated_at = EXCLUDED.updated_at").
		Exec(ctx)
	return err
}

func (s *Service) loadState(ctx context.Context, renditionID string) *models.EngagementSyncState {
	var state models.EngagementSyncState
	err := s.db.NewSelect().Model(&state).Where("id = ?", syncStateID(renditionID)).Scan(ctx)
	if err != nil {
		return nil
	}
	return &state
}

type readFailureOptions struct {
	backfillComplete bool
}

// Provider outcomes are scheduled through sync state, not the queue's retry
// policy. Log the persisted failure separately from successful job handling.
func (s *Service) recordReadFailure(ctx context.Context, renditionID string, account models.SocialAccount, readErr error, options readFailureOptions) error {
	status, code, message, cadence := classifyEngagementReadError(readErr)
	if account.Platform == "x" && account.PublishingConnectionID == "" {
		if err := s.blockXReadsForError(ctx, account, readErr, cadence); err != nil {
			return err
		}
	}
	if err := s.recordState(ctx, renditionID, account, status, code, message, options.backfillComplete, cadence, 0); err != nil {
		return err
	}
	log.Printf("[Engagement] collection failed rendition=%s account=%s platform=%s status=%s code=%s retry_in=%s %s", renditionID, account.ID, account.Platform, status, code, cadence, platform.ProviderErrorDiagnostic(readErr))
	return nil
}

func (s *Service) recordState(ctx context.Context, renditionID string, account models.SocialAccount, status, code, message string, backfillComplete bool, cadence time.Duration, emptyStreak int) error {
	return s.recordStates(ctx, []string{renditionID}, account, status, code, message, backfillComplete, cadence, emptyStreak)
}

// recordStates stores one outcome for posts of the same account. The cursor
// and the last success of an earlier collection stay as they were.
func (s *Service) recordStates(ctx context.Context, renditionIDs []string, account models.SocialAccount, status, code, message string, backfillComplete bool, cadence time.Duration, emptyStreak int) error {
	now := s.now()
	var next, succeeded time.Time
	if cadence > 0 {
		next = now.Add(cadence)
	}
	if status == "ok" {
		succeeded = now
	}
	for chunk := range slices.Chunk(renditionIDs, 500) {
		states := make([]models.EngagementSyncState, 0, len(chunk))
		for _, renditionID := range chunk {
			states = append(states, models.EngagementSyncState{
				ID: syncStateID(renditionID), WorkspaceID: account.WorkspaceID, RenditionID: renditionID,
				SocialAccountID: account.ID, Platform: account.Platform, Status: status,
				ErrorCode: code, ErrorMessage: message, BackfillComplete: backfillComplete, LastAttemptedAt: now, LastSuccessAt: succeeded,
				NextSyncAt: next, EmptyStreak: emptyStreak, CreatedAt: now, UpdatedAt: now,
			})
		}
		query := s.db.NewInsert().Model(&states).
			On("CONFLICT (id) DO UPDATE").
			Set("status = EXCLUDED.status").
			Set("error_code = EXCLUDED.error_code").
			Set("error_message = EXCLUDED.error_message").
			Set("backfill_complete = EXCLUDED.backfill_complete").
			Set("last_attempted_at = EXCLUDED.last_attempted_at").
			Set("next_sync_at = EXCLUDED.next_sync_at").
			Set("empty_streak = EXCLUDED.empty_streak").
			Set("updated_at = EXCLUDED.updated_at")
		if status == "ok" {
			query = query.Set("last_success_at = EXCLUDED.last_success_at")
		}
		if _, err := query.Exec(ctx); err != nil {
			return err
		}
	}
	return nil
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
		_, inserted, err = jobregistry.Enqueue(txCtx, tx, jobregistry.Spec{
			Type: jobType, Payload: payload, RunAt: runAt,
			Identity: jobregistry.Identity{ScopeID: workspaceID}, Coalesce: true,
		})
		if err != nil {
			return err
		}
		if workspaceID != "" {
			_, err = tx.NewUpdate().Model((*models.Job)(nil)).Set("scope_id=?", workspaceID).
				Where("type=? AND payload=? AND scope_id='' AND status IN ('pending','processing')", jobType, payload).Exec(txCtx)
		}
		return err
	})
	return inserted, err
}

func syncStateID(renditionID string) string {
	return "engagement:rendition:" + renditionID
}

func firstNonZeroTime(values ...time.Time) time.Time {
	for _, value := range values {
		if !value.IsZero() {
			return value
		}
	}
	return time.Time{}
}

func engagementCadence(account models.SocialAccount, publishedAt, now time.Time, empty bool) time.Duration {
	age := now.Sub(publishedAt)
	switch {
	case publishedAt.IsZero() || age > 30*24*time.Hour:
		if empty {
			return 7 * 24 * time.Hour
		}
		return 24 * time.Hour
	case age < 24*time.Hour:
		if account.PublishingConnectionID != "" {
			return 10 * time.Minute
		}
		return 5 * time.Minute
	case age < 7*24*time.Hour:
		return 30 * time.Minute
	default:
		return 6 * time.Hour
	}
}

func xEngagementCadence(publishedAt, now time.Time, quiet bool) time.Duration {
	age := now.Sub(publishedAt)
	switch {
	case publishedAt.IsZero() || age > 30*24*time.Hour:
		if quiet {
			return 7 * 24 * time.Hour
		}
		return 24 * time.Hour
	case age < 24*time.Hour:
		return 30 * time.Minute
	case age < 7*24*time.Hour:
		return 4 * time.Hour
	default:
		return 24 * time.Hour
	}
}

func boolToInt(value bool) int {
	if value {
		return 1
	}
	return 0
}

func classifyEngagementReadError(err error) (status, code, message string, cadence time.Duration) {
	var providerErr *platform.HTTPError
	if errors.As(err, &providerErr) {
		switch {
		case providerErr.StatusCode == 403 && providerErr.Code == "platform_api_error":
			// Zernio relays a refusal of this one post, such as a private video.
			// Signing in again would not change it.
			return "failed", providerErr.Code, "The network does not allow reading replies to this post.", 24 * time.Hour
		case providerErr.StatusCode == 401 || providerErr.StatusCode == 403:
			return "permission_required", textutil.FirstNonEmpty(providerErr.Code, "authentication"), "Reconnect this account to resume engagement collection.", 24 * time.Hour
		case providerErr.StatusCode == 404:
			return "not_found", textutil.FirstNonEmpty(providerErr.Code, "not_found"), "The provider no longer exposes this post or its replies.", 7 * 24 * time.Hour
		case providerErr.StatusCode == 402:
			retryAfter := providerErr.RetryAfter
			if retryAfter <= 0 {
				retryAfter = 24 * time.Hour
			}
			return "rate_limited", textutil.FirstNonEmpty(providerErr.Code, "credits_depleted"), "X API read credits are depleted. OpenPost will wait before collecting replies again.", retryAfter
		case providerErr.StatusCode == 429:
			retryAfter := providerErr.RetryAfter
			if retryAfter <= 0 {
				retryAfter = time.Hour
			}
			return "rate_limited", textutil.FirstNonEmpty(providerErr.Code, "rate_limited"), "The provider asked OpenPost to wait before collecting replies again.", retryAfter
		case providerErr.StatusCode >= 500:
			return "temporarily_unavailable", textutil.FirstNonEmpty(providerErr.Code, "provider_server"), "The provider is temporarily unavailable. OpenPost will try again.", time.Hour
		default:
			return "failed", textutil.FirstNonEmpty(providerErr.Code, "provider_error"), "OpenPost could not collect engagement from this provider.", time.Hour
		}
	}
	return "temporarily_unavailable", "network", "OpenPost could not reach the provider. It will try again.", time.Hour
}

func sanitizeCommentAttachments(input []platform.CommentAttachment) (string, []models.EngagementAttachment) {
	attachments := make([]models.EngagementAttachment, 0, min(len(input), 8))
	for _, attachment := range input {
		urlValue := safeExternalURL(attachment.URL)
		thumbnail := safeExternalURL(attachment.Thumbnail)
		if urlValue == "" && thumbnail == "" {
			continue
		}
		attachments = append(attachments, models.EngagementAttachment{
			Type:      boundedText(attachment.Type, 32),
			URL:       urlValue,
			Name:      boundedText(attachment.Name, 200),
			MimeType:  boundedText(attachment.MimeType, 100),
			Thumbnail: thumbnail,
			AltText:   boundedText(attachment.AltText, 500),
		})
		if len(attachments) == 8 {
			break
		}
	}
	encoded, _ := json.Marshal(attachments)
	return string(encoded), attachments
}

func safeExternalURL[T ~string](value T) weblink.Link {
	parsed, err := url.Parse(strings.TrimSpace(string(value)))
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" {
		return ""
	}
	parsed.Fragment = ""
	return weblink.Clean(boundedText(parsed.String(), 2048))
}

func boundedText(value string, limit int) string {
	return textutil.TruncateRunes(value, limit)
}

func (s *Service) saveEngagementItem(ctx context.Context, tx bun.Tx, item models.EngagementItem) error {
	_, err := s.saveEngagementItemWithOptions(ctx, tx, &item, false, false, item.UpdatedAt)
	return err
}

func (s *Service) saveEngagementItemWithOptions(ctx context.Context, tx bun.Tx, item *models.EngagementItem, markBackfilled, suppressTriage bool, now time.Time) (bool, error) {
	var inserted bool
	err := tx.NewInsert().Model(item).
		On("CONFLICT (social_account_id, remote_id) DO UPDATE").
		Set("parent_remote_id = EXCLUDED.parent_remote_id").
		Set("rendition_id = COALESCE(EXCLUDED.rendition_id, engagement_item.rendition_id)").
		Set("native_remote_id = EXCLUDED.native_remote_id").
		Set("kind = EXCLUDED.kind").
		Set("subject_json = CASE WHEN NULLIF(NULLIF(EXCLUDED.subject_json::text, ''), '{}') IS NOT NULL THEN EXCLUDED.subject_json ELSE engagement_item.subject_json END").
		Set("review_reply_check_at = EXCLUDED.review_reply_check_at").
		Set("conversation_remote_id = COALESCE(NULLIF(EXCLUDED.conversation_remote_id, ''), engagement_item.conversation_remote_id)").
		Set("author_remote_id = EXCLUDED.author_remote_id").
		Set("author_name = EXCLUDED.author_name").
		Set("author_handle = EXCLUDED.author_handle").
		Set("author_avatar_url = EXCLUDED.author_avatar_url").
		Set("body = EXCLUDED.body").
		Set("attachments_json = EXCLUDED.attachments_json").
		Set("is_ours = EXCLUDED.is_ours").
		Set("can_reply = EXCLUDED.can_reply").
		Set("can_hide = EXCLUDED.can_hide").
		Set("can_delete = EXCLUDED.can_delete").
		Set("can_like = EXCLUDED.can_like").
		Set("can_unlike = EXCLUDED.can_unlike").
		Set("liked = EXCLUDED.liked").
		Set("hidden = EXCLUDED.hidden").
		Set("edited_at = EXCLUDED.edited_at").
		Set("deleted_at = EXCLUDED.deleted_at").
		Set("remote_created_at = EXCLUDED.remote_created_at").
		Set("last_seen_at = EXCLUDED.last_seen_at").
		Set("updated_at = EXCLUDED.updated_at").
		Returning("id, created_at, (xmax = 0)").
		Scan(ctx, &item.ID, &item.CreatedAt, &inserted)
	if err != nil {
		return false, err
	}
	if markBackfilled && inserted {
		if _, err := tx.NewRaw(
			"INSERT INTO engagement_item_backfills (engagement_item_id, workspace_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
			item.ID, item.WorkspaceID, firstNonZeroTime(now, s.now()),
		).Exec(ctx); err != nil {
			return false, err
		}
	}
	if !suppressTriage && !markBackfilled {
		// Isolate optional triage enqueue inside a savepoint so a triage-only
		// failure never rolls back Inbox comment persistence or notifications.
		if _, spErr := tx.ExecContext(ctx, "SAVEPOINT comment_triage"); spErr == nil {
			if triageErr := s.enqueueCommentTriage(ctx, tx, *item); triageErr != nil {
				log.Printf("engagement: skip comment triage enqueue for %s: %v", item.ID, triageErr)
				_, _ = tx.ExecContext(ctx, "ROLLBACK TO SAVEPOINT comment_triage")
			}
			_, _ = tx.ExecContext(ctx, "RELEASE SAVEPOINT comment_triage")
		}
	}
	return inserted, appendEngagementChange(ctx, tx, *item)
}

func (s *Service) beginEngagementWrite(control *providerwrite.Control, item *models.EngagementItem, input engagementActionJob, account models.SocialAccount, authority *activityAuthority) error {
	return control.BeginGuarded(platform.PublishResult{ProviderState: "engagement_" + input.Action, RetrySafety: platform.PublishRetryNever}, func(txCtx context.Context, tx bun.Tx) error {
		if input.AutomationID == "" {
			return nil
		}
		if err := organizationguard.LockWorkspace(txCtx, tx, item.WorkspaceID); err != nil {
			return err
		}
		var latest models.EngagementItem
		if err := tx.NewSelect().Model(&latest).Where("id = ?", item.ID).Scan(txCtx); err != nil {
			return err
		}
		if authority != nil {
			current, err := s.loadActivityAuthority(txCtx, tx, account.ID)
			if err != nil {
				return err
			}
			if current.Account.OAuthGrantID != authority.Account.OAuthGrantID || !current.GrantConsentedAt.Equal(authority.GrantConsentedAt) || !current.FeatureDecidedAt.Equal(authority.FeatureDecidedAt) || current.Account.GrantedScopes != authority.Account.GrantedScopes {
				return errActivityChanged
			}
		}
		return s.checkAutomationWrite(txCtx, tx, latest, input)
	})
}

func validatePrivateCommentAction(item models.EngagementItem, message string) (string, error) {
	if item.Platform != "instagram" || !item.CanReply || message == "" || len(message) > 1000 {
		return "", errors.New("private replies require an Instagram comment and up to 1000 bytes of text")
	}
	return message, nil
}

func sendPrivateCommentReply(ctx context.Context, commenter platform.CommentAdapter, token string, account models.SocialAccount, item *models.EngagementItem, input engagementActionJob) (platform.PublishResult, error) {
	adapter, ok := commenter.(platform.PrivateCommentReplyAdapter)
	if !ok {
		return platform.PublishResult{}, fmt.Errorf("this network does not support private replies to comments")
	}
	id, err := adapter.ReplyPrivatelyToComment(ctx, token, account.AccountID, item.RemoteID, input.Message)
	if err != nil {
		return platform.PublishResult{}, err
	}
	return platform.AcceptedPublishResult(id), nil
}

func (s *Service) loadAutomationSummaries(ctx context.Context, items []models.EngagementItem) (map[string]AutomationReply, error) {
	var automatic []AutomationReply
	itemIDs := make([]string, 0, len(items))
	for _, item := range items {
		itemIDs = append(itemIDs, item.ID)
	}
	if len(itemIDs) > 0 {
		if err := s.db.NewSelect().Model(&automatic).Column("item_id", "state", "run_id", "created_at").Where("item_id IN (?)", bun.List(itemIDs)).Order("created_at ASC").Scan(ctx); err != nil {
			return nil, err
		}
	}
	autoByItem := map[string]AutomationReply{}
	for _, reply := range automatic {
		autoByItem[reply.ItemID] = reply
	}
	return autoByItem, nil
}

func requiresActivityAuthority(item models.EngagementItem, input engagementActionJob) bool {
	return item.Kind == "mention" || input.AutomationID != ""
}

func validateCommentReplyAction(item models.EngagementItem, action, message string) (string, error) {
	if action == "private_reply" {
		return validatePrivateCommentAction(item, message)
	}
	if !item.CanReply {
		return "", fmt.Errorf("this can't be answered from OpenPost. Reply on the network instead")
	}
	if message == "" {
		return "", fmt.Errorf("reply message is required")
	}
	return message, nil
}

func sendCommentReply(ctx context.Context, commenter platform.CommentAdapter, token string, account models.SocialAccount, item *models.EngagementItem, input engagementActionJob) (platform.PublishResult, error) {
	if input.Action == "private_reply" {
		return sendPrivateCommentReply(ctx, commenter, token, account, item, input)
	}

	if strings.TrimSpace(input.Message) == "" {
		return platform.PublishResult{}, fmt.Errorf("reply message is required")
	}
	var externalID string
	var err error
	if activity, ok := commenter.(platform.AccountActivityReplyAdapter); ok && item.Kind == "mention" && item.Subject != nil {
		externalID, err = activity.ReplyToAccountActivity(ctx, token, account.AccountID, item.RemoteID, *item.Subject, input.Message)
	} else {
		externalID, err = commenter.ReplyToComment(ctx, token, account.AccountID, item.RemoteID, input.Message)
	}
	if err != nil {
		return platform.PublishResult{}, err
	}
	return platform.AcceptedPublishResult(externalID), nil
}
