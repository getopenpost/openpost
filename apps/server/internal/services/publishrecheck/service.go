// Package publishrecheck corrects old Instagram records. Releases before the
// write-outcome rules stored some posts as definitely refused although Meta had
// published them behind a rate-limit answer. Each such record is looked up once
// and, when the post is live, settled as published.
//
// The records are not handed back to the delivery job. Its reconciliation gives
// up 24 hours after the send, which would rewrite records nobody can confirm,
// and a worker of an older release, still running during a deploy, could publish
// the container again. Nothing here can write to Instagram.
package publishrecheck

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"sync"
	"time"

	"github.com/openpost/backend/internal/deliveryfailure"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/uptrace/bun"
)

const (
	// maxAge bounds how old a send may be. Meta's media list takes a time
	// window, so the lookup itself reaches further back, and checkpoints with
	// a write time exist only since December 2026. What limits it is "once":
	// the finished job is the receipt of a check, and completed jobs are kept
	// for 30 days. A record leaves this window before its receipt is pruned.
	maxAge = jobregistry.CompletedJobRetention - 48*time.Hour

	// startDelay lets a rolling deploy finish first. An older general worker
	// claims kinds it does not know and fails them.
	startDelay = time.Hour
	// accountSpacing and recordSpacing keep the two or three reads per record
	// far below the limits Meta counts per app and per account.
	accountSpacing = time.Minute
	recordSpacing  = time.Minute
	// limitPause is the shortest wait after Meta reports a rate limit.
	limitPause = time.Hour
)

type TokenSource interface {
	GetValidAccessToken(ctx context.Context, accountID string) (string, error)
}

type Service struct {
	db            *bun.DB
	tokens        TokenSource
	notifications *notifications.Service
	now           func() time.Time
	providersMu   sync.RWMutex
	providers     map[string]platform.PublishRechecker
}

func NewService(db *bun.DB, tokens TokenSource, notificationService *notifications.Service) *Service {
	return &Service{
		db: db, tokens: tokens, notifications: notificationService,
		now: func() time.Time { return time.Now().UTC() }, providers: make(map[string]platform.PublishRechecker),
	}
}

// SetProvider keeps the adapters that can look up an old publish.
func (s *Service) SetProvider(name string, adapter platform.Adapter) {
	rechecker, ok := adapter.(platform.PublishRechecker)
	if !ok {
		return
	}
	s.providersMu.Lock()
	defer s.providersMu.Unlock()
	s.providers[name] = rechecker
}

// payload is the position of one account's chain. Each job checks one record
// and creates the next job, so a rate limit holds the whole account back.
type payload struct {
	WorkspaceID     string    `json:"workspace_id"`
	SocialAccountID string    `json:"social_account_id"`
	AfterCreatedAt  time.Time `json:"after_created_at"`
	AfterAttemptID  string    `json:"after_attempt_id"`
	Live            int       `json:"live"`
	Untouched       int       `json:"untouched"`
	Skipped         int       `json:"skipped"`
}

