package messaging

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

const (
	JobTypeSweep        = jobregistry.TypeMessagingSweep
	JobTypeMessagesSync = jobregistry.TypeMessagesSync
	JobTypeMessageSend  = jobregistry.TypeMessageSend
	sweepInterval       = 5 * time.Minute
)

var (
	ErrOperationConflict = errors.New("this message was already sent. Reload the conversation to see it")
	ErrMessagingOff      = errors.New("messages are off for this account. Turn them on in the account's settings")
	ErrAccessDenied      = errors.New("workspace access denied")
	ErrNotFound          = errors.New("messaging resource not found")
)

type Actor = workspaceaccess.ActorFacts

type TokenSource interface {
	GetValidAccessToken(ctx context.Context, accountID string) (string, error)
}

type Provider interface {
	platform.MessagingAdapter
}

type FeatureGate interface {
	IsEffectiveEnabled(ctx context.Context, accountID, feature string) (bool, error)
}

type Service struct {
	ConnectionFeatures    platform.FeatureResolver
	messagingTokens       SupplementalMessagingTokens
	messagingNotConnected error
	db                    *bun.DB
	tokens                TokenSource
	notifications         *notifications.Service
	states                stateRepository
	Adapters              *platform.Registry
	receiptDrainer        func(context.Context) error
	now                   func() time.Time
	featureGate           FeatureGate
}

func NewService(db *bun.DB, tokens TokenSource, notificationService *notifications.Service) *Service {
	return &Service{
		db: db, tokens: tokens, notifications: notificationService,
		states: newStateRepository(db),
		now:    func() time.Time { return time.Now().UTC() },
	}
}

func (s *Service) SetFeatureGate(g FeatureGate) {
	s.featureGate = g
}

func (s *Service) isMessagingEnabled(ctx context.Context, accountID string) bool {
	if s.featureGate == nil {
		return false
	}
	enabled, err := s.featureGate.IsEffectiveEnabled(ctx, accountID, "messaging")
	if err != nil {
		return false
	}
	return enabled
}

func (s *Service) provider(ctx context.Context, account models.SocialAccount) Provider {
	return s.providerWithDB(ctx, s.db, account)
}

func (s *Service) providerWithDB(ctx context.Context, db bun.IDB, account models.SocialAccount) Provider {
	if account.PublishingConnectionID != "" {
		return s.ConnectionFeatures.For(account)
	}
	adapter, _ := s.Adapters.ForAccount(ctx, db, account).(Provider)
	return adapter
}

func (s *Service) authorize(ctx context.Context, workspaceID string, actor Actor, level workspaceaccess.Level) error {
	_, err := s.workspaceDecision(ctx, workspaceID, actor, level)
	return err
}

func (s *Service) workspaceDecision(ctx context.Context, workspaceID string, actor Actor, level workspaceaccess.Level) (workspaceaccess.Decision, error) {
	decision, err := workspaceaccess.NewAuthorizer(s.db).Authorize(ctx, workspaceID, actor, level)
	if err != nil {
		return decision, err
	}
	if !decision.Allowed {
		return decision, ErrAccessDenied
	}
	return decision, nil
}

func (s *Service) ScheduleSweep(ctx context.Context, runAt time.Time) error {
	payload, _ := json.Marshal(map[string]string{"scheduled_for": runAt.UTC().Truncate(time.Minute).Format(time.RFC3339)})
	_, err := s.enqueue(ctx, "", JobTypeSweep, string(payload), runAt)
	return err
}

func (s *Service) HandleJob(ctx context.Context, jobType, payload string) error {
	var input subjectJob
	switch jobType {
	case JobTypeSweep:
		return s.handleSweep(ctx)
	case JobTypeMessagesSync, JobTypeMessageSend:
		if err := json.Unmarshal([]byte(payload), &input); err != nil {
			return fmt.Errorf("decode messaging job: %w", err)
		}
		if jobType == JobTypeMessagesSync && strings.HasPrefix(input.ID, "provider-receipts:") {
			if s.receiptDrainer == nil {
				return errors.New("inbox receipt processor is unavailable")
			}
			return s.receiptDrainer(ctx)
		}
		if jobType == JobTypeMessagesSync {
			if input.ConversationID != "" {
				return s.syncHistory(ctx, input)
			}
			return s.syncMessages(ctx, input.ID)
		}
		return s.sendMessage(ctx, input)
	default:
		return fmt.Errorf("unsupported messaging job type %q", jobType)
	}
}

type subjectJob struct {
	Authority      *workspaceaccess.StoredAuthority `json:"authority,omitempty"`
	ID             string                           `json:"id"`
	ConversationID string                           `json:"conversation_id,omitempty"`
}

func (job subjectJob) authorize(ctx context.Context, db bun.IDB, account models.SocialAccount, level workspaceaccess.Level) error {
	// Pre-upgrade jobs and scheduled collection have only an account receipt.
	if job.Authority == nil {
		return nil
	}
	allowed, err := externalapps.AuthorizeAccountJob(ctx, db, *job.Authority, job.Authority.UserID, account.WorkspaceID, account.ID, level)
	if err != nil {
		return err
	}
	if !allowed {
		return ErrAccessDenied
	}
	return nil
}