// Schedule starts one chain for each active account that still holds records to
// check. It runs at every start. The fixed job ID makes a repeated call, or one
// from another worker process, do nothing.
func (s *Service) Schedule(ctx context.Context) error {
	var accounts []struct {
		WorkspaceID     string `bun:"workspace_id"`
		SocialAccountID string `bun:"social_account_id"`
	}
	if err := s.candidates(s.db).ColumnExpr("DISTINCT attempt.workspace_id, attempt.social_account_id").
		Order("attempt.social_account_id").Scan(ctx, &accounts); err != nil {
		return fmt.Errorf("find Instagram posts to check again: %w", err)
	}
	start := s.now().Add(startDelay)
	for index, account := range accounts {
		first := payload{WorkspaceID: account.WorkspaceID, SocialAccountID: account.SocialAccountID}
		if err := s.enqueue(ctx, "account:"+account.SocialAccountID, first, start.Add(time.Duration(index)*accountSpacing)); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) enqueue(ctx context.Context, step string, next payload, runAt time.Time) error {
	encoded, err := json.Marshal(next)
	if err != nil {
		return err
	}
	_, _, err = jobregistry.Enqueue(ctx, s.db, jobregistry.Spec{
		Type: jobregistry.TypeInstagramRecheck, Payload: string(encoded), RunAt: runAt,
		ID:       jobregistry.TypeInstagramRecheck + ":" + step,
		Identity: jobregistry.Identity{ScopeID: next.SocialAccountID, DedupeKey: step}, Coalesce: true,
	})
	return err
}

// HandleJob checks the account's next record and schedules the one after it.
func (s *Service) HandleJob(ctx context.Context, jobPayload string) error {
	var position payload
	if err := json.Unmarshal([]byte(jobPayload), &position); err != nil {
		return fmt.Errorf("decode Instagram recheck payload: %w", err)
	}
	if position.WorkspaceID == "" || position.SocialAccountID == "" {
		return errors.New("workspace_id and social_account_id are required for an Instagram recheck")
	}
	var attempt models.ProviderWriteAttempt
	err := s.candidates(s.db).ColumnExpr("attempt.*").
		Where("attempt.workspace_id = ? AND attempt.social_account_id = ?", position.WorkspaceID, position.SocialAccountID).
		Where("(attempt.created_at, attempt.id) > (?, ?)", position.AfterCreatedAt, position.AfterAttemptID).
		Order("attempt.created_at", "attempt.id").Limit(1).Scan(ctx, &attempt)
	if errors.Is(err, sql.ErrNoRows) {
		log.Printf("[PublishRecheck] Instagram account finished: live=%d untouched=%d skipped=%d", position.Live, position.Untouched, position.Skipped)
		return nil
	}
	if err != nil {
		return fmt.Errorf("load Instagram post to check again: %w", err)
	}
	corrected, err := s.recheck(ctx, &attempt)
	switch {
	case err != nil:
		if wait := comeBack(ctx, err); wait != nil {
			return wait
		}
		position.Skipped++
	case corrected:
		position.Live++
	default:
		position.Untouched++
	}
	position.AfterCreatedAt, position.AfterAttemptID = attempt.CreatedAt, attempt.ID
	return s.enqueue(ctx, "after:"+attempt.ID, position, s.now().Add(recordSpacing))
}

// comeBack returns what the job reports when the same record is worth another
// look, or nil when the chain should move on without it.
func comeBack(ctx context.Context, err error) error {
	var answer *platform.HTTPError
	if errors.As(err, &answer) && answer.StatusCode == http.StatusTooManyRequests {
		// A pending outcome waits without using up attempts.
		return &providerwrite.OutcomeError{
			Kind: string(platform.PublishSubmissionPending), RetryAfter: max(answer.RetryAfter, limitPause), Err: err,
		}
	}
	if ctx.Err() != nil || errors.Is(err, providerwrite.ErrWriteInProgress) {
		return err
	}
	definition, _ := jobregistry.Lookup(jobregistry.TypeInstagramRecheck)
	execution, _ := providerwrite.JobExecutionFromContext(ctx)
	failure := deliveryfailure.Classify(err)
	if (failure.Retryable || failure.Kind == deliveryfailure.KindUnknown) && execution.Attempt < definition.DefaultMaxAttempts-1 {
		return err
	}
	return nil
}

// recheck looks one record up and reports whether it was corrected.
func (s *Service) recheck(ctx context.Context, attempt *models.ProviderWriteAttempt) (bool, error) {
	var account models.SocialAccount
	if err := s.db.NewSelect().Model(&account).Where("id = ?", attempt.SocialAccountID).Scan(ctx); err != nil {
		return false, err
	}
	s.providersMu.RLock()
	provider := s.providers[platform.AccountProviderKey(account.Platform, account.InstanceURL, account.CapabilityState)]
	s.providersMu.RUnlock()
	if provider == nil {
		return false, nil
	}
	request, err := s.sentRequest(ctx, attempt, &account)
	if err != nil {
		return false, err
	}
	token, err := s.tokens.GetValidAccessToken(ctx, account.ID)
	if err != nil {
		return false, err
	}
	found, err := provider.RecheckPublish(ctx, token, account.AccountID, request, attempt.ProviderReference)
	if errors.Is(err, platform.ErrUnreadableCheckpoint) {
		return false, nil
	}
	if err != nil || !found.Live {
		return false, err
	}
	return s.settle(ctx, attempt, found)
}

// candidates selects the records an older release may have got wrong: a send
// that reached media_publish, was answered with a rate limit or a block, and is
// still the last word about its destination.
func (s *Service) candidates(db bun.IDB) *bun.SelectQuery {
	return db.NewSelect().TableExpr("provider_write_attempts AS attempt").
		Join("JOIN renditions AS rendition ON rendition.id = attempt.rendition_id AND rendition.publication_id = attempt.publication_id").
		Join("JOIN social_accounts AS account ON account.id = attempt.social_account_id AND account.workspace_id = attempt.workspace_id").
		Where("attempt.provider = ? AND attempt.operation = ?", "instagram", "publish").
		Where("attempt.status = ? AND attempt.external_id = ''", providerwrite.StatusDefiniteFailure).
		Where("(starts_with(attempt.provider_reference, 'ig1:p:') OR starts_with(attempt.provider_reference, 'ig1:t:'))").
		Where("(attempt.error_http_status = ? OR starts_with(attempt.safe_error_code, 'meta:rate_limit:') OR strpos(attempt.safe_error_code, '2207051') > 0)", http.StatusTooManyRequests).
		Where("attempt.sending_started_at > ?", s.now().Add(-maxAge)).
		Where("rendition.status = ?", models.RenditionStatusFailed).
		Where("account.is_active AND account.publishing_connection_id IS NULL").
		// Instagram has no threads. More outputs would not fit one container.
		Where("(SELECT count(*) FROM rendition_segments AS segment WHERE segment.rendition_id = rendition.id) <= 1").
		// Another send to this destination succeeded, runs, or is in doubt.
		Where(`NOT EXISTS (SELECT 1 FROM provider_write_attempts AS other
			WHERE other.rendition_id = attempt.rendition_id AND other.target_key = attempt.target_key
			AND other.operation = attempt.operation AND other.status <> ?)`, providerwrite.StatusDefiniteFailure).
		// A delivery job that waits or runs will settle the destination itself.
		// Jobs of older releases may name no destination.
		Where(`NOT EXISTS (SELECT 1 FROM jobs AS job
			WHERE job.type = ? AND job.scope_id = attempt.publication_id AND job.status IN (?)
			AND COALESCE(job.payload ->> 'rendition_id', '') IN ('', attempt.rendition_id))`,
			jobregistry.TypePublishPublication, bun.List([]string{jobregistry.StatusPending, jobregistry.StatusProcessing}))
}