func (s *Service) handleSweep(ctx context.Context) error {
	// Schedule the next sweep first so a failing drain or workspace cannot stop collection.
	if err := s.ScheduleSweep(ctx, s.now().Add(sweepInterval)); err != nil {
		return err
	}
	var sweepErr error
	if s.receiptDrainer != nil {
		if err := s.receiptDrainer(ctx); err != nil {
			sweepErr = errors.Join(sweepErr, err)
		}
	}
	var workspaces []string
	if err := s.db.NewSelect().Model((*models.SocialAccount)(nil)).
		ColumnExpr("DISTINCT workspace_id").Where("is_active = ?", true).Scan(ctx, &workspaces); err != nil {
		return errors.Join(sweepErr, err)
	}
	for _, workspaceID := range workspaces {
		// Nobody asked for the sweep: it is the workspace's own work.
		if _, err := s.refreshWorkspace(ctx, workspaceaccess.RecordAuthor("", workspaceID).WorkActor(), workspaceID, false); err != nil {
			sweepErr = errors.Join(sweepErr, err)
		}
	}
	return sweepErr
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
		Where("scope_id=? AND type=? AND status IN ('pending','processing')", workspaceID, JobTypeMessagesSync).
		Where("?", externalapps.SeesJob(actor, "job")).
		Order("created_at", "id").Scan(ctx, &ids)
	return ids, err
}

func (s *Service) refreshWorkspace(ctx context.Context, actor Actor, workspaceID string, force bool) (int, error) {
	var accounts []models.SocialAccount
	if err := s.db.NewSelect().Model(&accounts).Where("workspace_id = ? AND is_active = ?", workspaceID, true).
		Where("?", externalapps.SeesAccount(actor, "social_account.id")).Scan(ctx); err != nil {
		return 0, err
	}
	now := s.now()
	queued := 0
	var refreshErr error
	for _, account := range accounts {
		if !s.isMessagingEnabled(ctx, account.ID) {
			_ = s.states.record(ctx, syncStateUpdate{
				account: account, status: syncStateDisabled,
				failure:     syncStateFailure{code: "opt_in_required", message: "Enable messaging for this account to collect messages."},
				attemptedAt: now,
			})
			continue
		}
		provider := s.provider(ctx, account)
		if provider == nil || !provider.MessagingSupport().Enabled {
			continue
		}
		support := provider.MessagingSupport()
		if missing := platform.MissingAnalyticsScopes(account.GrantedScopes, support.RequiredScopes); len(missing) > 0 {
			_ = s.states.record(ctx, syncStateUpdate{
				account: account, status: syncStatePermissionRequired,
				failure: syncStateFailure{code: "missing_scope", message: "Reconnect this account and grant messaging access."},
				cadence: 24 * time.Hour, attemptedAt: now,
			})
			continue
		}
		if !force && !s.states.due(ctx, account.ID, now) {
			continue
		}
		payload, _ := json.Marshal(subjectJob{ID: account.ID})
		inserted, err := s.enqueue(ctx, workspaceID, JobTypeMessagesSync, string(payload), now)
		if err != nil {
			refreshErr = errors.Join(refreshErr, err)
			continue
		}
		if inserted {
			queued++
		}
	}
	return queued, refreshErr
}

func (s *Service) enqueue(ctx context.Context, workspaceID, jobType, payload string, runAt time.Time) (bool, error) {
	_, created, err := jobregistry.Enqueue(ctx, s.db, jobregistry.Spec{
		Type: jobType, Payload: payload, RunAt: runAt,
		Identity: jobregistry.Identity{ScopeID: workspaceID}, Coalesce: true,
	})
	if err != nil {
		return false, err
	}
	if workspaceID != "" {
		_, err = s.db.NewUpdate().Model((*models.Job)(nil)).Set("scope_id=?", workspaceID).
			Where("type=? AND payload=? AND scope_id='' AND status IN ('pending','processing')", jobType, payload).Exec(ctx)
	}
	return created, err
}

func providerKey(account models.SocialAccount) string {
	if account.PublishingConnectionID != "" {
		return account.PublishingBackend + ":" + account.Platform
	}
	key := strings.ToLower(strings.TrimSpace(account.Platform))
	return platform.AccountProviderKey(key, account.InstanceURL, account.CapabilityState)
}

func (s *Service) SetReceiptDrainer(drain func(context.Context) error) { s.receiptDrainer = drain }
func (s *Service) ScheduleReceiptDrain(ctx context.Context) error {
	payload, _ := json.Marshal(subjectJob{ID: "provider-receipts:pending"})
	_, err := s.enqueue(ctx, "", JobTypeMessagesSync, string(payload), s.now())
	return err
}

func (s *Service) isMessagingEnabledWithDB(ctx context.Context, db bun.IDB, accountID string) bool {
	if scoped, ok := s.featureGate.(interface {
		IsEffectiveEnabledWithDB(context.Context, bun.IDB, string, string) (bool, error)
	}); ok {
		enabled, err := scoped.IsEffectiveEnabledWithDB(ctx, db, accountID, "messaging")
		return err == nil && enabled
	}
	return s.isMessagingEnabled(ctx, accountID)
}
